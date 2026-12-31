// 验证移动壳层交互：抽屉打开/收起/导航后自动收起、目录选择面板、对话框与返回键逐级关闭
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4186)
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
const back = () => page.evaluate(() => (window.__pagekinHandleBack ? window.__pagekinHandleBack() : 'missing'))
const hasClass = () => page.evaluate(() => document.documentElement.classList.contains('pk-spine-open'))

try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 })
  await page.waitForTimeout(3000)
  const reject = page.getByRole('button', { name: '不参与' })
  if (await reject.count()) { await reject.first().click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(400) }

  // 返回键逐级关闭：目录选择面板 → 新建作品对话框 → 返回 false
  await page.getByText('新建作品', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.getByText('选择', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(700)
  const pickerVisible = await page.locator('.pagekin-picker').isVisible().catch(() => false)
  check('目录选择面板以移动底部面板打开', pickerVisible)
  await shot('s01-picker')
  check('返回键优先关闭目录选择面板', (await back()) === true && !(await page.locator('.pagekin-picker').isVisible().catch(() => false)))
  await page.waitForTimeout(400)
  check('返回键再次关闭新建作品对话框', (await back()) === true && !(await page.locator('[role="dialog"]').count()))
  check('无浮层时返回键交还系统', (await back()) === false)

  // 重新创建作品进入工作台
  await page.getByText('新建作品', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.locator('.pi-input').first().fill(bookName)
  await page.getByText('选择', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(700)
  await page.getByText('选择此目录', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.getByText('创建作品', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(4000)

  // 抽屉：打开 → 返回键关闭
  check('移动端显示目录按钮', await page.locator('#pk-menu-btn').isVisible())
  const menuBox = await page.locator('#pk-menu-btn').boundingBox()
  check('目录按钮位于左上角', !!menuBox && menuBox.x < 60 && menuBox.y < 120, JSON.stringify(menuBox))
  await page.locator('#pk-menu-btn').click()
  await page.waitForTimeout(500)
  check('点击目录按钮打开抽屉', await hasClass())
  await shot('s02-drawer')
  check('返回键关闭抽屉', (await back()) === true && !(await hasClass()))

  // 抽屉：点击导航项自动收起
  await page.locator('#pk-menu-btn').click()
  await page.waitForTimeout(500)
  await page.locator('.stage-spine .stage-row', { hasText: '设置' }).first().click()
  await page.waitForTimeout(1200)
  check('点击抽屉导航项后自动收起', !(await hasClass()))
  const settingsText = await page.evaluate(() => document.body.innerText.slice(0, 400))
  check('导航到设置页', settingsText.includes('AI 模型'), settingsText.split('\n').slice(0, 2).join(' / '))

  // 添加模型进入页面内表单，返回键交给系统
  await page.getByRole('button', { name: /添加模型/ }).first().click({ timeout: 8000 })
  await page.waitForTimeout(800)
  const modelForm = await page.evaluate(() => document.body.innerText)
  check('添加模型进入页面内表单', modelForm.includes('API Key') && modelForm.includes('保存配置'), 'ok')
  check('无浮层时返回键交还系统（模型表单）', (await back()) === false)
  await shot('s03-settings')
} catch (error) {
  check('流程执行未中断', false, error.message.split('\n')[0])
  await shot('s99-error')
  console.log('ERROR BODY:', (await page.evaluate(() => document.body.innerText)).slice(0, 600))
}
const failed = results.filter(item => !item.ok)
console.log(`--- 结果: ${results.length - failed.length}/${results.length} 通过 ---`)
if (logs.length) console.log('--- 控制台错误/警告 ---\n' + logs.slice(-8).join('\n'))
await browser.close()
server.close()
process.exitCode = failed.length ? 1 : 0
