// 手机端全局布局巡检：逐页扫描横向溢出、被裁切控件、过小可点区域与浮动保存按钮遮挡
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4194)
const shots = process.env.SHOT_DIR ?? '/tmp/pagekin-shots'
const bookName = '布局巡检'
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
const viewport = { width: Number(process.env.VIEW_W ?? 390), height: Number(process.env.VIEW_H ?? 844) }
const context = await browser.newContext({ viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' })
const page = await context.newPage()
const logs = []
page.on('pageerror', error => logs.push(`[pageerror] ${error.message}`))
const shot = async name => { await page.screenshot({ path: `${shots}/${name}.png` }) }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }

const audit = async label => {
  const report = await page.evaluate(() => {
    const width = window.innerWidth
    const issues = { overflow: [], clipped: [], small: [], cover: [] }
    const visible = el => {
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
      const rect = el.getBoundingClientRect()
      return rect.width >= 2 && rect.height >= 2
    }
    for (const el of document.querySelectorAll('.stage-shell *, #pk-menu-btn, #pk-save-btn, .pi-popover, .pi-menu, .pi-dialog, .pi-toast-stack *')) {
      if (!visible(el)) continue
      if (el.closest('.stage-spine') && !document.documentElement.classList.contains('pk-spine-open')) continue
      const rect = el.getBoundingClientRect()
      const name = (typeof el.className === 'string' ? el.className : el.tagName).slice(0, 40) || el.tagName
      if (rect.right > width + 1 || rect.left < -1) {
        issues.overflow.push(`${name} L=${Math.round(rect.left)} R=${Math.round(rect.right)}`)
      }
      const style = getComputedStyle(el)
      if ((style.overflowX === 'hidden' || style.overflow === 'hidden') && el.scrollWidth > el.clientWidth + 6 && el.clientWidth > 0 && style.textOverflow !== 'ellipsis') {
        issues.clipped.push(`${name} sw=${el.scrollWidth} cw=${el.clientWidth}`)
      }
      if (el.matches('button, [role="button"], a, select, input[type="checkbox"], [role="menuitem"], [role="tab"]')) {
        if ((rect.height < 28 || rect.width < 28) && !el.closest('.stage-ch-tabs, .stage-tabs') && !el.classList.contains('stage-capsule')) {
          issues.small.push(`${name} ${Math.round(rect.width)}x${Math.round(rect.height)} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 10)}"`)
        }
      }
    }
    // 浮动保存按钮是否压住别的可点控件
    const save = document.querySelector('#pk-save-btn')
    if (save && getComputedStyle(save).display !== 'none') {
      const b = save.getBoundingClientRect()
      const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
      if (hit && !save.contains(hit)) issues.cover.push(`保存按钮被遮挡: ${hit.className || hit.tagName}`)
      for (const el of document.querySelectorAll('.stage-shell button, .stage-shell a, .stage-shell textarea, .stage-shell input')) {
        if (!visible(el) || el === save) continue
        const r = el.getBoundingClientRect()
        if (r.width < 2 || r.height < 2) continue
        if (r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom) {
          issues.cover.push(`保存按钮压住可点控件: ${(el.className && String(el.className).slice(0, 30)) || el.tagName} "${(el.textContent || '').trim().slice(0, 12)}"`)
        }
      }
    }
    if (document.documentElement.scrollWidth > width + 1) issues.overflow.push(`文档横向滚动 ${document.documentElement.scrollWidth} > ${width}`)
    for (const key of Object.keys(issues)) issues[key] = [...new Set(issues[key])].slice(0, 8)
    return issues
  })
  const total = Object.values(report).reduce((sum, list) => sum + list.length, 0)
  check(`布局巡检：${label}`, total === 0, total === 0 ? '' : `${total} 项问题（见上方列表）`)
  if (total) console.log(`\n[巡检:${label}]`)
  for (const [kind, list] of Object.entries(report)) for (const line of list) console.log(`  - ${kind}: ${line}`)
  return total
}

try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 })
  await page.waitForTimeout(3000)
  const reject = page.getByRole('button', { name: '不参与' })
  if (await reject.count()) { await reject.first().click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(400) }
  await audit('书库空态')
  await page.getByText('新建作品', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(600)
  await audit('新建作品对话框')
  await page.locator('.pi-input').first().fill(bookName)
  await page.getByText('选择', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(700)
  await page.getByText('选择此目录', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.getByText('创建作品', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(4000)
  await shot('u-setup')
  await audit('作品设定页')

  await page.locator('#pk-menu-btn').click({ timeout: 8000 })
  await page.waitForTimeout(600)
  await audit('目录抽屉')
  await page.locator('.stage-spine .stage-row', { hasText: '设置' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1500)
  await audit('设置页')

  const stages = ['设定', '架构', '蓝图', '正文']
  for (const stage of stages) {
    await page.locator('#pk-menu-btn').click({ timeout: 8000 })
    await page.waitForTimeout(500)
    const row = page.locator('.stage-spine .stage-row', { hasText: stage }).first()
    if (!(await row.count())) { console.log('跳过（无此阶段）:', stage); await page.keyboard.press('Escape'); await page.evaluate(() => window.__pagekinHandleBack?.()); await page.waitForTimeout(300); continue }
    await row.click({ timeout: 8000 })
    await page.waitForTimeout(1800)
    const start = page.getByRole('button', { name: '自己起笔' })
    if (await start.count()) { await start.first().click(); await page.waitForTimeout(1200) }
    await shot(`u-stage-${stage}`)
    await audit(`阶段:${stage}`)
  }

  // 蓝图页（有章节时）：手机端单栏，列表与章节卡片切换，头部不挤成多排
  await page.locator('#pk-menu-btn').click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.locator('.stage-spine .stage-row', { hasText: '蓝图' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1600)
  const moreBp = page.getByRole('button', { name: '更多蓝图操作' })
  for (let i = 0; i < 3; i += 1) {
    if (await page.locator('.stage-bp-back').isVisible().catch(() => false)) {
      await page.locator('.stage-bp-back').click()
      await page.waitForTimeout(400)
    }
    await moreBp.click({ timeout: 8000 })
    await page.waitForTimeout(350)
    await page.getByText('新建章节', { exact: false }).first().click({ timeout: 8000 })
    await page.waitForTimeout(500)
  }
  if (await page.locator('.stage-bp-back').isVisible().catch(() => false)) {
    await page.locator('.stage-bp-back').click()
    await page.waitForTimeout(400)
  }
  await shot('u-bp-list')
  await audit('蓝图列表')
  const bpList = await page.evaluate(() => {
    const rect = selector => {
      const el = document.querySelector(selector)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { h: Math.round(r.height), display: getComputedStyle(el).display }
    }
    return {
      head: rect('.stage-bp-head'),
      actions: rect('.stage-bp-actions'),
      plan: rect('.stage-bp-plan'),
      card: rect('.stage-bp-card'),
      count: document.querySelectorAll('.stage-bp-plan-item').length,
    }
  })
  check('蓝图页头部压成一行（≤100px）', Boolean(bpList.head && bpList.head.h <= 100), JSON.stringify(bpList.head))
  check('蓝图页操作按钮单排不换行（≤44px）', Boolean(bpList.actions && bpList.actions.h <= 44), JSON.stringify(bpList.actions))
  check('蓝图页默认只显示章节列表', Boolean(bpList.count === 3 && bpList.plan && bpList.plan.display !== 'none' && bpList.card && bpList.card.display === 'none'), JSON.stringify(bpList))

  await page.locator('.stage-bp-plan-item').first().click()
  await page.waitForTimeout(600)
  await shot('u-bp-card')
  await audit('蓝图章节卡片')
  const bpCard = await page.evaluate(() => {
    const rect = selector => {
      const el = document.querySelector(selector)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { h: Math.round(r.height), display: getComputedStyle(el).display }
    }
    const card = document.querySelector('.stage-bp-card')
    const ta = document.querySelector('.stage-bp-ctl')
    return {
      plan: rect('.stage-bp-plan'),
      card: rect('.stage-bp-card'),
      head: rect('.stage-bp-head'),
      back: rect('.stage-bp-back'),
      tall: card ? card.getBoundingClientRect().height > window.innerHeight * 0.3 : false,
      cardSW: card?.scrollWidth ?? 0,
      cardCW: card?.clientWidth ?? 0,
      taW: ta ? Math.round(ta.getBoundingClientRect().width) : 0,
      taRight: ta ? Math.round(ta.getBoundingClientRect().right) : 0,
    }
  })
  check('点开章节后卡片整屏铺开、列表与头部收起', Boolean(bpCard.card && bpCard.card.display !== 'none' && bpCard.tall && bpCard.plan && bpCard.plan.display === 'none' && bpCard.head && bpCard.head.display === 'none'), JSON.stringify(bpCard))
  check('蓝图卡片不横向溢出', Boolean(bpCard.cardSW <= bpCard.cardCW && bpCard.taRight <= viewport.width), JSON.stringify(bpCard))
  check('蓝图卡片显示返回列表按钮', Boolean(bpCard.back && bpCard.back.display !== 'none'), JSON.stringify(bpCard.back))
  await page.locator('.stage-bp-back').click()
  await page.waitForTimeout(400)
  check('从蓝图卡片返回章节列表', await page.evaluate(() => getComputedStyle(document.querySelector('.stage-bp-plan')).display !== 'none'))

  // 顶栏搜索面板
  await page.locator('.stage-topbar .stage-search').click({ timeout: 8000 })
  await page.waitForTimeout(700)
  await shot('u-palette')
  await audit('命令面板')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)

  // 正文页「更多」菜单
  const more = page.getByRole('button', { name: '更多操作' })
  if (await more.count()) {
    await more.first().click({ timeout: 8000 })
    await page.waitForTimeout(600)
    await shot('u-more')
    await audit('章节更多菜单')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
  }

  // 长文本后编辑器布局
  const editor = page.locator('.cm-content').first()
  if (await editor.count()) {
    await editor.click()
    await page.keyboard.type('夜色沉下来，镜子里的十岁女孩抬起手，指尖贴在玻璃上，像是在等她把同样的动作慢慢做完。'.repeat(12))
    await page.waitForTimeout(1500)
    await shot('u-editor')
    await audit('正文编辑器')
  }
} catch (error) {
  check('流程执行未中断', false, error.message.split('\n')[0])
  console.log(error.stack?.split('\n').slice(0, 10).join('\n'))
}
const failed = results.filter(item => !item.ok)
console.log(`--- 结果: ${results.length - failed.length}/${results.length} 通过 ---`)
if (logs.length) console.log('--- 页面错误 ---\n' + logs.slice(-6).join('\n'))
await browser.close()
server.close()
process.exitCode = failed.length ? 1 : 0
