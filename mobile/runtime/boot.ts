// 在 WebView 中启动原 Electron 主进程：安装兼容层、初始化虚拟文件系统与 SQLite、注册 IPC
import './globals'
import { Buffer } from 'buffer'
import { APP_VERSION } from './version'
import { electronShim, invokeHandler, listRegisteredChannels, setRendererEventDispatcher, setRendererUrl } from './electron-shim'
import * as fsShim from './fs'
import * as nodeShims from './node-shims'
import { initSqliteEngine, flushAllDatabases, BetterSqliteDatabase } from './sqlite'
import { installNativeHttp } from './native-http'
import * as pathShim from './path'
import { flushVfs, initVfs, vfsExists, vfsMkdir, vfsReadFile, vfsReaddir, vfsRm, vfsWriteFile } from './vfs'

export interface MobileBridge {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
  on: (channel: string, callback: (...args: unknown[]) => void) => () => void
  once: (channel: string, callback: (...args: unknown[]) => void) => void
  send: (channel: string, ...args: unknown[]) => void
  setZoomLevel: (level: number) => void
  setZoomFactor: (factor: number) => void
  getZoomLevel: () => number
  inspectDroppedWritingSkill: (file: unknown) => Promise<unknown>
}

interface RendererListener { callback: (...args: unknown[]) => void; isOnce: boolean }
const mRendererListeners = new Map<string, RendererListener[]>()
const mNativeListeners: Array<(channel: string, args: unknown[]) => void> = []

/** 由原生层或测试注入自定义事件派发 */
export function addNativeListener(listener: (channel: string, args: unknown[]) => void): void {
  mNativeListeners.push(listener)
}

export function emitToRenderer(channel: string, ...args: unknown[]): void {
  const list = [...(mRendererListeners.get(channel) ?? [])]
  for (const listener of list) {
    if (listener.isOnce) {
      mRendererListeners.set(channel, (mRendererListeners.get(channel) ?? []).filter(item => item !== listener))
    }
    try {
      listener.callback(...args)
    } catch (error) {
      console.error(`[pagekin] 渲染层事件处理失败 ${channel}`, error)
    }
  }
  for (const listener of mNativeListeners) listener(channel, args)
}

function installRendererApi(): void {
  const api: MobileBridge = {
    invoke: async (channel: string, ...args: unknown[]): Promise<unknown> => {
      await mBootPromise
      return await invokeHandler(channel, args)
    },
    on: (channel: string, callback: (...args: unknown[]) => void): (() => void) => {
      const list = mRendererListeners.get(channel) ?? []
      const entry: RendererListener = { callback, isOnce: false }
      list.push(entry)
      mRendererListeners.set(channel, list)
      return () => {
        const current = mRendererListeners.get(channel) ?? []
        mRendererListeners.set(channel, current.filter(item => item !== entry))
      }
    },
    once: (channel: string, callback: (...args: unknown[]) => void): void => {
      const list = mRendererListeners.get(channel) ?? []
      list.push({ callback, isOnce: true })
      mRendererListeners.set(channel, list)
    },
    send: (channel: string, ...args: unknown[]): void => {
      void mBootPromise.then(() => {
        const handler = invokeHandler
        void handler(channel, args).catch(() => { /* 渲染层单向消息无返回值 */ })
      })
    },
    setZoomLevel: (level: number): void => {
      document.documentElement.style.setProperty('--pagekin-zoom', String(1 + level * 0.1))
    },
    setZoomFactor: (factor: number): void => {
      document.documentElement.style.setProperty('--pagekin-zoom', String(factor))
    },
    getZoomLevel: (): number => 0,
    inspectDroppedWritingSkill: async (): Promise<unknown> => null,
  }
  ;(window as unknown as { aiNovelAPI: MobileBridge }).aiNovelAPI = api
}

function installRequireModules(): void {
  nodeShims.registerRequireModule('better-sqlite3', BetterSqliteDatabase)
  nodeShims.registerRequireModule('node:fs', fsShim)
  nodeShims.registerRequireModule('fs', fsShim)
  nodeShims.registerRequireModule('node:path', pathShim)
  nodeShims.registerRequireModule('path', pathShim)
  nodeShims.registerRequireModule('node:crypto', nodeShims.cryptoShim)
  nodeShims.registerRequireModule('crypto', nodeShims.cryptoShim)
}

async function registerStartupChannels(globalGeneration: string): Promise<void> {
  const launchId = nodeShims.cryptoShim.randomUUID()
  ;(window as unknown as { __pagekinLaunchId: string }).__pagekinLaunchId = launchId
  const { registerStartupChannel } = await import('./startup-channel')
  registerStartupChannel({ globalGeneration, launchId, invokeHandler })
}

async function installMobileOverrides(globalGeneration: string): Promise<void> {
  const { registerMobileOverrides } = await import('./overrides')
  registerMobileOverrides({ globalGeneration, emitToRenderer })
}

let mBootPromise: Promise<void> = Promise.resolve()
let mResolveBoot: (() => void) | undefined
let mBootError: unknown

/** 启动移动端主进程，返回启动完成的 Promise */
export function bootMobileMain(): Promise<void> {
  mBootPromise = new Promise<void>(resolve => { mResolveBoot = resolve })
  const finish = (): void => { if (mResolveBoot) mResolveBoot() }
  void (async () => {
    try {
      installNativeHttp()
      await initVfs()
      if (vfsExists('/storage/imports')) vfsRm('/storage/imports', true)
      await initSqliteEngine()
      vfsMkdir('/home/pagekin/.config/ai-novel-writer', true)
      vfsMkdir('/tmp', true)
      vfsMkdir('/storage/projects', true)
      installRequireModules()
      setRendererEventDispatcher((channel, args) => emitToRenderer(channel, ...args))
      setRendererUrl(window.location.href)

      const appLocator = await import('../../electron/services/app-data-locator')
      const migration = await import('../../electron/services/global-data-migration')
      const configUtils = await import('../../electron/utils/config-utils')
      const roots = appLocator.resolveGlobalDataRoots(
        electronShim.app.getPath('userData'),
        () => electronShim.app.getPath('appData'),
      )
      const migrated = migration.runGlobalDataMigration({ ...roots, exclusiveAccess: true })
      if (migrated.state !== 'ready') throw new Error(`GLOBAL_DATA_BLOCKED: ${migrated.state}`)
      migration.activateGlobalData(migrated)
      configUtils.ensureVelaHome()
      const globalGeneration = migrated.globalGeneration

      const { registerIPCHandlers } = await import('../../electron/ipc-handlers')
      registerIPCHandlers()
      try {
        const { registerMCPHandlers } = await import('../../electron/mcp/mcp-ipc-bridge')
        registerMCPHandlers()
      } catch (error) {
        console.warn('[pagekin] MCP 通道注册失败，已跳过', error)
      }
      await registerStartupChannels(globalGeneration)
      await installMobileOverrides(globalGeneration)
      console.log(`[pagekin] 主进程 IPC 注册完成，通道数=${listRegisteredChannels().length}`)
      ;(window as unknown as { __pagekinDebug: unknown }).__pagekinDebug = {
        invoke: (channel: string, ...args: unknown[]): Promise<unknown> => invokeHandler(channel, args),
        readFile: (filePath: string): string => new TextDecoder().decode(vfsReadFile(filePath)),
        readBase64: (filePath: string): string => {
          const bytes = vfsReadFile(filePath)
          let binary = ''
          for (const byte of bytes) binary += String.fromCharCode(byte)
          return btoa(binary)
        },
        writeFile: (filePath: string, text: string): void => { vfsWriteFile(filePath, new TextEncoder().encode(text)) },
        list: (dir: string): unknown => vfsReaddir(dir),
        exists: (filePath: string): boolean => vfsExists(filePath),
        flush: (): void => persistNow(),
        channels: (): string[] => listRegisteredChannels(),
      }
    } catch (error) {
      mBootError = error
      console.error('[pagekin] 主进程启动失败', error)
      ;(window as unknown as { __pagekinBootError: unknown }).__pagekinBootError = error
    } finally {
      finish()
    }
  })()
  return mBootPromise
}

export function getBootError(): unknown { return mBootError }

/** 页面隐藏或切后台时立即落盘 */
export function persistNow(): void {
  flushAllDatabases()
  void flushVfs()
}

installRendererApi()

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persistNow()
  })
  window.addEventListener('pagehide', () => { persistNow() })
}

export { vfsExists, vfsReaddir, vfsReadFile, vfsWriteFile, Buffer, APP_VERSION }
