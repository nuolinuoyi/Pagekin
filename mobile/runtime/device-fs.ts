// Android 共享存储桥（PagekinFs）的 JS 封装：浏览、读取、写入手机上的真实文件
import { Buffer } from 'buffer'

export interface DeviceEntry { name: string; dir: boolean; size: number; mtimeMs: number }

export interface DeviceInfo { sdk: number; granted: boolean; root: string }

export interface DeviceStat { exists: boolean; dir: boolean; size: number; mtimeMs: number }

interface NativeFsBridge {
  info: () => string
  requestAccess: () => void
  list: (path: string) => string
  stat: (path: string) => string
  read: (path: string) => string
  write: (path: string, base64: string) => string
  mkdirs: (path: string) => string
  delete: (path: string) => string
  rename: (from: string, to: string) => string
}

interface BridgeResult {
  ok?: boolean
  error?: string
}

function getBridge(): NativeFsBridge | null {
  const candidate = (window as unknown as { PagekinFs?: unknown }).PagekinFs
  if (!candidate || typeof candidate !== 'object') return null
  return candidate as NativeFsBridge
}

function parseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function callJson<T extends BridgeResult>(operation: () => string): T | null {
  try {
    const parsed = parseJson<T>(operation())
    if (!parsed || parsed.ok === false) return null
    return parsed
  } catch {
    return null
  }
}

function callOk(operation: () => string): boolean {
  try {
    const parsed = parseJson<BridgeResult>(operation())
    return !!parsed && parsed.ok !== false
  } catch {
    return false
  }
}

/** 原生文件桥是否可用（仅 Android WebView 里有；桌面仿真环境返回 false） */
export function deviceFsAvailable(): boolean {
  return getBridge() !== null
}

/** 读取设备存储授权状态与根目录；桥不可用时返回 null */
export function deviceFsInfo(): (DeviceInfo & { available: boolean }) | null {
  const bridge = getBridge()
  if (!bridge) return null
  const parsed = callJson<DeviceInfo & BridgeResult>(() => bridge.info())
  if (!parsed) return null
  return {
    available: true,
    sdk: typeof parsed.sdk === 'number' ? parsed.sdk : 0,
    granted: parsed.granted === true,
    root: typeof parsed.root === 'string' && parsed.root ? parsed.root : '/storage/emulated/0',
  }
}

/** 跳转系统设置申请「所有文件访问权限」（或旧系统的存储运行时权限） */
export function deviceFsRequestAccess(): void {
  const bridge = getBridge()
  if (!bridge) return
  try {
    bridge.requestAccess()
  } catch {
    // 拉不起系统页面时由界面提示用户手动到设置里授权
  }
}

/** 列出真实目录；无权限或读不到时返回 null */
export function deviceFsList(dirPath: string): DeviceEntry[] | null {
  const bridge = getBridge()
  if (!bridge) return null
  const parsed = callJson<{ entries?: DeviceEntry[] } & BridgeResult>(() => bridge.list(dirPath))
  if (!parsed) return null
  return Array.isArray(parsed.entries) ? parsed.entries : []
}

/** 查看真实路径信息；无权限或出错时返回 null */
export function deviceFsStat(filePath: string): DeviceStat | null {
  const bridge = getBridge()
  if (!bridge) return null
  const parsed = callJson<DeviceStat & BridgeResult>(() => bridge.stat(filePath))
  if (!parsed) return null
  return {
    exists: parsed.exists === true,
    dir: parsed.dir === true,
    size: typeof parsed.size === 'number' ? parsed.size : 0,
    mtimeMs: typeof parsed.mtimeMs === 'number' ? parsed.mtimeMs : 0,
  }
}

/** 读取真实文件字节；失败返回 null */
export function deviceFsRead(filePath: string): Uint8Array | null {
  const bridge = getBridge()
  if (!bridge) return null
  const parsed = callJson<{ data?: string } & BridgeResult>(() => bridge.read(filePath))
  if (!parsed || typeof parsed.data !== 'string') return null
  try {
    return new Uint8Array(Buffer.from(parsed.data, 'base64'))
  } catch {
    return null
  }
}

/** 把字节写入真实文件（父目录不存在时自动创建）；成功返回 true */
export function deviceFsWrite(filePath: string, data: Uint8Array): boolean {
  const bridge = getBridge()
  if (!bridge) return false
  const encoded = Buffer.from(data).toString('base64')
  return callOk(() => bridge.write(filePath, encoded))
}

/** 创建真实目录（含上级）；成功返回 true */
export function deviceFsMkdirs(dirPath: string): boolean {
  const bridge = getBridge()
  if (!bridge) return false
  return callOk(() => bridge.mkdirs(dirPath))
}

/** 删除真实文件或目录；成功返回 true */
export function deviceFsDelete(targetPath: string): boolean {
  const bridge = getBridge()
  if (!bridge) return false
  return callOk(() => bridge.delete(targetPath))
}

/** 重命名/移动真实文件；成功返回 true */
export function deviceFsRename(from: string, to: string): boolean {
  const bridge = getBridge()
  if (!bridge) return false
  return callOk(() => bridge.rename(from, to))
}
