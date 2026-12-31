// 复查「AI 审稿」后的审稿报告面板在手机上的布局：横向溢出、按钮遮挡、可点性
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4193)
const shots = process.env.SHOT_DIR ?? '/tmp/pagekin-shots'
const bookName = '镜中十岁'
const mockModel = 'mock-model'
fs.mkdirSync(shots, { recursive: true })
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' }

const reviewPayload = {
  summary: '本章情节与设定、前章伏笔及冻结目标均自洽，无事实冲突或因果断裂，修复的客观问题为零。',
  goalReviews: [],
  items: [
    { category: '情节连贯', severity: 'pass', description: '本章情节与设定自洽。' },
    { category: '伏笔', severity: 'pass', description: '前章伏笔按约定出现。' },
    { category: '人物', severity: 'pass', description: '人物动机前后一致。' },
    { category: '节奏', severity: 'pass', description: '叙事节奏与前文一致。' },
    { category: '对白', severity: 'pass', description: '对白符合人物口吻。' },
    { category: '环境', severity: 'pass', description: '环境描写与设定相符。' },
    { category: '时间线', severity: 'pass', description: '时间线衔接自然。' },
    { category: '称谓', severity: 'pass', description: '称谓使用一致。' },
    { category: '因果', severity: 'pass', description: '事件因果完整。' },
    { category: '目标', severity: 'pass', description: '本章目标均已覆盖。' },
  ],
}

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
        const messages = Array.isArray(parsed?.messages) ? parsed.messages : []
        const systemText = messages.filter(m => m?.role === 'system').map(m => String(m.content ?? '')).join('\n')
        const allText = messages.map(m => String(m?.content ?? '')).join('\n')
        const wantsReview = allText.includes('根字段为 summary、items、goalReviews') || allText.includes('severity(error|warning|pass)')
        const content = wantsReview
          ? JSON.stringify(reviewPayload)
          : JSON.stringify({ patchedText: '润色后的文本', summary: '润色了措辞' })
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
page.on('console', message => { if (message.type() === 'error') logs.push(`[${message.type()}] ${message.text()}`) })
page.on('pageerror', error => logs.push(`[pageerror] ${error.message}`))
const shot = async name => { await page.screenshot({ path: `${shots}/${name}.png` }); console.log('shot', name) }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }

const audit = async label => {
  const report = await page.evaluate(() => {
    const width = window.innerWidth
    const height = window.innerHeight
    const issues = []
    for (const el of document.querySelectorAll('.stage-shell *')) {
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue
      const rect = el.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) continue
      if (el.closest('.stage-spine')) continue
      if (rect.right > width + 1 || rect.left < -1) {
        const cls = (el.className && String(el.className).slice(0, 48)) || el.tagName
        issues.push(`溢出:${cls} L=${Math.round(rect.left)} R=${Math.round(rect.right)} vw=${width}`)
      }
    }
    return [...new Set(issues)].slice(0, 12)
  })
  console.log(`[audit ${label}] ${report.length ? '' : 'OK'}`)
  for (const line of report) console.log('  -', line)
  return report
}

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
  const bio = page.locator('.stage-setup-row', { hasText: '主角人设' }).locator('textarea').first()
  if (await bio.count()) { await bio.fill('十岁的女孩在镜子里看到另一个自己'); await page.waitForTimeout(3000) }

  // 模型配置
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

  // 进正文写一段
  await page.locator('#pk-menu-btn').click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.locator('.stage-spine .stage-row', { hasText: '正文' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1500)
  const start = page.getByRole('button', { name: '自己起笔' })
  if (await start.count()) { await start.first().click(); await page.waitForTimeout(1500) }
  const editor = page.locator('.cm-content').first()
  await editor.click()
  await page.keyboard.type('镜子里那张脸比她小了整整五岁，正安静地望着她。她抬手，镜子里的人也抬手，只是慢了半拍。')
  await page.waitForTimeout(2500)

  // 点 AI 审稿
  const reviewBtn = page.getByRole('button', { name: 'AI 审稿' }).first()
  check('正文页有「AI 审稿」按钮', (await reviewBtn.count()) > 0)
  await reviewBtn.click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await shot('r01-reviewing')
  // 等审稿完成（审稿报告按钮出现或面板自动打开）
  let panelOpen = false
  for (let i = 0; i < 80; i += 1) {
    const state = await page.evaluate(() => ({
      sheet: document.querySelectorAll('.stage-sheet-slot .pi-sheet, .stage-ch-sheet-slot .pi-sheet').length,
      busy: document.body.innerText.includes('审稿中') || document.body.innerText.includes('正在审稿'),
    }))
    if (state.sheet > 0) { panelOpen = true; break }
    await page.waitForTimeout(500)
  }
  if (!panelOpen) {
    const more = page.getByRole('button', { name: '更多' })
    if (await more.count()) { await more.first().click(); await page.waitForTimeout(500) }
    const reportItem = page.getByRole('menuitem', { name: /审稿报告/ })
    if (await reportItem.count()) { await reportItem.first().click(); await page.waitForTimeout(800) }
  }
  check('审稿完成后审稿报告面板打开', (await page.locator('.stage-sheet-slot .pi-sheet, .stage-ch-sheet-slot .pi-sheet').count()) > 0)
  await page.waitForTimeout(600)
  await shot('r02-report')
  const box = await page.evaluate(() => {
    const slot = document.querySelector('.stage-sheet-slot .pi-sheet') ? document.querySelector('.stage-sheet-slot') : document.querySelector('.stage-ch-sheet-slot')
    const sheet = slot?.querySelector('.pi-sheet') ?? null
    const shell = document.querySelector('.stage-shell')
    const body = document.querySelector('.stage-body')
    const r = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } }
    return {
      vw: window.innerWidth, vh: window.innerHeight,
      shell: r(shell), body: r(body), slot: r(slot), sheet: r(sheet),
      slotPos: slot ? getComputedStyle(slot).position : null,
      slotInset: slot ? `${getComputedStyle(slot).left}/${getComputedStyle(slot).top}/${getComputedStyle(slot).right}/${getComputedStyle(slot).bottom}` : null,
      docScrollW: document.documentElement.scrollWidth, bodyScrollW: document.body.scrollWidth,
      shellScrollW: shell?.scrollWidth ?? null, bodyScrollW2: body?.scrollWidth ?? null,
    }
  })
  console.log('metrics', JSON.stringify(box))
  check('审稿报告面板宽度不超出视口', Boolean(box.slot) && box.slot.x >= 0 && box.slot.x + box.slot.w <= box.vw + 1, JSON.stringify(box.slot))
  const issues = await audit('审稿报告')
  check('审稿报告无横向溢出元素', issues.length === 0, issues.slice(0, 3).join(' | '))
  // 检查「保存」浮动按钮是否遮挡文字/控件
  const overlap = await page.evaluate(() => {
    const save = document.querySelector('#pk-save-btn')
    if (!save || getComputedStyle(save).display === 'none') return null
    const b = save.getBoundingClientRect()
    const inside = document.elementsFromPoint(b.x + b.width / 2, b.y + b.height / 2)
      .map(el => (el.className && String(el.className).slice(0, 40)) || el.tagName)
      .slice(0, 6)
    return { rect: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }, stack: inside }
  })
  console.log('save-btn overlap', JSON.stringify(overlap))
} catch (error) {
  check('流程执行未中断', false, error.message.split('\n')[0])
  console.log(error.stack?.split('\n').slice(0, 12).join('\n'))
  await shot('r99-error')
}
const failed = results.filter(item => !item.ok)
console.log(`--- 结果: ${results.length - failed.length}/${results.length} 通过 ---`)
if (logs.length) console.log('--- 控制台错误 ---\n' + logs.slice(-8).join('\n'))
await browser.close()
staticServer.close()
mockServer.close()
process.exitCode = failed.length ? 1 : 0
