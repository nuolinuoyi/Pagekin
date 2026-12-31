// 驱动移动端构建产物走核心写作流程：新建作品 → 起笔 → 输入 → 保存 → 重载 → 重新打开
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4180)
const shots = process.env.SHOT_DIR ?? '/tmp/pagekin-shots'
const bookName = '雨夜列车'
const proseText = '雨敲着车窗，车厢里只剩一盏昏黄的灯。'
fs.mkdirSync(shots, { recursive: true })
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.ico': 'image/x-icon',
}

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0])
      let filePath = path.join(root, urlPath === '/' ? 'index.html' : urlPath)
      if (!filePath.startsWith(root)) { res.writeHead(403); res.end(); return }
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) filePath = path.join(filePath, 'index.html')
      if (!fs.existsSync(filePath)) filePath = path.join(root, 'index.html')
      res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
      fs.createReadStream(filePath).pipe(res)
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

const server = await startServer()
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome' })
const context = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN',
  userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
})
const page = await context.newPage()
const logs = []
page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') logs.push(`[${message.type()}] ${message.text()}`) })
page.on('pageerror', error => logs.push(`[pageerror] ${error.stack ?? error.message}`))
const shot = async name => { await page.screenshot({ path: `${shots}/${name}.png` }); console.log('shot', name) }
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const bodyText = async () => (await page.evaluate(() => document.body.innerText)).slice(0, 1200)
const dismissTelemetry = async () => {
  const reject = page.getByRole('button', { name: '不参与' })
  if (await reject.count()) {
    await reject.first().click({ timeout: 5000 }).catch(() => {})
    await page.waitForTimeout(500)
  }
}
const openDrawerRow = async label => {
  await page.locator('#pk-menu-btn').click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.locator('.stage-spine .stage-row', { hasText: label }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1500)
}
const step = process.env.STEPS ?? 'all'

try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 })
  await page.waitForTimeout(3000)
  await dismissTelemetry()
  await shot('01-library')
  const boot = await page.evaluate(() => ({ debug: !!window.__pagekinDebug, channels: window.__pagekinDebug?.channels?.().length ?? 0 }))
  check('应用启动，主进程通道注册', boot.debug && boot.channels > 300, `channels=${boot.channels}`)

  if (step.includes('all') || step.includes('create')) {
    await page.getByText('新建作品', { exact: false }).first().click({ timeout: 8000 })
    await page.waitForTimeout(600)
    await page.locator('.pi-input').first().fill(bookName)
    await page.getByText('选择', { exact: false }).first().click({ timeout: 8000 })
    await page.waitForTimeout(800)
    await shot('02-folder-picker')
    await page.getByText('选择此目录', { exact: false }).first().click({ timeout: 8000 })
    await page.waitForTimeout(600)
    await shot('03-new-filled')
    await page.getByText('创建作品', { exact: false }).first().click({ timeout: 8000 })
    await page.waitForTimeout(4000)
    await shot('04-after-create')
    const created = await bodyText()
    check('新建作品并进入设定向导', created.includes(bookName) && created.includes('设定'), created.split('\n').slice(0, 3).join(' / '))
    const bio = page.locator('textarea').first()
    if (await bio.count()) {
      await bio.fill('穿越前是个高中生，穿越后变成了粉毛小萝莉')
      let setupSaved = false
      for (let i = 0; i < 40; i += 1) {
        const state = await page.evaluate(() => {
          const saved = document.querySelector('.stage-saved')
          return saved ? { dirty: saved.getAttribute('data-dirty'), text: (saved.textContent || '').trim() } : null
        })
        if (state && state.dirty !== 'true' && state.text.includes('已保存')) { setupSaved = true; break }
        await page.waitForTimeout(200)
      }
      check('设定页填写后自动保存', setupSaved)
      await shot('04b-setup-autosaved')
    }
  }

  if (step.includes('all') || step.includes('edit')) {
    await openDrawerRow('正文')
    await page.waitForTimeout(800)
    await shot('05-manuscript')
    const start = page.getByRole('button', { name: '自己起笔' })
    if (await start.count()) { await start.first().click(); await page.waitForTimeout(1500) }
    await shot('06-editor')
    const editor = page.locator('.cm-content').first()
    check('正文页进入 CodeMirror 编辑器', (await editor.count()) > 0)
    await editor.click()
    await page.keyboard.type(proseText)
    await shot('07-typed')
    const saveButton = page.locator('#pk-save-btn')
    check('编辑器提供触屏保存按钮', (await saveButton.isVisible()))
    let autoSaved = false
    for (let i = 0; i < 40; i += 1) {
      const state = await page.evaluate(() => {
        const saved = document.querySelector('.stage-saved')
        return saved ? { dirty: saved.getAttribute('data-dirty'), text: (saved.textContent || '').trim() } : null
      })
      if (state && state.dirty !== 'true' && state.text.includes('已保存')) { autoSaved = true; break }
      await page.waitForTimeout(200)
    }
    check('未点保存时编辑内容在数秒内自动保存', autoSaved)
    await shot('08-saved')
    await saveButton.click()
    await page.waitForTimeout(1200)
    const saved = await bodyText()
    check('点击保存后仍为已保存状态', saved.includes('已保存') && !saved.includes('未保存的修改'), saved.split('\n').slice(0, 3).join(' / '))
    const dbInfo = await page.evaluate(name => {
      try {
        const dir = `/storage/projects/${name}/.ai-novel`
        return { length: window.__pagekinDebug.readFile(`${dir}/project.db`).length, list: window.__pagekinDebug.list(dir) }
      } catch (error) { return { error: String(error), list: null } }
    }, bookName)
    check('SQLite 数据库已落盘到虚拟文件系统', dbInfo.length > 1000, `project.db decoded length=${dbInfo.length ?? 'ERROR'} ${dbInfo.error ?? ''} ${JSON.stringify(dbInfo.list ?? [])}`)
    const dbBase64 = await page.evaluate(name => window.__pagekinDebug.readBase64(`/storage/projects/${name}/.ai-novel/project.db`), bookName)
    fs.writeFileSync('/tmp/pagekin-project.db', Buffer.from(dbBase64, 'base64'))
    const sqliteReport = execFileSync('python3', ['-c', "import sqlite3;c=sqlite3.connect('/tmp/pagekin-project.db');print(c.execute('PRAGMA user_version').fetchone()[0]);print(c.execute('PRAGMA integrity_check').fetchone()[0]);print(len(c.execute(\"select name from sqlite_master where type in ('table','view')\").fetchall()))"]).toString().trim().split('\n')
    check('project.db 是合法 SQLite（user_version=15, integrity ok）', sqliteReport[0] === '15' && sqliteReport[1] === 'ok' && Number(sqliteReport[2]) > 20, sqliteReport.join(' / '))
    await page.waitForTimeout(800)
    await page.evaluate(() => { window.__pagekinDebug.flush() })
  }

  if (step.includes('all') || step.includes('reload')) {
    await page.reload({ waitUntil: 'load', timeout: 60000 })
    await page.waitForTimeout(3500)
    await dismissTelemetry()
    await shot('09-reloaded-library')
    const library = await bodyText()
    check('重载后书架仍有作品（VFS 持久化）', library.includes(bookName), library.split('\n').slice(0, 3).join(' / '))
    await page.getByRole('button', { name: `预览《${bookName}》` }).click({ timeout: 8000 })
    await page.waitForTimeout(1000)
    await shot('10-preview')
    await page.getByText(`打开《${bookName}》`, { exact: false }).first().click({ timeout: 8000 })
    await page.waitForTimeout(3500)
    await shot('11-reopened')
    const reopened = await bodyText()
    check('重载后重新打开作品', reopened.includes('设定') || reopened.includes('正文'), reopened.split('\n').slice(0, 4).join(' / '))
    // 作品可能停在设定页，进正文看看草稿还在
    if (!reopened.includes('草稿 v')) {
      await openDrawerRow('正文')
      await page.waitForTimeout(1000)
      await shot('12-manuscript-after-reload')
    }
    const manuscript = await bodyText()
    check('重载后正文与字数恢复', manuscript.includes('雨敲着车窗') && manuscript.includes('16 字'),
      manuscript.split('\n').slice(0, 6).join(' / '))
  }
} catch (error) {
  check('流程执行未中断', false, error.message.split('\n')[0])
  await shot('99-error')
  console.log('ERROR BODY:', (await page.evaluate(() => document.body.innerText)).slice(0, 800))
}
const failed = results.filter(item => !item.ok)
console.log(`--- 结果: ${results.length - failed.length}/${results.length} 通过 ---`)
if (failed.length) console.log('失败项:', failed.map(item => item.name).join('、'))
console.log('--- 控制台错误/警告（末尾 30 条） ---')
console.log(logs.slice(-30).join('\n'))
await browser.close()
server.close()
process.exitCode = failed.length ? 1 : 0
