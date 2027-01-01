// 验证新建写作 Skill 与项目便携存档（导出 / 恢复副本）：覆盖移动端 zip 读取、BigInt 文件身份与进程内导出
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4196)
const shots = process.env.SHOT_DIR ?? '/tmp/pagekin-shots'
const bookName = '存档测试'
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
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' })
const page = await context.newPage()
const logs = []
page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') logs.push(`[${message.type()}] ${message.text()}`) })
page.on('pageerror', error => logs.push(`[pageerror] ${error.message}`))
const shot = async name => { await page.screenshot({ path: `${shots}/${name}.png` }); console.log('shot', name) }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }
const PICKER = '.pagekin-picker'
const bodyText = async () => await page.evaluate(() => document.body.innerText)
const waitForText = async (needles, seconds = 25) => {
  for (let i = 0; i < seconds; i += 1) {
    await page.waitForTimeout(1000)
    const text = await bodyText()
    if (needles.some(needle => text.includes(needle))) return text
  }
  return await bodyText()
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

  // 设置 → 写作 Skills：新建 Skill 不应出现「不能用：附带文件已损坏」
  await page.locator('#pk-menu-btn').click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.locator('.stage-spine .stage-row', { hasText: '设置' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1200)
  await page.locator('.stage-set-pages').selectOption('skills')
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: '新建 Skill…' }).click({ timeout: 8000 })
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: '保存 Skill' }).click({ timeout: 8000 })
  await page.waitForTimeout(2200)
  const skillBody = await bodyText()
  check('新建 Skill 保存后不再报「附带文件已损坏」', !skillBody.includes('附带文件已损坏'), skillBody.includes('自定义写作规则') ? '卡片已出现' : '未见卡片')
  check('新建 Skill 出现在列表里', skillBody.includes('自定义写作规则'))
  await page.getByText('自定义写作规则').first().scrollIntoViewIfNeeded().catch(() => {})
  await page.waitForTimeout(400)
  await shot('a01-new-skill')

  // 设置 → 项目备份：导出本地存档
  await page.locator('.stage-set-pages').selectOption('backup')
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: '导出本地存档' }).click({ timeout: 8000 })
  await page.waitForTimeout(1200)
  check('导出时打开保存位置面板', await page.locator(PICKER).isVisible())
  await page.locator(`${PICKER} button.pk-primary`).click()
  const exportText = await waitForText(['本地存档已导出', '没有导出'])
  check('项目便携存档导出成功', exportText.includes('本地存档已导出'), exportText.slice(-120).replace(/\n+/g, ' | '))
  const projectFiles = await page.evaluate(() => window.__pagekinDebug.list('/storage/projects').map(entry => entry.name))
  const archiveName = projectFiles.find(name => name.endsWith('.ainovel'))
  check('存档文件写入作品目录', Boolean(archiveName), JSON.stringify(projectFiles))
  await shot('a02-exported')

  // 从本地存档恢复副本
  await page.getByRole('button', { name: '从本地存档恢复副本' }).click({ timeout: 8000 })
  await page.waitForTimeout(1200)
  await page.locator(`${PICKER} li`, { hasText: archiveName ?? '.ainovel' }).first().click()
  await page.waitForTimeout(400)
  await page.locator(`${PICKER} button.pk-primary`).click()
  await page.waitForTimeout(1500)
  await page.locator(`${PICKER} button.pk-primary`).click()
  const restoreText = await waitForText(['已恢复新副本', '没有恢复'])
  check('从本地存档恢复副本成功', restoreText.includes('已恢复新副本'), restoreText.slice(-160).replace(/\n+/g, ' | '))
  const restored = await page.evaluate(() => window.__pagekinDebug.list('/storage/projects').map(entry => entry.name))
  check('恢复后生成新的作品副本目录', restored.filter(name => name !== bookName && !name.endsWith('.ainovel') && !name.startsWith('.')).length > 0, JSON.stringify(restored))
  await shot('a03-restored')
} catch (error) {
  check('流程执行未中断', false, error.message.split('\n')[0])
  await shot('a99-error')
  console.log('ERROR BODY:', (await bodyText()).slice(-600))
}

const failed = results.filter(item => !item.ok)
console.log(`--- 结果: ${results.length - failed.length}/${results.length} 通过 ---`)
if (logs.length) console.log('--- 控制台错误 ---\n' + logs.slice(-8).join('\n'))
await browser.close()
server.close()
process.exitCode = failed.length ? 1 : 0
