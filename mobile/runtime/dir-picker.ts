// 移动端目录/文件选择面板，替代 Electron 原生对话框
import { normalizePath, vfsExists, vfsMkdir, vfsReaddir } from './vfs'

export interface PickerOptions {
  title: string
  startPath?: string
  allowCreate?: boolean
  fileName?: string
}

const mStyle = `
.pagekin-picker-mask{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;pointer-events:auto!important}
.pagekin-picker{pointer-events:auto!important;width:100%;max-width:560px;max-height:78vh;background:var(--surface,#fff);color:var(--ink,#1f2328);border-radius:18px 18px 0 0;display:flex;flex-direction:column;font-family:system-ui,sans-serif;box-shadow:0 -8px 32px rgba(0,0,0,.25)}
.pagekin-picker header{padding:14px 18px 8px;font-size:16px;font-weight:600}
.pagekin-picker .pk-path{padding:0 18px 8px;font-size:12px;opacity:.6;word-break:break-all}
.pagekin-picker ul{list-style:none;margin:0;padding:0 8px 8px;overflow:auto;flex:1}
.pagekin-picker li{padding:12px 12px;border-radius:10px;display:flex;align-items:center;gap:10px;font-size:15px}
.pagekin-picker li:active{background:rgba(120,120,120,.14)}
.pagekin-picker .pk-foot{display:flex;gap:10px;padding:12px 16px 20px;border-top:1px solid rgba(128,128,128,.18)}
.pagekin-picker button{flex:1;min-height:44px;border-radius:12px;border:none;font-size:15px;background:rgba(128,128,128,.16);color:inherit}
.pagekin-picker button.pk-primary{background:var(--accent,#2c4a8c);color:#fff}
.pagekin-picker input.pk-name{width:100%;min-height:42px;border-radius:10px;border:1px solid rgba(128,128,128,.35);padding:0 12px;font-size:15px;background:transparent;color:inherit}
`

function ensureStyle(): void {
  if (document.getElementById('pagekin-picker-style')) return
  const style = document.createElement('style')
  style.id = 'pagekin-picker-style'
  style.textContent = mStyle
  document.head.appendChild(style)
}

/** 弹出目录选择面板，返回选中目录或 null */
export function pickDirectory(options: PickerOptions): Promise<string | null> {
  ensureStyle()
  return new Promise(resolve => {
    let current = normalizePath(options.startPath ?? '/storage/projects')
    if (!vfsExists(current)) { vfsMkdir(current, true) }
    const mask = document.createElement('div')
    mask.className = 'pagekin-picker-mask'
    const panel = document.createElement('div')
    panel.className = 'pagekin-picker'
    panel.innerHTML = `<header>${options.title}</header><div class="pk-path"></div><ul></ul>`
    const footer = document.createElement('div')
    footer.className = 'pk-foot'
    panel.appendChild(footer)
    mask.appendChild(panel)
    document.body.appendChild(mask)

    let nameInput: HTMLInputElement | undefined
    if (options.allowCreate) {
      const wrap = document.createElement('div')
      wrap.style.padding = '0 16px 10px'
      nameInput = document.createElement('input')
      nameInput.className = 'pk-name'
      nameInput.placeholder = '新文件夹名称（可选）'
      nameInput.value = options.fileName ?? ''
      wrap.appendChild(nameInput)
      panel.insertBefore(wrap, footer)
    }

    const close = (result: string | null): void => {
      mask.remove()
      resolve(result)
    }

    const render = (): void => {
      const pathLabel = panel.querySelector('.pk-path') as HTMLDivElement
      pathLabel.textContent = current
      const list = panel.querySelector('ul') as HTMLUListElement
      list.innerHTML = ''
      const addItem = (label: string, onTap: () => void): void => {
        const item = document.createElement('li')
        item.textContent = label
        item.addEventListener('click', onTap)
        list.appendChild(item)
      }
      if (current !== '/') addItem('⬆︎ 上一级', () => { current = normalizePath(current + '/..'); render() })
      try {
        for (const entry of vfsReaddir(current)) {
          if (!entry.isDir) continue
          addItem(`📁 ${entry.name}`, () => { current = normalizePath(current + '/' + entry.name); render() })
        }
      } catch { /* 目录不可读时保持空列表 */ }
    }

    const selectButton = document.createElement('button')
    selectButton.className = 'pk-primary'
    selectButton.textContent = options.allowCreate ? '保存到这里' : '选择此目录'
    selectButton.addEventListener('click', () => {
      if (nameInput) {
        const name = nameInput.value.trim()
        if (name) {
          const target = normalizePath(`${current}/${name}`)
          if (!vfsExists(target)) vfsMkdir(target, true)
          close(target)
          return
        }
      }
      close(current)
    })
    const cancelButton = document.createElement('button')
    cancelButton.textContent = '取消'
    cancelButton.addEventListener('click', () => close(null))
    footer.appendChild(cancelButton)
    footer.appendChild(selectButton)
    mask.addEventListener('pointerdown', event => { event.stopPropagation() }, true)
    mask.addEventListener('mousedown', event => { event.stopPropagation() }, true)
    mask.addEventListener('touchstart', event => { event.stopPropagation() }, true)
    mask.addEventListener('click', event => { if (event.target === mask) close(null) })
    render()
  })
}
