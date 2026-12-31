// 移动端对桌面专属通道的覆盖：窗口控制、自动更新、系统对话框
import { electronShim, getRegisteredHandler } from './electron-shim'
import { APP_VERSION } from './version'
import { showPicker } from './dir-picker'
import { deviceFsInfo, deviceFsRead } from './device-fs'
import { normalizePath, vfsExists, vfsReadFile } from './vfs'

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
  installKnowledgeFilePicker()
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

interface DeviceFileGrant { filePath: string; expiresAt: number }

const DEVICE_GRANT_TTL_MS = 10 * 60 * 1000
const mDeviceGrants = new Map<string, DeviceFileGrant>()

function createGrantId(): string {
  const uuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `device:${uuid}`
}

function readTextFile(filePath: string): string | null {
  try {
    const info = deviceFsInfo()
    const bytes = info && filePath.startsWith(info.root) ? deviceFsRead(filePath) : vfsReadFile(filePath)
    if (!bytes) return null
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

/** 知识库文档选择：直接读手机上的文件，不再复制副本到应用内存储 */
function installKnowledgeFilePicker(): void {
  const ipc = electronShim.ipcMain
  const originalRead = getRegisteredHandler('fs:grant-read-file')
  ipc.handle('dialog:select-knowledge-files', async () => {
    const paths = await showPicker({
      title: '选择要导入的文档',
      mode: 'file',
      multiple: true,
      rawDevicePaths: true,
      accept: ['txt', 'md', 'markdown'],
    })
    if (!paths || paths.length === 0) return null
    const expiresAt = Date.now() + DEVICE_GRANT_TTL_MS
    return paths.map((filePath) => {
      const grantId = createGrantId()
      mDeviceGrants.set(grantId, { filePath, expiresAt })
      return { grantId, displayName: filePath.slice(filePath.lastIndexOf('/') + 1) || filePath }
    })
  })
  ipc.handle('fs:grant-read-file', async (event, grantId, relativePath) => {
    const record = typeof grantId === 'string' ? mDeviceGrants.get(grantId) : undefined
    if (!record) {
      return originalRead
        ? originalRead(event, grantId, relativePath)
        : { success: false, content: '', failure: { code: 'EXTERNAL_FILE_GRANT_NOT_FOUND' } }
    }
    if (Date.now() > record.expiresAt) {
      mDeviceGrants.delete(grantId as string)
      return { success: false, content: '', failure: { code: 'EXTERNAL_FILE_GRANT_EXPIRED' } }
    }
    const content = readTextFile(record.filePath)
    if (content === null) return { success: false, content: '', failure: { code: 'EXTERNAL_FILE_GRANT_FAILED' } }
    return { success: true, content }
  })
}
