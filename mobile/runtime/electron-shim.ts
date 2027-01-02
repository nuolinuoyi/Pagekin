// Electron 主进程 API 在 Android WebView 中的最小实现
import { Buffer } from 'buffer'
import { sha256 } from '@noble/hashes/sha2'
import { SimpleEventEmitter } from './node-shims'

interface IpcRegistration { listener: (event: IpcInvokeEvent, ...args: unknown[]) => unknown }

export interface IpcInvokeEvent {
  sender: WebContentsShim
  senderFrame: { url: string }
  frameId: number
  processId: number
}

class WebContentsShim extends SimpleEventEmitter {
  id = 1
  private mDestroyed = false

  send(channel: string, ...args: unknown[]): void {
    if (this.mDestroyed) return
    mRendererDispatcher?.(channel, args)
  }

  isDestroyed(): boolean { return this.mDestroyed }
  isCrashed(): boolean { return false }
  setWindowOpenHandler(): void {}
  openDevTools(): void {}
  reload(): void {}
  stop(): void {}
  setZoomFactor(): void {}
  getZoomFactor(): number { return 1 }
  setZoomLevel(): void {}
  getZoomLevel(): number { return 0 }
  insertCSS(): Promise<string> { return Promise.resolve('') }
  executeJavaScript(): Promise<unknown> { return Promise.resolve(undefined) }
  capturePage(): Promise<unknown> { return Promise.resolve(undefined) }
  destroy(): void { this.mDestroyed = true }
}

let mRendererDispatcher: ((channel: string, args: unknown[]) => void) | undefined
let mMainWebContents: WebContentsShim | undefined
let mRendererUrl = 'https://localhost/'

/** 由运行时注入渲染层事件派发函数 */
export function setRendererEventDispatcher(dispatcher: (channel: string, args: unknown[]) => void): void {
  mRendererDispatcher = dispatcher
}

export function setRendererUrl(url: string): void {
  mRendererUrl = url
}

export function getMainWebContents(): WebContentsShim {
  if (!mMainWebContents) mMainWebContents = new WebContentsShim()
  return mMainWebContents
}

const mHandlers = new Map<string, IpcRegistration>()

const ipcMain = {
  handle(channel: string, listener: (event: IpcInvokeEvent, ...args: unknown[]) => unknown): void {
    mHandlers.set(channel, { listener })
  },
  handleOnce(channel: string, listener: (event: IpcInvokeEvent, ...args: unknown[]) => unknown): void {
    mHandlers.set(channel, { listener })
  },
  removeHandler(channel: string): void { mHandlers.delete(channel) },
  on(channel: string, listener: (...args: unknown[]) => void): void { mIpcBus.on(channel, listener) },
  once(channel: string, listener: (...args: unknown[]) => void): void { mIpcBus.once(channel, listener) },
  off(channel: string, listener: (...args: unknown[]) => void): void { mIpcBus.off(channel, listener) },
  removeListener(channel: string, listener: (...args: unknown[]) => void): void { mIpcBus.off(channel, listener) },
  removeAllListeners(channel?: string): void { mIpcBus.removeAllListeners(channel) },
  emit(channel: string, ...args: unknown[]): boolean { return mIpcBus.emit(channel, ...args) },
  listenerCount(channel: string): number { return mIpcBus.listenerCount(channel) },
}

const mIpcBus = new SimpleEventEmitter()

export function getRegisteredHandler(channel: string): ((event: IpcInvokeEvent, ...args: unknown[]) => unknown) | undefined {
  return mHandlers.get(channel)?.listener
}

export function listRegisteredChannels(): string[] {
  return [...mHandlers.keys()]
}

/** 调用主进程注册的 IPC 处理器 */
export async function invokeHandler(channel: string, args: unknown[]): Promise<unknown> {
  const registration = mHandlers.get(channel)
  if (!registration) throw new Error(`通道未注册: ${channel}`)
  const event: IpcInvokeEvent = {
    sender: getMainWebContents(),
    senderFrame: { url: mRendererUrl },
    frameId: 1,
    processId: 1,
  }
  return await registration.listener(event, ...args)
}

const APP_PATHS: Record<string, string> = {
  home: '/home/pagekin',
  appData: '/home/pagekin/.config',
  userData: '/home/pagekin/.config/ai-novel-writer',
  temp: '/tmp',
  documents: '/home/pagekin/Documents',
  downloads: '/home/pagekin/Downloads',
  logs: '/home/pagekin/.config/ai-novel-writer/logs',
  cache: '/cache',
  sessionData: '/home/pagekin/.config/ai-novel-writer',
  exe: '/app/pagekin',
  desktop: '/home/pagekin/Desktop',
}

const mAppBus = new SimpleEventEmitter()
let mAppVersion = '1.6.2'
let mQuitRequested = false

const app = {
  isPackaged: true,
  name: 'PageKin',
  getVersion: (): string => mAppVersion,
  getName: (): string => 'PageKin',
  getPath: (name: string): string => APP_PATHS[name] ?? `/home/pagekin/${name}`,
  setPath: (name: string, value: string): void => { APP_PATHS[name] = value },
  getAppPath: (): string => '/app',
  getLocale: (): string => (typeof navigator !== 'undefined' && navigator.language) || 'zh-CN',
  getSystemLocale: (): string => (typeof navigator !== 'undefined' && navigator.language) || 'zh-CN',
  getPreferredSystemLanguages: (): string[] => [(typeof navigator !== 'undefined' && navigator.language) || 'zh-CN'],
  whenReady: (): Promise<void> => Promise.resolve(),
  on: (event: string, listener: (...args: unknown[]) => void): unknown => mAppBus.on(event, listener),
  once: (event: string, listener: (...args: unknown[]) => void): unknown => mAppBus.once(event, listener),
  off: (event: string, listener: (...args: unknown[]) => void): unknown => mAppBus.off(event, listener),
  removeListener: (event: string, listener: (...args: unknown[]) => void): unknown => mAppBus.off(event, listener),
  emit: (event: string, ...args: unknown[]): boolean => mAppBus.emit(event, ...args),
  quit: (): void => { mQuitRequested = true; mAppBus.emit('before-quit'); mAppBus.emit('will-quit'); mAppBus.emit('quit') },
  exit: (code = 0): void => { mAppBus.emit('before-quit', code); mAppBus.emit('window-all-closed') },
  relaunch: (): void => { window.location.reload() },
  requestSingleInstanceLock: (): boolean => true,
  releaseSingleInstanceLock: (): void => {},
  hasSingleInstanceLock: (): boolean => true,
  setAppUserModelId: (): void => {},
  setVersion: (version: string): void => { mAppVersion = version },
  isQuitting: (): boolean => mQuitRequested,
  commandLine: {
    appendSwitch: (): void => {},
    getSwitchValue: (): string => '',
    hasSwitch: (): boolean => false,
  },
  dock: { setIcon: (): void => {}, show: (): void => {}, hide: (): void => {} },
  disableHardwareAcceleration: (): void => {},
  setAsDefaultProtocolClient: (): boolean => false,
  getLoginItemSettings: (): Record<string, unknown> => ({ openAtLogin: false }),
}

class BrowserWindowShim extends SimpleEventEmitter {
  static count = 1

  id = 1
  destroyed = false
  minimized = false
  maximized = false
  fullScreen = false
  focused = true
  visible = true
  webContents: WebContentsShim
  private mBounds = { x: 0, y: 0, width: 412, height: 915 }

  constructor() {
    super()
    this.webContents = getMainWebContents()
  }

  static getAllWindows(): BrowserWindowShim[] { return [mPrimaryWindow] }
  static getFocusedWindow(): BrowserWindowShim { return mPrimaryWindow }
  static fromWebContents(): BrowserWindowShim { return mPrimaryWindow }
  static fromId(): BrowserWindowShim | null { return null }

  isDestroyed(): boolean { return this.destroyed }
  isMinimized(): boolean { return this.minimized }
  isMaximized(): boolean { return this.maximized }
  isFullScreen(): boolean { return this.fullScreen }
  isFocused(): boolean { return this.focused }
  isVisible(): boolean { return this.visible }
  isAlwaysOnTop(): boolean { return false }
  minimize(): void { this.minimized = true }
  maximize(): void { this.maximized = true }
  unmaximize(): void { this.maximized = false }
  restore(): void { this.minimized = false }
  show(): void { this.visible = true }
  hide(): void { this.visible = false }
  focus(): void { this.focused = true }
  close(): void { this.emit('close') }
  destroy(): void { this.destroyed = true }
  setTitle(): void {}
  setMenuBarVisibility(): void {}
  setFullScreen(flag: boolean): void { this.fullScreen = flag }
  setAlwaysOnTop(): void {}
  setBounds(bounds: { width?: number; height?: number }): void {
    this.mBounds = { ...this.mBounds, ...bounds } as typeof this.mBounds
  }
  getBounds(): { x: number; y: number; width: number; height: number } { return this.mBounds }
  getContentBounds(): { x: number; y: number; width: number; height: number } { return this.mBounds }
  getSize(): [number, number] { return [this.mBounds.width, this.mBounds.height] }
  setSize(width: number, height: number): void { this.mBounds.width = width; this.mBounds.height = height }
  loadURL(): Promise<void> { return Promise.resolve() }
  loadFile(): Promise<void> { return Promise.resolve() }
  setProgressBar(): void {}
  flashFrame(): void {}
  once(event: string, listener: (...args: unknown[]) => void): this { super.once(event, listener); return this }
  on(event: string, listener: (...args: unknown[]) => void): this { super.on(event, listener); return this }
}

const mPrimaryWindow = new BrowserWindowShim()

const dialog = {
  showOpenDialog: async (): Promise<{ canceled: boolean; filePaths: string[] }> => ({ canceled: true, filePaths: [] }),
  showSaveDialog: async (): Promise<{ canceled: boolean; filePath?: string }> => ({ canceled: true }),
  showMessageBox: async (): Promise<{ response: number; checkboxChecked: boolean }> => ({ response: 0, checkboxChecked: false }),
  showErrorBox: (): void => {},
}

const shell = {
  openExternal: async (url: string): Promise<void> => {
    if (typeof window !== 'undefined') window.open(url, '_system')
  },
  openPath: async (): Promise<string> => '',
  showItemInFolder: (): void => {},
  beep: (): void => {},
}

function obfuscationKey(): Uint8Array {
  let stored = ''
  try { stored = window.localStorage.getItem('pagekin.deviceKey') ?? '' } catch { stored = '' }
  if (!stored) {
    const bytes = new Uint8Array(24)
    crypto.getRandomValues(bytes)
    stored = Buffer.from(bytes).toString('hex')
    try { window.localStorage.setItem('pagekin.deviceKey', stored) } catch { /* 存储不可用时退化为会话内密钥 */ }
  }
  return sha256(new Uint8Array(Buffer.from(stored, 'hex')))
}

function xorStream(data: Uint8Array, key: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length)
  let block = 0
  while (block * 32 < data.length) {
    const blockKey = sha256(new Uint8Array([...key, block & 0xff, (block >> 8) & 0xff]))
    for (let i = 0; i < 32 && block * 32 + i < data.length; i += 1) {
      out[block * 32 + i] = data[block * 32 + i] ^ blockKey[i]
    }
    block += 1
  }
  return out
}

const safeStorage = {
  isEncryptionAvailable: (): boolean => true,
  encryptString: (plain: string): Buffer => {
    const bytes = new Uint8Array(Buffer.from(plain, 'utf8'))
    return Buffer.concat([Buffer.from('pk1:'), Buffer.from(xorStream(bytes, obfuscationKey()))])
  },
  decryptString: (encrypted: Buffer | Uint8Array): string => {
    const data = new Uint8Array(encrypted)
    const prefix = data.subarray(0, 4)
    const isWrapped = prefix[0] === 0x70 && prefix[1] === 0x6b && prefix[2] === 0x31 && prefix[3] === 0x3a
    const payload = isWrapped ? data.subarray(4) : data
    return Buffer.from(xorStream(payload, obfuscationKey())).toString('utf8')
  },
  getSelectedStorageBackend: (): string => 'android-obfuscated',
}

const nativeImage = {
  createFromPath: (): { isEmpty: () => boolean; toDataURL: () => string; resize: () => unknown; toPNG: () => Buffer } => emptyImage(),
  createFromBuffer: (): ReturnType<typeof emptyImage> => emptyImage(),
  createFromDataURL: (): ReturnType<typeof emptyImage> => emptyImage(),
  createEmpty: (): ReturnType<typeof emptyImage> => emptyImage(),
}

function emptyImage(): { isEmpty: () => boolean; toDataURL: () => string; resize: () => unknown; toPNG: () => Buffer } {
  const image = {
    isEmpty: (): boolean => true,
    toDataURL: (): string => '',
    toPNG: (): Buffer => Buffer.alloc(0),
    resize: (): unknown => image,
    getSize: (): { width: number; height: number } => ({ width: 0, height: 0 }),
  }
  return image
}

class NotificationShim extends SimpleEventEmitter {
  static isSupported = (): boolean => false
  show(): void {}
  close(): void {}
}

const Menu = {
  buildFromTemplate: (template: unknown[]): { template: unknown[] } => ({ template }),
  setApplicationMenu: (): void => {},
  getApplicationMenu: (): null => null,
}

const webFrame = {
  setZoomLevel: (): void => {},
  setZoomFactor: (): void => {},
  getZoomLevel: (): number => 0,
  getZoomFactor: (): number => 1,
  insertCSS: (): string => '',
  setVisualZoomLevelLimits: async (): Promise<void> => {},
}

const webUtils = { getPathForFile: (): string => '' }
const contextBridge = { exposeInMainWorld: (): void => {} }
const ipcRenderer = {
  invoke: async (): Promise<unknown> => undefined,
  on: (): void => {},
  once: (): void => {},
  send: (): void => {},
  removeListener: (): void => {},
}

const clipboard = {
  readText: (): string => '',
  writeText: (): void => {},
  readImage: (): null => null,
  writeImage: (): void => {},
}

export const electronShim = {
  app,
  ipcMain,
  BrowserWindow: BrowserWindowShim,
  dialog,
  shell,
  safeStorage,
  nativeImage,
  Notification: NotificationShim,
  Menu,
  webFrame,
  webUtils,
  contextBridge,
  ipcRenderer,
  clipboard,
  screen: {
    getPrimaryDisplay: (): { workAreaSize: { width: number; height: number }; scaleFactor: number } => ({
      workAreaSize: { width: window.innerWidth, height: window.innerHeight }, scaleFactor: window.devicePixelRatio || 1,
    }),
    getAllDisplays: (): Array<{ workAreaSize: { width: number; height: number }; scaleFactor: number }> => [{
      workAreaSize: { width: window.innerWidth, height: window.innerHeight }, scaleFactor: window.devicePixelRatio || 1,
    }],
  },
  powerMonitor: new SimpleEventEmitter(),
  globalShortcut: { register: (): boolean => false, unregisterAll: (): void => {} },
}

export default electronShim
export { WebContentsShim }

export { app, ipcMain, dialog, shell, safeStorage, nativeImage, Menu, webFrame, webUtils, contextBridge, ipcRenderer, clipboard }
export { NotificationShim as Notification }
export { BrowserWindowShim as BrowserWindow }
