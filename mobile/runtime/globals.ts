// 在加载任何主进程代码之前安装浏览器缺失的 Node 全局对象
import { Buffer } from 'buffer'

interface ProcessLike {
  env: Record<string, string | undefined>
  platform: string
  arch: string
  version: string
  versions: Record<string, string>
  argv: string[]
  execPath: string
  resourcesPath: string
  pid: number
  cwd: () => string
  nextTick: (callback: () => void) => void
  hrtime: { (time?: [number, number]): [number, number]; bigint: () => bigint }
  on: () => void
  once: () => void
  off: () => void
  emit: () => boolean
  emitWarning: (warning: unknown) => void
  exit: (code?: number) => void
  getuid: () => number
  uptime: () => number
  memoryUsage: () => { rss: number; heapTotal: number; heapUsed: number; external: number }
}

const mStartTime = Date.now()

function hrtime(time?: [number, number]): [number, number] {
  const nowMs = Date.now() - mStartTime
  const seconds = Math.floor(nowMs / 1000)
  const nanos = Math.floor((nowMs % 1000) * 1e6)
  if (!time) return [seconds, nanos]
  let totalNanos = time[1] + nanos
  let totalSeconds = time[0] + seconds
  if (totalNanos >= 1e9) { totalSeconds += 1; totalNanos -= 1e9 }
  return [totalSeconds, totalNanos]
}

;(hrtime as unknown as { bigint: () => bigint }).bigint = () => BigInt(Date.now() - mStartTime) * 1000000n

const mProcess: ProcessLike = {
  env: {},
  platform: 'linux',
  arch: 'arm64',
  version: 'v22.15.0',
  versions: { node: '22.15.0', chrome: '120.0.0.0', android: '15' },
  argv: ['pagekin', '--mobile'],
  execPath: '/app/pagekin',
  resourcesPath: '/app',
  pid: 1,
  cwd: () => '/app',
  nextTick: (callback: () => void) => { queueMicrotask(callback) },
  hrtime,
  on: (): void => {},
  once: (): void => {},
  off: (): void => {},
  emit: (): boolean => false,
  emitWarning: (warning: unknown): void => { console.warn('[process warning]', warning) },
  exit: (code?: number): void => { console.warn('[process exit]', code) },
  getuid: (): number => 10000,
  uptime: (): number => (Date.now() - mStartTime) / 1000,
  memoryUsage: (): { rss: number; heapTotal: number; heapUsed: number; external: number } => ({
    rss: 0, heapTotal: 0, heapUsed: 0, external: 0,
  }),
}

const mGlobals = globalThis as unknown as Record<string, unknown>
if (!mGlobals.Buffer) mGlobals.Buffer = Buffer
if (!mGlobals.process) mGlobals.process = mProcess
else Object.assign(mGlobals.process as object, { platform: 'linux', cwd: mProcess.cwd, nextTick: mProcess.nextTick })
if (!mGlobals.global) mGlobals.global = globalThis
if (!mGlobals.setImmediate) {
  mGlobals.setImmediate = (callback: (...args: unknown[]) => void, ...args: unknown[]): ReturnType<typeof setTimeout> => setTimeout(callback, 0, ...args)
}
if (!mGlobals.clearImmediate) mGlobals.clearImmediate = clearTimeout
if (!mGlobals.__dirname) mGlobals.__dirname = '/app'
if (!mGlobals.__filename) mGlobals.__filename = '/app/main.js'
if (!mGlobals.require) mGlobals.require = (id: string): unknown => { throw new Error(`MODULE_NOT_FOUND: ${id}`) }

console.log('[pagekin] Node 兼容全局对象已安装，platform=android')
