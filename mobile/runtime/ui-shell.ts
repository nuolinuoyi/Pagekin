// 移动端壳层交互：抽屉目录按钮、返回键处理、软键盘高度同步

const mHtml = document.documentElement

function ensureBackdrop(): HTMLElement {
  let backdrop = document.getElementById('pk-spine-backdrop')
  if (!backdrop) {
    backdrop = document.createElement('div')
    backdrop.id = 'pk-spine-backdrop'
    backdrop.className = 'pk-spine-backdrop'
    backdrop.addEventListener('click', () => closeSpine())
    document.body.appendChild(backdrop)
  }
  return backdrop
}

function openSpine(): void {
  ensureBackdrop()
  mHtml.classList.add('pk-spine-open')
}

function closeSpine(): void {
  mHtml.classList.remove('pk-spine-open')
}

function toggleSpine(): void {
  if (mHtml.classList.contains('pk-spine-open')) closeSpine()
  else openSpine()
}

function ensureMenuButton(): void {
  if (document.getElementById('pk-menu-btn')) return
  const button = document.createElement('button')
  button.id = 'pk-menu-btn'
  button.type = 'button'
  button.setAttribute('aria-label', '目录')
  button.textContent = '☰'
  button.addEventListener('click', () => toggleSpine())
  document.body.appendChild(button)
  const sync = (): void => {
    const hasSpine = !!document.querySelector('.stage-spine')
    button.style.display = hasSpine ? 'flex' : 'none'
    mHtml.classList.toggle('pk-has-spine', hasSpine)
  }
  sync()
  const observer = new MutationObserver(() => sync())
  observer.observe(document.body, { childList: true, subtree: true })
}

/** 在编辑器可见时显示触屏保存按钮，派发 Ctrl+S 复用渲染层已有保存逻辑 */
function ensureSaveButton(): void {
  if (document.getElementById('pk-save-btn')) return
  const button = document.createElement('button')
  button.id = 'pk-save-btn'
  button.type = 'button'
  button.setAttribute('aria-label', '保存正文')
  button.textContent = '保存'
  button.addEventListener('click', event => {
    event.preventDefault()
    dispatchEditorSave()
  })
  document.body.appendChild(button)
  let scheduled = false
  const hasOverlay = (): boolean => !!document.querySelector(
    '.stage-sheet-slot .pi-sheet, .stage-ch-sheet-slot > *, [role="dialog"], [role="alertdialog"], .pi-popover, .pi-menu, .stage-palette',
  )
  const sync = (): void => {
    const visible = !!document.querySelector('.stage-shell .cm-content') && !hasOverlay()
    button.classList.toggle('is-visible', visible)
    mHtml.classList.toggle('pk-has-editor', visible)
  }
  sync()
  new MutationObserver(() => {
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      sync()
    })
  }).observe(document.body, { childList: true, subtree: true })
}

function findVisibleEditor(): Element | undefined {
  const editors = document.querySelectorAll('.stage-shell .cm-content')
  for (const editor of editors) {
    const rect = editor.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) return editor
  }
  return editors[0]
}

function dispatchEditorSave(): void {
  const content = findVisibleEditor()
  if (!content) return
  const init = { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true, keyCode: 83, which: 83 }
  content.dispatchEvent(new KeyboardEvent('keydown', init as unknown as KeyboardEventInit))
}

function closePickerIfOpen(): boolean {
  const mask = document.querySelector('.pagekin-picker-mask') as HTMLElement | null
  if (!mask) return false
  const cancel = [...mask.querySelectorAll('button')].find(item => item.textContent === '取消') as HTMLButtonElement | undefined
  if (cancel) cancel.click()
  return true
}

function hasOpenOverlay(): boolean {
  if (document.querySelector('[data-radix-popper-content-wrapper]')) return true
  return document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null
}

/** 向浮层派发 Esc：焦点在浮层内发给焦点节点，否则发给最顶层的浮层节点 */
function dismissTopOverlay(): void {
  const overlays = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]')]
  const active = document.activeElement
  const inside = active instanceof Element ? active.closest('[role="dialog"], [role="alertdialog"], [role="menu"]') : null
  const target = inside ?? overlays[overlays.length - 1] ?? document
  const init = { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, keyCode: 27, which: 27 }
  target.dispatchEvent(new KeyboardEvent('keydown', init as unknown as KeyboardEventInit))
}

function installBackHandler(): void {
  const globalWindow = window as unknown as { __pagekinHandleBack?: () => boolean }
  globalWindow.__pagekinHandleBack = (): boolean => {
    if (closePickerIfOpen()) return true
    if (mHtml.classList.contains('pk-spine-open')) { closeSpine(); return true }
    if (hasOpenOverlay()) {
      dismissTopOverlay()
      return true
    }
    return false
  }
}

/** 点击抽屉导航项后自动收起抽屉，避免遮挡新页面 */
function installSpineAutoClose(): void {
  document.addEventListener('click', event => {
    if (!mHtml.classList.contains('pk-spine-open')) return
    const target = event.target as Element | null
    const row = target?.closest?.('.stage-spine .stage-row')
    if (row) closeSpine()
  }, true)
}

let mComposing = false

/** 顶栏或页面有未保存标记时返回 true */
function hasUnsavedState(): boolean {
  if (document.querySelector('.stage-saved[data-dirty="true"], .stage-kb-dirty')) return true
  const statuses = document.querySelectorAll<HTMLElement>('[role="status"]')
  for (const status of statuses) {
    if ((status.textContent ?? '').trim() === '未保存') return true
  }
  return false
}

function findSaveButton(): HTMLButtonElement | undefined {
  const buttons = document.querySelectorAll<HTMLButtonElement>('button')
  for (const button of buttons) {
    if (button.disabled) continue
    const label = (button.innerText || '').replace(/\s+/g, '')
    if (!/^(保存|Save)(CtrlS|⌘S)?$/i.test(label)) continue
    const rect = button.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    return button
  }
  return undefined
}

/** 页面有未保存内容时触发保存：编辑器走 Ctrl+S，其余页面点“保存”按钮 */
function attemptAutoSave(): void {
  if (mComposing) return
  if (!hasUnsavedState()) return
  if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"]')) return
  if (findVisibleEditor()) {
    dispatchEditorSave()
    return
  }
  const button = findSaveButton()
  if (button) button.click()
}

/** 定时与切后台时自动保存，避免手机上没有 Ctrl+S 导致内容丢失 */
function installAutoSave(): void {
  document.addEventListener('compositionstart', () => { mComposing = true }, true)
  document.addEventListener('compositionend', () => { mComposing = false }, true)
  window.setInterval(attemptAutoSave, 3000)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') attemptAutoSave()
  })
  window.addEventListener('pagehide', attemptAutoSave)
}

/** 手机上 .pi-popover 以底部抽屉呈现，出现时给页面加暗色遮罩状态 */
function installPopoverSheetState(): void {
  let scheduled = false
  const sync = (): void => {
    mHtml.classList.toggle('pk-popover-open', !!document.querySelector('.pi-popover'))
    const sheetOpen = !!document.querySelector('.stage-sheet-slot .pi-sheet, .stage-ch-sheet-slot > *')
    mHtml.classList.toggle('pk-sheet-open', sheetOpen)
  }
  sync()
  new MutationObserver(() => {
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      sync()
    })
  }).observe(document.body, { childList: true, subtree: true })
}

function installKeyboardSync(): void {
  const viewport = window.visualViewport
  if (!viewport) return
  const sync = (): void => {
    const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
    mHtml.style.setProperty('--pk-keyboard-inset', `${Math.round(inset)}px`)
    mHtml.style.setProperty('--pk-vv-height', `${Math.round(viewport.height)}px`)
    mHtml.style.setProperty('--pk-vv-top', `${Math.round(viewport.offsetTop)}px`)
    mHtml.style.setProperty('--pk-vv-center', `${Math.round(viewport.offsetTop + viewport.height / 2)}px`)
    mHtml.classList.toggle('pk-keyboard-open', inset > 120)
  }
  viewport.addEventListener('resize', sync)
  viewport.addEventListener('scroll', sync)
  window.addEventListener('orientationchange', sync)
  sync()
}

/** 安装移动端壳层交互，在渲染层挂载后调用 */
export function installUiShell(): void {
  if (mHtml.dataset.pagekinShell === 'ready') return
  mHtml.dataset.pagekinShell = 'ready'
  ensureMenuButton()
  ensureSaveButton()
  installBackHandler()
  installSpineAutoClose()
  installAutoSave()
  installKeyboardSync()
  installPopoverSheetState()
}
