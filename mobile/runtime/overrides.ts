// 移动端对桌面专属通道的覆盖：窗口控制、自动更新、系统对话框
import { electronShim } from './electron-shim'
import { APP_VERSION } from './version'
import { showPicker } from './dir-picker'
import { normalizePath, vfsExists } from './vfs'

export interface OverrideOptions {
  globalGeneration: string
  emitToRenderer: (channel: string, ...args: unknown[]) => void
}

function idleUpdateState(): Record<string, unknown> {
  return { status: 'idle', currentVersion: APP_VERSION, isReminderDeferred: true }
}

/** 安装移动端通道覆盖与对话框实现 */
export function registerMobileOverrides(options: OverrideOptions): void {
  const ipc = electronShim.ipcMain
  ipc.handle('window:minimize', () => ({ success: true }))
  ipc.handle('window:toggle-maximize', () => ({ success: true }))
  ipc.handle('window:close', () => ({ success: true }))
  ipc.handle('window:resolve-close', () => ({ success: true }))
  ipc.handle('window:hold-session-end', () => ({ success: true }))
  ipc.handle('window:close-requested', () => undefined)

  ipc.handle('update:get-state', () => idleUpdateState())
  ipc.handle('update:check', () => ({
    success: false, checked: false, updateAvailable: false, state: idleUpdateState(),
    error: { code: 'UPDATE_DISABLED_ON_ANDROID', message: 'Android 版本由 APK 安装包更新' },
  }))
  ipc.handle('update:download', () => ({ success: false, state: idleUpdateState() }))
  ipc.handle('update:open-release', () => ({ success: false, state: idleUpdateState() }))
  ipc.handle('update:defer-reminder', () => ({ success: true, state: idleUpdateState() }))
  ipc.handle('update:quit-and-install', () => ({ success: false, state: idleUpdateState() }))
  ipc.handle('window:notify-stage', () => ({ success: true }))

  installDialogBridge()
}

function installDialogBridge(): void {
  const dialog = electronShim.dialog as unknown as Record<string, unknown>
  dialog.showOpenDialog = async (options?: {
    title?: string
    defaultPath?: string
    properties?: string[]
    filters?: Array<{ name?: string; extensions?: string[] }>
  }) => {
    const properties = options?.properties ?? []
    const wantsDirectory = properties.includes('openDirectory')
    const multiple = properties.includes('multiSelections')
    const startPath = options?.defaultPath && vfsExists(options.defaultPath)
      ? normalizePath(options.defaultPath)
      : '/storage/projects'
    const paths = await showPicker({
      title: options?.title ?? (wantsDirectory ? '选择目录' : '选择文件'),
      startPath,
      mode: wantsDirectory ? 'dir' : 'file',
      multiple,
      accept: collectExtensions(options?.filters),
    })
    if (!paths || paths.length === 0) return { canceled: true, filePaths: [] }
    return { canceled: false, filePaths: paths }
  }
  dialog.showSaveDialog = async (options?: { title?: string; defaultPath?: string }) => {
    const defaultPath = options?.defaultPath ? normalizePath(options.defaultPath) : '/storage/projects'
    const slash = defaultPath.lastIndexOf('/')
    const dir = slash > 0 ? defaultPath.slice(0, slash) : '/storage/projects'
    const fileName = slash >= 0 ? defaultPath.slice(slash + 1) : ''
    const paths = await showPicker({
      title: options?.title ?? '选择保存位置',
      startPath: dir,
      mode: 'save',
      fileName,
    })
    if (!paths || paths.length === 0) return { canceled: true }
    return { canceled: false, filePath: paths[0] }
  }
}

function collectExtensions(filters?: Array<{ name?: string; extensions?: string[] }>): string[] {
  const out: string[] = []
  for (const filter of filters ?? []) {
    for (const extension of filter.extensions ?? []) {
      if (extension && extension !== '*') out.push(extension.toLowerCase())
    }
  }
  return out
}
