// 编辑器专项：撤销/重做、全选替换、长文本输入与保存
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4187)
const shots = process.env.SHOT_DIR ?? '/tmp/pagekin-shots'
const bookName = '雨夜列车'
fs.mkdirSync(shots, { recursive: true })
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
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' })
const page = await context.newPage()
const logs = []
page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') logs.push(`[${message.type()}] ${message.text()}`) })
page.on('pageerror', error => logs.push(`[pageerror] ${error.message}`))
const shot = async name => { await page.screenshot({ path: `${shots}/${name}.png` }); console.log('shot', name) }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const editorText = () => page.evaluate(() => document.querySelector('.cm-content')?.innerText ?? '')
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
  await page.locator('.stage-spine .stage-row', { hasText: '正文' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1200)
  const start = page.getByRole('button', { name: '自己起笔' })
  if (await start.count()) { await start.first().click(); await page.waitForTimeout(1500) }
  const editor = page.locator('.cm-content').first()
  await editor.click()

  // 撤销 / 重做
  await page.keyboard.type('第一句。')
  await page.waitForTimeout(500)
  const typed = await editorText()
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(500)
  const undone = await editorText()
  await page.keyboard.press('Control+Shift+z')
  await page.waitForTimeout(500)
  const redone = await editorText()
  check('输入中文后可按 Ctrl+Z 撤销', typed.includes('第一句。') && !undone.includes('第一句。'), `typed=${JSON.stringify(typed.slice(0, 10))} undone=${JSON.stringify(undone.slice(0, 10))}`)
  check('撤销后可重做', redone.includes('第一句。'), JSON.stringify(redone.slice(0, 10)))

  // 全选替换
  await page.keyboard.press('Control+a')
  await page.waitForTimeout(200)
  await page.keyboard.type('雨夜列车缓缓进站。')
  await page.waitForTimeout(500)
  const replaced = await editorText()
  check('全选后输入可替换选区内容', replaced.trim() === '雨夜列车缓缓进站。', JSON.stringify(replaced.trim().slice(0, 20)))
  await shot('e01-replaced')

  // 长文本
  const longText = '夜雨敲着车窗，车厢里只剩一盏昏黄的灯。'.repeat(1000)
  const startedAt = Date.now()
  await page.keyboard.insertText(longText)
  await page.waitForTimeout(1500)
  const afterLong = await editorText()
  const elapsed = Date.now() - startedAt
  check('长文本输入（约 2 万字）不崩溃', afterLong.replace(/\s/g, '').length >= longText.length, `字数=${afterLong.replace(/\s/g, '').length} 用时=${elapsed}ms`)
  await shot('e02-long-text')
  const saveButton = page.locator('#pk-save-btn')
  await saveButton.click()
  await page.waitForTimeout(3000)
  await shot('e03-long-saved')
  const savedBody = await bodyText()
  check('长文本保存成功', savedBody.includes('已保存') && !savedBody.includes('未保存的修改'), savedBody.split('\n').slice(0, 4).join(' / '))
  const dbSize = await page.evaluate(name => window.__pagekinDebug.readFile(`/storage/projects/${name}/.ai-novel/project.db`).length, bookName)
  check('长文本写入 SQLite 数据库', dbSize > 600000, `project.db length=${dbSize}`)
} catch (error) {
  check('流程执行未中断', false, error.message.split('\n')[0])
  await shot('e99-error')
}
const failed = results.filter(item => !item.ok)
console.log(`--- 结果: ${results.length - failed.length}/${results.length} 通过 ---`)
if (logs.length) console.log('--- 控制台错误/警告 ---\n' + logs.slice(-8).join('\n'))
await browser.close()
server.close()
process.exitCode = failed.length ? 1 : 0
