// 移动端文件/目录选择面板：支持应用目录（VFS）与手机存储（真实文件）两种来源
import {
  deviceFsAvailable,
  deviceFsInfo,
  deviceFsList,
  deviceFsRead,
  deviceFsRequestAccess,
  deviceFsStat,
} from './device-fs'
import { registerDeviceOut } from './device-out'
import { normalizePath, vfsExists, vfsMkdir, vfsReaddir, vfsWriteFile } from './vfs'

export interface PickerOptions {
  title: string
  startPath?: string
  /** dir：选目录（默认）；file：选文件；save：选目录并输入文件名 */
  mode?: 'dir' | 'file' | 'save'
  multiple?: boolean
  fileName?: string
  accept?: string[]
}

const IMPORTS_DIR = '/storage/imports'

const mStyle = `
.pagekin-picker-mask{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;pointer-events:auto!important}
.pagekin-picker{pointer-events:auto!important;width:100%;max-width:560px;max-height:78vh;background:var(--surface,#fff);color:var(--ink,#1f2328);border-radius:18px 18px 0 0;display:flex;flex-direction:column;font-family:system-ui,sans-serif;box-shadow:0 -8px 32px rgba(0,0,0,.25)}
.pagekin-picker header{padding:14px 18px 8px;font-size:16px;font-weight:600}
.pagekin-picker .pk-path{padding:0 18px 8px;font-size:12px;opacity:.6;word-break:break-all}
.pagekin-picker ul{list-style:none;margin:0;padding:0 8px 8px;overflow:auto;flex:1}
.pagekin-picker li{padding:12px 12px;border-radius:10px;display:flex;align-items:center;gap:10px;font-size:15px;word-break:break-all}
.pagekin-picker li:active{background:rgba(120,120,120,.14)}
.pagekin-picker .pk-foot{display:flex;gap:10px;padding:12px 16px 20px;border-top:1px solid rgba(128,128,128,.18)}
.pagekin-picker button{flex:1;min-height:44px;border-radius:12px;border:none;font-size:15px;background:rgba(128,128,128,.16);color:inherit}
.pagekin-picker button.pk-primary{background:var(--accent,#2c4a8c);color:#fff}
.pagekin-picker button[disabled]{opacity:.45}
.pagekin-picker input.pk-name{width:100%;min-height:42px;border-radius:10px;border:1px solid rgba(128,128,128,.35);padding:0 12px;font-size:15px;background:transparent;color:inherit}
.pagekin-picker .pk-note{padding:0 18px 10px;font-size:13px;color:#b45309}
.pagekin-picker .pk-grant{flex:none;min-height:40px;margin:0 18px 12px;padding:0 16px;border-radius:10px;background:var(--accent,#2c4a8c);color:#fff;font-size:14px}
`

function ensureStyle(): void {
  if (document.getElementById('pagekin-picker-style')) return
  const style = document.createElement('style')
  style.id = 'pagekin-picker-style'
  style.textContent = mStyle
  document.head.appendChild(style)
}

function deviceParent(path: string, root: string): string {
  if (path === root) return root
  const index = path.lastIndexOf('/')
  if (index <= 0) return root
  const parent = path.slice(0, index) || '/'
  return parent.startsWith(root) ? parent : root
}

function uniqueName(name: string, used: Set<string>): string {
  if (!used.has(name)) return name
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base} (${i})${ext}`
    if (!used.has(candidate)) return candidate
  }
  return `${base}-${Date.now()}${ext}`
}

/** 把手机上的真实文件复制进 VFS，返回可交给业务代码的 VFS 路径 */
function copyDeviceFilesToVfs(realPaths: string[]): string[] {
  const batch = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
  const dir = `${IMPORTS_DIR}/${batch}`
  vfsMkdir(dir, true)
  const out: string[] = []
  const used = new Set<string>()
  for (const real of realPaths) {
    const data = deviceFsRead(real)
    if (!data) continue
    const rawName = real.slice(real.lastIndexOf('/') + 1) || 'file'
    const name = uniqueName(rawName, used)
    used.add(name)
    const target = `${dir}/${name}`
    vfsWriteFile(target, data)
    out.push(target)
  }
  return out
}

/** 弹出选择面板：返回 VFS 路径列表（null 表示取消） */
export function showPicker(options: PickerOptions): Promise<string[] | null> {
  ensureStyle()
  const mode = options.mode ?? 'dir'
  return new Promise(resolve => {
    let view: 'vfs' | 'device' = 'vfs'
    let vfsCurrent = normalizePath(options.startPath ?? '/storage/projects')
    if (!vfsExists(vfsCurrent)) vfsMkdir(vfsCurrent, true)
    let deviceInfo = deviceFsInfo()
    let deviceCurrent = deviceInfo?.root ?? '/storage/emulated/0'
    const selected = new Set<string>()
    let pollTimer: number | undefined

    const mask = document.createElement('div')
    mask.className = 'pagekin-picker-mask'
    const panel = document.createElement('div')
    panel.className = 'pagekin-picker'
    panel.innerHTML = `<header>${options.title}</header><div class="pk-path"></div><div class="pk-extra"></div><ul></ul><div class="pk-note" hidden></div>`
    const footer = document.createElement('div')
    footer.className = 'pk-foot'
    panel.appendChild(footer)
    mask.appendChild(panel)
    document.body.appendChild(mask)

    const extra = panel.querySelector('.pk-extra') as HTMLDivElement
    const note = panel.querySelector('.pk-note') as HTMLDivElement
    let nameInput: HTMLInputElement | undefined
    if (mode === 'save') {
      nameInput = document.createElement('input')
      nameInput.className = 'pk-name'
      nameInput.placeholder = '文件名'
      nameInput.value = options.fileName ?? ''
      extra.style.padding = '0 16px 10px'
      extra.appendChild(nameInput)
    }
    if (deviceFsAvailable()) {
      const grant = document.createElement('button')
      grant.type = 'button'
      grant.className = 'pk-grant'
      grant.textContent = '允许访问手机文件'
      grant.hidden = true
      grant.addEventListener('click', () => {
        deviceFsRequestAccess()
        startPolling()
      })
      extra.appendChild(grant)
    }

    const close = (result: string[] | null): void => {
      if (pollTimer !== undefined) window.clearInterval(pollTimer)
      window.removeEventListener('focus', onWindowFocus)
      mask.remove()
      resolve(result)
    }
    const onWindowFocus = (): void => { refreshDeviceInfo() }

    const refreshDeviceInfo = (): void => {
      const next = deviceFsInfo()
      if (!next) return
      const changed = !deviceInfo || deviceInfo.granted !== next.granted
      deviceInfo = next
      if (changed) render()
    }

    const startPolling = (): void => {
      if (pollTimer !== undefined) return
      pollTimer = window.setInterval(() => {
        const next = deviceFsInfo()
        if (next && next.granted) { deviceInfo = next; render() }
      }, 1200)
    }

    const primary = document.createElement('button')
    primary.className = 'pk-primary'
    const cancelButton = document.createElement('button')
    cancelButton.textContent = '取消'
    cancelButton.addEventListener('click', () => close(null))
    footer.appendChild(cancelButton)
    footer.appendChild(primary)

    const showNote = (text: string): void => {
      note.textContent = text
      note.hidden = !text
    }

    const primaryLabel = (): string => {
      if (mode === 'file') return selected.size > 0 ? `选择 ${selected.size} 个文件` : '选择文件'
      if (mode === 'save') return '保存'
      return '选择此目录'
    }

    const joinName = (base: string, name: string): string => {
      const cleaned = name.replace(/[\\/]+/g, '').trim()
      return `${base.replace(/\/+$/, '')}/${cleaned}`
    }

    primary.addEventListener('click', () => {
      showNote('')
      if (mode === 'file') {
        if (selected.size === 0) return
        const picks = [...selected]
        if (view === 'device') {
          const copies = copyDeviceFilesToVfs(picks)
          if (copies.length === 0) { showNote('读取所选文件失败，请确认已授权'); return }
          close(copies)
        } else {
          close(picks)
        }
        return
      }
      if (mode === 'save') {
        const name = nameInput?.value.trim() ?? ''
        if (!name) { showNote('请输入文件名'); nameInput?.focus(); return }
        if (view === 'device') {
          const mount = registerDeviceOut(deviceCurrent)
          vfsMkdir(mount, true)
          close([joinName(mount, name)])
          return
        }
        close([joinName(vfsCurrent, name)])
        return
      }
      if (view === 'device') {
        const mount = registerDeviceOut(deviceCurrent)
        vfsMkdir(mount, true)
        close([mount])
        return
      }
      close([vfsCurrent])
    })

    const addRow = (text: string, onTap: () => void): void => {
      const item = document.createElement('li')
      item.textContent = text
      item.addEventListener('click', onTap)
      const list = panel.querySelector('ul') as HTMLUListElement
      list.appendChild(item)
    }

    const switchView = (next: 'vfs' | 'device'): void => {
      selected.clear()
      showNote('')
      view = next
      if (next === 'device') {
        deviceInfo = deviceFsInfo()
        if (deviceInfo && !deviceCurrent.startsWith(deviceInfo.root)) deviceCurrent = deviceInfo.root
      }
      render()
    }

    const render = (): void => {
      const pathLabel = panel.querySelector('.pk-path') as HTMLDivElement
      pathLabel.textContent = view === 'device' ? `手机存储 ${deviceCurrent}` : vfsCurrent
      const list = panel.querySelector('ul') as HTMLUListElement
      list.innerHTML = ''
      const grant = panel.querySelector('.pk-grant') as HTMLButtonElement | null
      if (grant) grant.hidden = !(view === 'device' && deviceInfo !== null && !deviceInfo.granted)

      if (view === 'vfs') {
        if (deviceFsAvailable()) addRow('📱 手机存储', () => switchView('device'))
      } else {
        addRow('🗂 应用目录', () => switchView('vfs'))
      }
      primary.textContent = primaryLabel()
      primary.disabled = mode === 'file' && selected.size === 0

      if (view === 'vfs') {
        if (vfsCurrent !== '/') addRow('⬆︎ 上一级', () => { vfsCurrent = normalizePath(vfsCurrent + '/..'); render() })
        try {
          for (const entry of vfsReaddir(vfsCurrent)) {
            if (entry.isDir) {
              addRow(`📁 ${entry.name}`, () => { vfsCurrent = normalizePath(vfsCurrent + '/' + entry.name); render() })
              continue
            }
            if (mode !== 'file' || !entry.isFile) continue
            const full = `${vfsCurrent}/${entry.name}`
            addRow(`${selected.has(full) ? '✓ ' : ''}📄 ${entry.name}`, () => {
              if (!options.multiple) selected.clear()
              if (selected.has(full)) selected.delete(full)
              else selected.add(full)
              render()
            })
          }
        } catch { /* 目录不可读时保持空列表 */ }
        return
      }

      if (!deviceInfo) return
      if (!deviceInfo.granted) {
        showNote('需要「所有文件访问权限」才能浏览手机存储，请点上方按钮授权')
        return
      }
      if (deviceCurrent !== deviceInfo.root) {
        addRow('⬆︎ 上一级', () => { deviceCurrent = deviceParent(deviceCurrent, deviceInfo!.root); render() })
      }
      const entries = deviceFsList(deviceCurrent)
      if (!entries) return
      for (const entry of entries) {
        if (entry.dir) {
          addRow(`📁 ${entry.name}`, () => { deviceCurrent = `${deviceCurrent.replace(/\/+$/, '')}/${entry.name}`; render() })
          continue
        }
        if (mode !== 'file') continue
        const full = `${deviceCurrent.replace(/\/+$/, '')}/${entry.name}`
        addRow(`${selected.has(full) ? '✓ ' : ''}📄 ${entry.name}`, () => {
          if (!options.multiple) selected.clear()
          if (selected.has(full)) selected.delete(full)
          else selected.add(full)
          render()
        })
      }
    }

    mask.addEventListener('pointerdown', event => { event.stopPropagation() }, true)
    mask.addEventListener('mousedown', event => { event.stopPropagation() }, true)
    mask.addEventListener('touchstart', event => { event.stopPropagation() }, true)
    mask.addEventListener('click', event => { if (event.target === mask) close(null) })
    window.addEventListener('focus', onWindowFocus)
    render()
  })
}

/** 兼容旧调用：返回选中的第一个路径或 null */
export async function pickDirectory(options: PickerOptions): Promise<string | null> {
  const paths = await showPicker({ ...options, mode: options.mode ?? 'dir' })
  return paths && paths.length > 0 ? paths[0] : null
}

/** 判断真实文件是否已存在（保存前提示用） */
export function deviceFileExists(realPath: string): boolean {
  return deviceFsStat(realPath)?.exists === true
}
