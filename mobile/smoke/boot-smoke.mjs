// 移动端构建产物在 Chromium（模拟 Android WebView）中的冒烟测试
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4179)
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
      const ext = path.extname(filePath)
      res.writeHead(200, { 'Content-Type': mime[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
      fs.createReadStream(filePath).pipe(res)
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

const waitMs = Number(process.env.SMOKE_WAIT ?? 6000)
const server = await startServer()
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome' })
const context = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
})
const page = await context.newPage()
const logs = []
page.on('console', message => logs.push(`[${message.type()}] ${message.text()}`))
page.on('pageerror', error => logs.push(`[pageerror] ${error.stack ?? error.message}`))
await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(waitMs)
await page.screenshot({ path: '/tmp/smoke-1.png', fullPage: false })
const state = await page.evaluate(() => ({
  hasApi: typeof window.aiNovelAPI,
  bootError: window.__pagekinBootError ? String(window.__pagekinBootError?.stack ?? window.__pagekinBootError) : null,
  bodyText: document.body.innerText.slice(0, 300),
  channels: window.__pagekinChannelCount ?? null,
}))
console.log(JSON.stringify(state, null, 2).slice(0, 2000))
console.log('--- console tail ---')
console.log(logs.slice(-60).join('\n'))
await browser.close()
server.close()
