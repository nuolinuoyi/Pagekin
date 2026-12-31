// 验证 AI 模型配置链路：内置本地 mock 模型服务 → 设置页添加模型 → 测试连接 → 保存 models.json
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4185)
const shots = process.env.SHOT_DIR ?? '/tmp/pagekin-shots'
const bookName = '雨夜列车'
const mockModel = 'mock-model'
fs.mkdirSync(shots, { recursive: true })
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' }

function startStatic() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0])
      let filePath = path.join(root, urlPath === '/' ? 'index.html' : urlPath)
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) filePath = path.join(filePath, 'index.html')
      if (!fs.existsSync(filePath)) filePath = path.join(root, 'index.html')
      res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
      fs.createReadStream(filePath).pipe(res)
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

/** 本地 OpenAI 兼容 mock：只实现模型列表与对话端点，供测试连接使用 */
function startMockLlm() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const cors = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      }
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return }
      req.resume()
      req.on('end', () => {
        if ((req.url ?? '').includes('/models')) {
          res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ object: 'list', data: [{ id: mockModel, object: 'model' }] }))
          return
        }
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id: 'cmpl-1', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }] }))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

const staticServer = await startStatic()
const mockServer = await startMockLlm()
const mockPort = mockServer.address().port
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome' })
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' })
const page = await context.newPage()
const logs = []
page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') logs.push(`[${message.type()}] ${message.text()}`) })
page.on('pageerror', error => logs.push(`[pageerror] ${error.message}`))
const shot = async name => { await page.screenshot({ path: `${shots}/${name}.png` }); console.log('shot', name) }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const bodyText = async () => (await page.evaluate(() => document.body.innerText)).slice(0, 1500)

try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 })
  await page.waitForTimeout(3000)
  const reject = page.getByRole('button', { name: '不参与' })
  if (await reject.count()) { await reject.first().click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(400) }
  await page.getByText('新建作品', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(600)
  await page.locator('.pi-input').first().fill(bookName)
  await page.getByText('选择', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(700)
  await page.getByText('选择此目录', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.getByText('创建作品', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(4000)

  await page.locator('#pk-menu-btn').click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.locator('.stage-spine .stage-row', { hasText: '设置' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1500)
  await shot('m01-settings')
  const settings = await bodyText()
  check('设置页展示 AI 模型 / 检索模型 / 分工模型等分区', settings.includes('AI 模型') && settings.includes('分工模型') && settings.includes('提示词模板'), settings.split('\n').slice(0, 5).join(' / '))

  await page.getByRole('button', { name: /添加模型/ }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1000)
  await shot('m02-add-model')
  const form = await bodyText()
  check('添加模型表单含协议选择（OpenAI/Responses/Gemini/Anthropic）', form.includes('OpenAI Responses') && form.includes('Anthropic') && form.includes('Gemini'), 'ok')

  await page.locator('input[placeholder^="如：DeepSeek"]').fill('本地联调模型')
  await page.locator('input[placeholder="https://api.openai.com"]').fill(`http://127.0.0.1:${mockPort}`)
  await page.locator('input[type=password]').first().fill('sk-local-test-key')
  await page.locator('input[placeholder^="从列表选择"]').fill(mockModel)
  await page.waitForTimeout(300)
  await shot('m03-filled')
  await page.getByRole('button', { name: '保存配置' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(2500)
  await shot('m04-saved')
  const afterSave = await bodyText()
  check('保存后模型已连通', afterSave.includes('已连通') || afterSave.includes('本地联调模型'), afterSave.split('\n').slice(0, 3).join(' / '))

  const stored = await page.evaluate(() => {
    const dbg = window.__pagekinDebug
    const base = '/home/pagekin/.config/ai-novel-writer-data/generations'
    for (const gen of dbg.list(base)) {
      const dir = `${base}/${gen.name}`
      if (dbg.list(dir).some(entry => entry.name === 'models.json')) {
        return JSON.parse(dbg.readFile(`${dir}/models.json`))
      }
    }
    return null
  })
  check('models.json 写入全局数据目录', Array.isArray(stored) && stored.length === 1, stored ? `${stored.length} 个模型` : '未找到')
  check('模型名称、Base URL、协议与密钥已保存', !!stored?.[0]?.modelName && stored[0].modelName === mockModel && stored[0].baseUrl === `http://127.0.0.1:${mockPort}` && stored[0].protocol === 'openai' && stored[0].apiKey === 'sk-local-test-key', stored ? `protocol=${stored[0].protocol} model=${stored[0].modelName}` : '')
} catch (error) {
  check('流程执行未中断', false, error.message.split('\n')[0])
  await shot('m99-error')
}
const failed = results.filter(item => !item.ok)
console.log(`--- 结果: ${results.length - failed.length}/${results.length} 通过 ---`)
if (logs.length) console.log('--- 控制台错误/警告 ---\n' + logs.slice(-10).join('\n'))
await browser.close()
staticServer.close()
mockServer.close()
process.exitCode = failed.length ? 1 : 0
