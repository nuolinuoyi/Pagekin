// 验证设定页「AI 微调」链路：本地 mock SSE 模型 → 生成预览（字段级 diff）→ 采用修改写回草稿
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4191)
const shots = process.env.SHOT_DIR ?? '/tmp/pagekin-shots'
const bookName = '雨夜列车'
const mockModel = 'mock-model'
const patchedText = '润色后：穿越前是个高中生，穿越后成了粉发少女，性格倔强。'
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

/** 本地 OpenAI 兼容 mock：支持流式 SSE 与 JSON 输出 */
function startMockLlm() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' }
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return }
      let raw = ''
      req.on('data', chunk => { raw += chunk })
      req.on('end', () => {
        if ((req.url ?? '').includes('/models')) {
          res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ object: 'list', data: [{ id: mockModel, object: 'model' }] }))
          return
        }
        const parsed = (() => { try { return JSON.parse(raw) } catch { return {} } })()
        const systemText = String(parsed?.messages?.find?.(message => message?.role === 'system')?.content ?? '')
        const isJson = parsed?.response_format?.type === 'json_object' || systemText.includes('patchedText')
        const content = isJson ? JSON.stringify({ patchedText, summary: '润色了措辞' }) : 'AI 生成内容'
        if (parsed?.stream) {
          res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' })
          const chunk = { id: 'cmpl-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }] }
          res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`)
          return
        }
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id: 'cmpl-1', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

const staticServer = await startStatic()
const mockServer = await startMockLlm()
const mockPort = mockServer.address().port
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome' })
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' })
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

  // 填主角人设并等待自动保存
  const fieldRow = page.locator('.stage-setup-row', { hasText: '主角人设' }).first()
  await fieldRow.locator('textarea').first().fill('穿越前是个高中生，穿越后变成了粉毛小萝莉')
  await page.waitForTimeout(5000)

  // 配置本地 mock 模型
  await page.locator('#pk-menu-btn').click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.locator('.stage-spine .stage-row', { hasText: '设置' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: /添加模型/ }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1000)
  await page.locator('input[placeholder^="如：DeepSeek"]').fill('本地联调模型')
  await page.locator('input[placeholder="https://api.openai.com"]').fill(`http://127.0.0.1:${mockPort}`)
  await page.locator('input[type=password]').first().fill('sk-local-test-key')
  await page.locator('input[placeholder^="从列表选择"]').fill(mockModel)
  await page.waitForTimeout(300)
  await page.getByRole('button', { name: '保存配置' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(2500)

  // 回设定页，打开「AI 微调」
  await page.locator('#pk-menu-btn').click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.locator('.stage-spine .stage-row', { hasText: '设定' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1500)
  const row = page.locator('.stage-setup-row', { hasText: '主角人设' }).first()
  await row.getByRole('button', { name: /AI 微调「主角人设」/ }).first().click({ timeout: 8000 })
  await page.waitForTimeout(700)
  const dialog = page.locator('[role="dialog"]').filter({ hasText: '修改要求' }).first()
  check('「AI 微调」弹层打开', (await dialog.count()) > 0)
  await dialog.locator('textarea').first().fill('润色一下')
  await shot('p01-dialog')
  await dialog.getByRole('button', { name: '生成预览' }).click({ timeout: 8000 })

  let previewOk = false
  let previewText = ''
  for (let index = 0; index < 60; index += 1) {
    const current = (await dialog.innerText().catch(() => '')) || ''
    if (current.includes('采用修改')) { previewOk = true; previewText = current; break }
    if (current.includes('请重新生成') || current.includes('中途断开') || current.includes('AI 返回')) { previewText = current; break }
    await page.waitForTimeout(300)
  }
  check('生成预览返回字段级 diff 且无来源变化报错', previewOk && !previewText.includes('没有保存，期间设定'), previewText.replace(/\s+/g, ' ').slice(0, 160))
  await shot('p02-preview')
  check('预览包含模型返回的润色文本', previewText.includes('粉发少女') || previewText.includes('润色后'), previewText.replace(/\s+/g, ' ').slice(0, 120))

  await dialog.getByRole('button', { name: '采用修改' }).click({ timeout: 8000 })
  await page.waitForTimeout(1200)
  const appliedValue = await row.locator('textarea').first().inputValue()
  check('采用修改把润色结果写回设定字段', appliedValue.includes('润色后') || appliedValue.includes('粉发少女'), appliedValue.slice(0, 80))
  await shot('p03-applied')

  // 底部抽屉场景：把「世界观」滚到屏幕中部再打开「AI 微调」，确认按钮仍完整可见、可点
  const worldRow = page.locator('.stage-setup-row', { hasText: '世界观' }).first()
  await worldRow.locator('textarea').first().fill('现代都市里藏着会说话的猫，夜晚街角有小卖部。')
  await page.waitForTimeout(800)
  const worldTrigger = worldRow.getByRole('button', { name: /AI 微调「世界观」/ }).first()
  await worldTrigger.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(500)
  await worldTrigger.click({ timeout: 8000 })
  await page.waitForTimeout(600)
  const sheet = page.locator('.pi-popover').filter({ hasText: '世界观' }).first()
  const sheetBox = await sheet.boundingBox()
  check(
    '气泡在手机上以底部抽屉贴边显示且不出屏',
    Boolean(sheetBox) && sheetBox.x <= 12 && sheetBox.x + sheetBox.width >= 374 && sheetBox.y + sheetBox.height <= 844 && sheetBox.y > 100,
    JSON.stringify(sheetBox && { x: Math.round(sheetBox.x), y: Math.round(sheetBox.y), w: Math.round(sheetBox.width), h: Math.round(sheetBox.height) }),
  )
  await shot('p04-sheet')

  // 返回键先关闭气泡而不是退出应用
  const backClosed = await page.evaluate(() => window.__pagekinHandleBack?.())
  await page.waitForTimeout(400)
  check('返回键优先关闭底部抽屉', backClosed === true && (await page.locator('.pi-popover').count()) === 0)

  await worldTrigger.click({ timeout: 8000 })
  await page.waitForTimeout(600)
  const sheet2 = page.locator('.pi-popover').filter({ hasText: '世界观' }).first()
  await sheet2.locator('textarea').first().fill('想一下合适的世界观 要贴合主题哦')
  await sheet2.getByRole('button', { name: '生成预览' }).click({ timeout: 8000 })
  let worldPreview = false
  for (let index = 0; index < 60; index += 1) {
    const current = (await sheet2.innerText().catch(() => '')) || ''
    if (current.includes('采用修改')) { worldPreview = true; break }
    await page.waitForTimeout(300)
  }
  check('世界观生成预览成功', worldPreview)
  const accept = sheet2.getByRole('button', { name: '采用修改' })
  const acceptBox = await accept.boundingBox()
  let hitTarget = ''
  if (acceptBox) {
    const cx = acceptBox.x + acceptBox.width / 2
    const cy = acceptBox.y + acceptBox.height / 2
    hitTarget = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y)
      return element?.closest('button')?.textContent ?? ''
    }, { x: cx, y: cy })
  }
  check(
    '「采用修改」按钮完整落在视口内且未被遮挡',
    Boolean(acceptBox) && acceptBox.y >= 0 && acceptBox.y + acceptBox.height <= 840 && hitTarget.includes('采用修改'),
    `${JSON.stringify(acceptBox && { y: Math.round(acceptBox.y), h: Math.round(acceptBox.height) })} hit=${hitTarget.trim()}`,
  )
  await shot('p05-sheet-preview')
  if (acceptBox) await page.touchscreen.tap(acceptBox.x + acceptBox.width / 2, acceptBox.y + acceptBox.height / 2)
  await page.waitForTimeout(1000)
  const worldApplied = await worldRow.locator('textarea').first().inputValue()
  check('点击抽屉内「采用修改」可写回世界观', worldApplied.includes('润色后') || worldApplied.includes('粉发少女'), worldApplied.slice(0, 60))
  await shot('p06-world-applied')
} catch (error) {
  check('流程执行未中断', false, error.message.split('\n')[0])
  await shot('p99-error')
}
const failed = results.filter(item => !item.ok)
console.log(`--- 结果: ${results.length - failed.length}/${results.length} 通过 ---`)
if (logs.length) console.log('--- 控制台错误/警告 ---\n' + logs.slice(-10).join('\n'))
await browser.close()
staticServer.close()
mockServer.close()
process.exitCode = failed.length ? 1 : 0
