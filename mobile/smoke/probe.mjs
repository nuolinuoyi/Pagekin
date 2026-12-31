// 探查移动端运行期数据布局与可用通道（调试用，不属于自动化测试）
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4181)
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.ico': 'image/x-icon',
}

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
const context = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN',
  userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
})
const page = await context.newPage()
const logs = []
page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') logs.push(`[${message.type()}] ${message.text()}`) })
page.on('pageerror', error => logs.push(`[pageerror] ${error.stack ?? error.message}`))

try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 })
  await page.waitForTimeout(3000)
  const reject = page.getByRole('button', { name: '不参与' })
  if (await reject.count()) { await reject.first().click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(400) }

  if (process.env.REUSE !== '1') {
    await page.getByText('新建作品', { exact: false }).first().click({ timeout: 8000 })
    await page.waitForTimeout(600)
    await page.locator('.pi-input').first().fill('雨夜列车')
    await page.getByText('选择', { exact: false }).first().click({ timeout: 8000 })
    await page.waitForTimeout(700)
    await page.getByText('选择此目录', { exact: false }).first().click({ timeout: 8000 })
    await page.waitForTimeout(500)
    await page.getByText('创建作品', { exact: false }).first().click({ timeout: 8000 })
    await page.waitForTimeout(4000)
  }

  const info = await page.evaluate(async () => {
    const dbg = window.__pagekinDebug
    const channels = dbg.channels()
    const listDir = (dir) => {
      try { return dbg.list(dir).map(e => ({ name: e.name, isDirectory: e.isDir, size: e.size ?? null })) } catch (e) { return String(e) }
    }
    const rootList = listDir('/storage/projects/雨夜列车')
    const metaList = listDir('/storage/projects/雨夜列车/.ai-novel')
    const nested = {}
    for (const entry of (Array.isArray(metaList) ? metaList : [])) {
      const name = entry.name
      if (name && entry.isDirectory) nested[`${name}/`] = listDir(`/storage/projects/雨夜列车/.ai-novel/${name}`)
    }
    return {
      channelCount: channels.length,
      chapterChannels: channels.filter(c => /chapter|draft|content/i.test(c)),
      projectChannels: channels.filter(c => /^project:|^db:|^fs:/i.test(c)),
      rootList,
      metaList,
      nested,
      configRoot: listDir('/home/pagekin/.config'),
      userData: listDir('/home/pagekin/.config/ai-novel-writer'),
      globalData: listDir('/home/pagekin/.config/ai-novel-writer-data'),
      recent: (() => { try { return dbg.readFile('/home/pagekin/.config/ai-novel-writer-data/recent-projects.json').slice(0, 600) } catch (e) { return String(e) } })(),
    }
  })
  console.log(JSON.stringify(info, null, 2).slice(0, 8000))
} catch (error) {
  console.log('PROBE_ERROR', error.message)
  console.log((await page.evaluate(() => document.body.innerText)).slice(0, 600))
}
console.log('--- logs ---')
console.log(logs.slice(-20).join('\n'))
await browser.close()
server.close()
