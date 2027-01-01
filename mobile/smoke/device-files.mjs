// 验证手机存储访问：选择器能进「手机存储」、导入文档到知识库、导出写入真实目录
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { zipSync, strToU8 } from 'fflate'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist-android')
const port = Number(process.env.SMOKE_PORT ?? 4195)
const shots = process.env.SHOT_DIR ?? '/tmp/pagekin-shots'
const bookName = '山雾来信'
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

// 模拟原生文件桥：内存里的「手机存储」
const installMock = initialGranted => {
  const enc = text => btoa(unescape(encodeURIComponent(text)))
  const dec = text => decodeURIComponent(escape(atob(text)))
  const state = {
    granted: initialGranted,
    root: '/storage/emulated/0',
    files: new Map([
      ['/storage/emulated/0/Download/参考.txt', '山雾散去的清晨，她带着旧地图走进车站。\n\n这是手机上的一篇参考文档。'],
      ['/storage/emulated/0/Documents/旧稿.md', '# 旧稿\n旧稿内容'],
    ]),
    dirs: [
      '/storage/emulated/0/Download',
      '/storage/emulated/0/Documents',
      ...['Alarms', 'Android', 'Audiobooks', 'Browser', 'ColorOS', 'DCIM', 'Movies', 'Music', 'Notifications', 'Pictures', 'Podcasts', 'Recordings', 'Ringtones']
        .map(name => `/storage/emulated/0/${name}`),
    ],
    rawFiles: new Map(),
    writes: [],
    reads: [],
    calls: [],
  }
  window.__mockDevice = state
  window.PagekinFs = {
    info: () => JSON.stringify({ ok: true, sdk: 35, granted: state.granted, root: state.root }),
    requestAccess: () => { state.calls.push('requestAccess'); state.granted = true },
    list: p => {
      state.calls.push(`list:${p}`)
      if (!state.granted) return JSON.stringify({ ok: false, error: 'NO_ACCESS' })
      const prefix = p.replace(/\/+$/, '') + '/'
      const entries = []
      for (const dir of state.dirs) {
        if (dir.startsWith(prefix) && !dir.slice(prefix.length).includes('/')) entries.push({ name: dir.slice(prefix.length), dir: true, size: 0, mtimeMs: 0 })
      }
      for (const [file, content] of state.files) {
        if (file.startsWith(prefix) && !file.slice(prefix.length).includes('/')) entries.push({ name: file.slice(prefix.length), dir: false, size: content.length, mtimeMs: 0 })
      }
      for (const file of state.rawFiles.keys()) {
        if (file.startsWith(prefix) && !file.slice(prefix.length).includes('/')) entries.push({ name: file.slice(prefix.length), dir: false, size: 1024, mtimeMs: 0 })
      }
      return JSON.stringify({ ok: true, entries })
    },
    stat: p => JSON.stringify({
      ok: true,
      exists: state.files.has(p) || state.rawFiles.has(p) || state.dirs.includes(p) || p === state.root,
      dir: state.dirs.includes(p) || p === state.root,
      size: state.files.has(p) ? state.files.get(p).length : (state.rawFiles.has(p) ? 1024 : 0),
      mtimeMs: 0,
    }),
    read: p => {
      state.reads.push(p)
      if (!state.granted) return JSON.stringify({ ok: false, error: 'NO_ACCESS' })
      if (state.rawFiles.has(p)) return JSON.stringify({ ok: true, data: state.rawFiles.get(p) })
      if (!state.files.has(p)) return JSON.stringify({ ok: false, error: 'NOT_A_FILE' })
      return JSON.stringify({ ok: true, data: enc(state.files.get(p)) })
    },
    write: (p, b64) => {
      state.files.set(p, dec(b64))
      state.writes.push(p)
      return JSON.stringify({ ok: true })
    },
    mkdirs: p => { state.calls.push(`mkdirs:${p}`); return JSON.stringify({ ok: true }) },
    delete: p => { state.files.delete(p); return JSON.stringify({ ok: true }) },
    rename: (from, to) => {
      const content = state.files.get(from)
      if (content !== undefined) { state.files.set(to, content); state.files.delete(from) }
      return JSON.stringify({ ok: true })
    },
  }
}

await context.addInitScript(installMock, true)

const page = await context.newPage()
const cdp = await context.newCDPSession(page)
const swipeList = async (locator) => {
  const box = await locator.boundingBox()
  if (!box) return
  const x = Math.round(box.x + box.width / 2)
  const y0 = Math.round(box.y + box.height * 0.8)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] })
  for (let i = 1; i <= 6; i += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 - i * 30 }] })
    await page.waitForTimeout(20)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(500)
}
const logs = []
page.on('console', message => { if (message.type() === 'error') logs.push(`[${message.type()}] ${message.text()}`) })
page.on('pageerror', error => logs.push(`[pageerror] ${error.message}`))
const shot = async name => { await page.screenshot({ path: `${shots}/${name}.png` }); console.log('shot', name) }
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`) }

const PICKER = '.pagekin-picker'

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

  // 弹窗里的目录列表要能用手指滑动（Radix 滚动锁会拦截外部 touchmove）
  await swipeList(page.locator(`${PICKER} ul`))
  const pickerScrollTop = await page.evaluate(() => document.querySelector('.pagekin-picker ul').scrollTop)
  check('弹窗内的目录列表可上下滑动', pickerScrollTop > 0, `scrollTop=${pickerScrollTop}`)

  await page.getByText('选择此目录', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.getByText('创建作品', { exact: false }).first().click({ timeout: 8000 })
  await page.waitForTimeout(4000)

  // 进入知识库
  await page.locator('#pk-menu-btn').click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.locator('.stage-spine .stage-row', { hasText: '知识库' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1800)
  check('进入知识库页面', (await page.getByText('导入创作资料').count()) > 0)

  // 打开导入文档选择器
  await page.getByText('导入创作资料').first().click({ timeout: 8000 })
  await page.waitForTimeout(800)
  check('打开导入文档选择面板', await page.locator(PICKER).isVisible())
  check('选择面板默认就是手机存储', (await page.locator(`${PICKER} .pk-path`).innerText()).includes('/storage/emulated/0'))
  await shot('d01-picker-device-root')

  // 手机存储根目录 → Download → 选文件
  check('进入手机存储根目录', (await page.locator(`${PICKER} .pk-path`).innerText()).includes('/storage/emulated/0'))
  check('手机存储列出 Download 目录', (await page.locator(`${PICKER} li`, { hasText: 'Download' }).count()) > 0)
  await page.locator(`${PICKER} li`, { hasText: 'Download' }).first().click()
  await page.waitForTimeout(500)
  check('Download 目录列出 参考.txt', (await page.locator(`${PICKER} li`, { hasText: '参考.txt' }).count()) > 0)
  await shot('d02-picker-device')

  await page.locator(`${PICKER} li`, { hasText: '参考.txt' }).first().click()
  await page.waitForTimeout(400)
  const primaryText = await page.locator(`${PICKER} button.pk-primary`).innerText()
  check('选中文件后按钮显示 1 个文件', primaryText.includes('1 个文件'), primaryText)
  await page.locator(`${PICKER} button.pk-primary`).click()
  await page.waitForTimeout(1500)

  // 导入完成：文档出现在知识库列表
  let imported = false
  for (let i = 0; i < 30; i += 1) {
    const body = await page.evaluate(() => document.body.innerText)
    if (body.includes('参考')) { imported = true; break }
    await page.waitForTimeout(500)
  }
  check('导入的手机文档出现在知识库列表', imported)
  await shot('d03-imported')

  // 导入后应用内不保留副本
  const importsDirExists = await page.evaluate(() => window.__pagekinDebug.exists('/storage/imports'))
  check('导入后应用内不保留副本', importsDirExists === false)
  const listedFiles = await page.evaluate(() => [...window.__mockDevice.files.keys()])
  check('手机上的原文件仍原样保留', listedFiles.includes('/storage/emulated/0/Download/参考.txt'))

  // 关闭导入后自动打开的运行面板
  const sheetClose = page.locator('.pi-sheet-head button').first()
  if (await sheetClose.count()) { await sheetClose.click(); await page.waitForTimeout(500) }
  await shot('d03b-kb-list')

  // 手机窄屏：点开资料后原文区单栏铺满，可返回列表
  await page.locator('.stage-kb-doc', { hasText: '参考' }).first().click()
  await page.waitForTimeout(900)
  const readerLayout = await page.evaluate(() => {
    const reader = document.querySelector('.stage-kb-reader')
    const docs = document.querySelector('.stage-kb-docs')
    if (!reader || !docs) return null
    return {
      readerWidth: Math.round(reader.getBoundingClientRect().width),
      docsHidden: getComputedStyle(docs).display === 'none',
      backVisible: getComputedStyle(document.querySelector('.stage-kb-backrow')).display !== 'none',
    }
  })
  check('手机窄屏资料原文单栏铺满', Boolean(readerLayout && readerLayout.docsHidden && readerLayout.readerWidth > 340), JSON.stringify(readerLayout))
  check('资料原文页显示返回按钮', Boolean(readerLayout && readerLayout.backVisible))
  await shot('d04-kb-reader')
  await page.locator('.stage-kb-backrow button').click()
  await page.waitForTimeout(600)
  const backToList = await page.evaluate(() => getComputedStyle(document.querySelector('.stage-kb-docs')).display !== 'none')
  check('返回资料列表', backToList)

  // 导出：授权目录并写入真实存储
  await page.locator(`${PICKER}`).count().catch(() => 0)
  const grantPromise = page.evaluate(() => window.__pagekinDebug.invoke('dialog:select-export-directory'))
  await page.waitForTimeout(500)
  check('打开导出目录选择面板', await page.locator(PICKER).isVisible())
  check('导出目录选择面板默认在手机存储', (await page.locator(`${PICKER} .pk-path`).innerText()).includes('/storage/emulated/0'))
  await page.locator(`${PICKER} li`, { hasText: 'Download' }).first().click()
  await page.waitForTimeout(400)
  await page.locator(`${PICKER} button.pk-primary`).click()
  const grant = await grantPromise
  check('选中手机目录后返回导出授权', Boolean(grant) && typeof grant.grantId === 'string', JSON.stringify(grant).slice(0, 120))

  const writeResult = await page.evaluate(async gid => window.__pagekinDebug.invoke('fs:grant-write-file', gid, '导出测试.txt', '导出内容 abc'), grant.grantId)
  console.log('grant-write-file =>', JSON.stringify(writeResult))
  check('grant 写文件返回成功', Boolean(writeResult && writeResult.success), JSON.stringify(writeResult).slice(0, 160))
  const deviceFiles = await page.evaluate(() => [...window.__mockDevice.files.entries()])
  const written = deviceFiles.find(([p]) => p === '/storage/emulated/0/Download/导出测试.txt')
  check('真实目录收到导出文件', Boolean(written) && written[1] === '导出内容 abc', written ? `${written[0]} len=${written[1].length}` : JSON.stringify(deviceFiles.map(x => x[0])))

  // Skill 导入：手机上的文件夹与 zip 压缩包（之前 zip 因 zlib 桩、文件夹因 device-out 无读穿透均报「无法读取所选的文件或文件夹 / 文件夹需含 SKILL.md」）
  const skillMarkdown = '---\nname: my-skill\ndescription: 测试用写作 Skill\n---\n写的时候把句子收紧一点。'
  const zipBase64 = Buffer.from(zipSync({
    '我的Skill/SKILL.md': strToU8('---\nname: zip-skill\ndescription: 压缩包里的 Skill\n---\n写短句。'),
    '我的Skill/notes.txt': strToU8('一些参考'),
  })).toString('base64')
  await page.evaluate(([markdown, zipData]) => {
    const state = window.__mockDevice
    state.dirs.push('/storage/emulated/0/Download/我的Skill')
    state.files.set('/storage/emulated/0/Download/SKILL.md', markdown)
    state.files.set('/storage/emulated/0/Download/我的Skill/SKILL.md', markdown)
    state.files.set('/storage/emulated/0/Download/我的Skill/notes.txt', '附带的参考笔记')
    state.rawFiles.set('/storage/emulated/0/Download/我的Skill.zip', zipData)
  }, [skillMarkdown, zipBase64])
  await page.locator('#pk-menu-btn').click({ timeout: 8000 })
  await page.waitForTimeout(500)
  await page.locator('.stage-spine .stage-row', { hasText: '设置' }).first().click({ timeout: 8000 })
  await page.waitForTimeout(1500)
  await page.locator('.stage-set-pages').selectOption('skills')
  await page.waitForTimeout(1000)
  const skillDialogText = async () => (await page.locator('.pi-dialog, [role="dialog"]').first().innerText().catch(() => '')).replace(/\n+/g, ' | ')
  const pickSkill = async (kindLabel, steps) => {
    await page.getByRole('button', { name: '导入 Skill…' }).click({ timeout: 8000 })
    await page.waitForTimeout(700)
    await page.getByRole('button', { name: kindLabel, exact: true }).click({ timeout: 8000 })
    await page.waitForTimeout(900)
    for (const name of steps) {
      await page.locator(`${PICKER} li`, { hasText: name }).first().click()
      await page.waitForTimeout(500)
    }
    await page.locator(`${PICKER} button.pk-primary`).click()
    await page.waitForTimeout(1400)
  }
  await pickSkill('选择文件', ['Download', '我的Skill.zip'])
  const zipText = await skillDialogText()
  check('手机上的 Skill 压缩包能读取并识别', zipText.includes('压缩包里的 Skill') && !zipText.includes('无法读取'), zipText.slice(0, 200))
  await page.getByRole('button', { name: '安装', exact: true }).click({ timeout: 8000 })
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: '确认', exact: true }).click({ timeout: 8000 })
  await page.waitForTimeout(1800)
  check('Skill 压缩包能安装成功', (await page.evaluate(() => document.body.innerText)).includes('zip-skill'))

  await pickSkill('选择文件夹', ['Download', '我的Skill'])
  const folderText = await skillDialogText()
  check('手机上的 Skill 文件夹能读取并识别（device-out 读穿透）', folderText.includes('本机文件夹') && folderText.includes('测试用写作 Skill') && !folderText.includes('文件夹需含 SKILL.md'), folderText.slice(0, 220))
  await page.getByRole('button', { name: '安装', exact: true }).click({ timeout: 8000 })
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: '确认', exact: true }).click({ timeout: 8000 })
  await page.waitForTimeout(1800)
  check('Skill 文件夹能安装成功', (await page.evaluate(() => document.body.innerText)).includes('已安装「my-skill」'))
  await shot('d05-skill-imported')

  // 未授权：先显示授权按钮，授权后列表自动刷新
  const context2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' })
  await context2.addInitScript(installMock, false)
  const page2 = await context2.newPage()
  await page2.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 })
  await page2.waitForTimeout(2500)
  const pickerPromise = page2.evaluate(() => window.aiNovelAPI.invoke('dialog:select-knowledge-files'))
  await page2.waitForSelector('.pagekin-picker', { timeout: 15000 })
  const grantButton = page2.locator(`${PICKER} button.pk-grant`)
  check('未授权时显示授权按钮', await grantButton.isVisible())
  check('未授权时提示所有文件访问权限', (await page2.locator(`${PICKER} .pk-note`).innerText()).includes('所有文件访问权限'))
  await grantButton.click()
  await page2.waitForTimeout(2200)
  check('授权后自动列出手机目录', (await page2.locator(`${PICKER} li`, { hasText: 'Download' }).count()) > 0)
  await page2.locator(`${PICKER} button`, { hasText: '取消' }).click()
  await pickerPromise
  await context2.close()
} catch (error) {
  check('流程执行未中断', false, error.message.split('\n')[0])
  await shot('d99-error')
  console.log('ERROR BODY:', (await page.evaluate(() => document.body.innerText)).slice(0, 800))
}

const failed = results.filter(item => !item.ok)
console.log(`--- 结果: ${results.length - failed.length}/${results.length} 通过 ---`)
if (logs.length) console.log('--- 控制台错误 ---\n' + logs.slice(-8).join('\n'))
await browser.close()
server.close()
process.exitCode = failed.length ? 1 : 0
