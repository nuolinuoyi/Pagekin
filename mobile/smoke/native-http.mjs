// 验证原生 HTTP 桥在 WebView 中的 JS 侧协议：普通响应、SSE 流、错误、取消
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4184)
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' }

const server = await new Promise(resolve => {
  const s = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0])
    let filePath = path.join(root, urlPath === '/' ? 'index.html' : urlPath)
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) filePath = path.join(filePath, 'index.html')
    if (!fs.existsSync(filePath)) filePath = path.join(root, 'index.html')
    res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
    fs.createReadStream(filePath).pipe(res)
  })
  s.listen(port, '127.0.0.1', () => resolve(s))
})

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome' })
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
await context.addInitScript(() => {
  const b64 = text => {
    const bytes = new TextEncoder().encode(text)
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary)
  }
  const send = payload => {
    window.__pagekinHttp.onEvent(b64(JSON.stringify(payload)))
  }
  window.__mockRequests = []
  window.__mockAborted = []
  window.PagekinHttp = {
    request(id, url, method, headersJson, body, stream) {
      window.__mockRequests.push({ id, url, method, headersJson, body, stream })
      if (url.includes('/error')) {
        setTimeout(() => send({ id, type: 'error', message: 'MOCK_NETWORK_DOWN' }), 10)
        return
      }
      if (url.includes('chat/completions')) {
        setTimeout(() => send({ id, type: 'headers', status: 200, headers: { 'content-type': 'text/event-stream' } }), 10)
        setTimeout(() => send({ id, type: 'chunk', data: b64('data: {"delta":"雨夜"}\n\n') }), 20)
        setTimeout(() => send({ id, type: 'chunk', data: b64('data: [DONE]\n\n') }), 30)
        setTimeout(() => send({ id, type: 'end' }), 40)
        return
      }
      if (url.includes('/slow')) {
        // 永不响应，供取消测试
        return
      }
      setTimeout(() => send({ id, type: 'headers', status: 200, headers: { 'content-type': 'application/json', 'x-mock': 'yes' } }), 10)
      setTimeout(() => send({ id, type: 'chunk', data: b64('{"ok":true}') }), 20)
      setTimeout(() => send({ id, type: 'end' }), 30)
    },
    abort(id) { window.__mockAborted.push(id) },
  }
})

const page = await context.newPage()
const logs = []
page.on('console', message => { if (message.type() === 'error') logs.push(message.text()) })
page.on('pageerror', error => logs.push(`[pageerror] ${error.message}`))
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }

await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(3500)

const outcome = await page.evaluate(async () => {
  const out = {}
  const res = await window.fetch('https://api.example.test/v1/models', { headers: { Authorization: 'Bearer sk-test' } })
  out.plainStatus = res.status
  out.plainHeader = res.headers.get('x-mock')
  out.plainBody = await res.text()

  const stream = await window.fetch('https://api.example.test/v1/chat/completions', { method: 'POST', body: '{"stream":true}' })
  const reader = stream.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }
  out.streamText = text

  try {
    await window.fetch('https://api.example.test/v1/error')
    out.error = null
  } catch (error) { out.error = String(error && error.message ? error.message : error) }

  const controller = new AbortController()
  const pending = window.fetch('https://api.example.test/v1/slow', { signal: controller.signal }).catch(error => String(error))
  setTimeout(() => controller.abort(), 60)
  out.abortOutcome = await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve('timeout'), 400))])

  const before = window.__mockRequests.length
  await window.fetch('/index.html')
  out.sameOriginRequests = window.__mockRequests.length - before
  out.requests = window.__mockRequests.map(item => ({ url: item.url, method: item.method, headers: item.headersJson, body: item.body }))
  out.aborted = window.__mockAborted
  return out
})

check('跨域请求走原生桥并返回状态/头部/正文', outcome.plainStatus === 200 && outcome.plainHeader === 'yes' && outcome.plainBody === '{"ok":true}', JSON.stringify(outcome.plainStatus))
check('请求头与正文传给原生层', outcome.requests[0].headers.includes('Bearer sk-test') && outcome.requests[1].body === '{"stream":true}', outcome.requests[0].headers)
check('SSE 流式响应逐块到达', outcome.streamText === 'data: {"delta":"雨夜"}\n\ndata: [DONE]\n\n', JSON.stringify(outcome.streamText))
check('原生错误转成 fetch 拒绝', outcome.error === 'MOCK_NETWORK_DOWN', String(outcome.error))
check('取消请求会通知原生层 abort 且 promise 以 AbortError 结束', Array.isArray(outcome.aborted) && outcome.aborted.length === 1 && String(outcome.abortOutcome).includes('AbortError'), `${JSON.stringify(outcome.aborted)} / ${outcome.abortOutcome}`)
check('同源请求仍走 WebView 自身', outcome.sameOriginRequests === 0, String(outcome.sameOriginRequests))
check('页面无控制台错误', logs.length === 0, logs.slice(0, 2).join(' | '))

const failed = results.filter(item => !item.ok)
console.log(`--- 结果: ${results.length - failed.length}/${results.length} 通过 ---`)
await browser.close()
server.close()
process.exitCode = failed.length ? 1 : 0
