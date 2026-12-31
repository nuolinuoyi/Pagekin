// 导出挂载：VFS 的 /storage/device-out/<id>/... 对应手机上的真实目录，写入时同步落盘
import { deviceFsDelete, deviceFsMkdirs, deviceFsRename, deviceFsWrite } from './device-fs'

export const DEVICE_OUT_PREFIX = '/storage/device-out'

interface DeviceOutMapping { dir: string; createdAt: number }

const STORAGE_KEY = 'pagekin.device-out'
let mMap: Record<string, DeviceOutMapping> | null = null

function loadMap(): Record<string, DeviceOutMapping> {
  if (mMap) return mMap
  mMap = {}
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) as Record<string, DeviceOutMapping> : null
    if (parsed && typeof parsed === 'object') {
      for (const [key, value] of Object.entries(parsed)) {
        if (value && typeof value.dir === 'string') mMap[key] = value
      }
    }
  } catch {
    mMap = {}
  }
  return mMap
}

function saveMap(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(loadMap()))
  } catch {
    // 无法持久化映射时仍可在本次会话内使用
  }
}

function normalize(path: string): string {
  const parts: string[] = []
  for (const segment of path.replace(/\\/g, '/').split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') { parts.pop(); continue }
    parts.push(segment)
  }
  return '/' + parts.join('/')
}

/** 给真实目录分配导出挂载路径；每次分配独立挂载，避免旧文件干扰 */
export function registerDeviceOut(realDir: string): string {
  const map = loadMap()
  const dir = realDir.replace(/\/+$/, '') || '/'
  const rawBase = dir.split('/').pop() || 'dir'
  const base = rawBase.replace(/[\\/\0]/g, '_').slice(0, 40) || 'dir'
  let id = base
  let index = 2
  while (map[id]) {
    id = `${base}-${index}`
    index += 1
  }
  map[id] = { dir, createdAt: Date.now() }
  saveMap()
  return `${DEVICE_OUT_PREFIX}/${id}`
}

/** 把 VFS 路径解析成手机上的真实路径；不在导出挂载内时返回 null */
export function resolveDeviceOut(vfsPath: string): string | null {
  const target = normalize(vfsPath)
  if (!target.startsWith(`${DEVICE_OUT_PREFIX}/`)) return null
  const rest = target.slice(DEVICE_OUT_PREFIX.length + 1)
  const slash = rest.indexOf('/')
  const id = slash < 0 ? rest : rest.slice(0, slash)
  const mapping = loadMap()[id]
  if (!mapping) return null
  const relative = slash < 0 ? '' : rest.slice(slash)
  const base = mapping.dir === '/' ? '' : mapping.dir
  return `${base}${relative}` || '/'
}

/** VFS 写入后同步写真实文件 */
export function mirrorDeviceWrite(vfsPath: string, data: Uint8Array): void {
  const real = resolveDeviceOut(vfsPath)
  if (real) deviceFsWrite(real, data)
}

/** VFS 建目录后同步建真实目录 */
export function mirrorDeviceMkdir(vfsPath: string): void {
  const real = resolveDeviceOut(vfsPath)
  if (real) deviceFsMkdirs(real)
}

/** VFS 删除后同步删真实文件/目录 */
export function mirrorDeviceDelete(vfsPath: string): void {
  const real = resolveDeviceOut(vfsPath)
  if (real) deviceFsDelete(real)
}

/** VFS 重命名后同步移动真实文件/目录 */
export function mirrorDeviceRename(from: string, to: string): void {
  const realFrom = resolveDeviceOut(from)
  if (!realFrom) return
  const realTo = resolveDeviceOut(to)
  if (!realTo) return
  deviceFsRename(realFrom, realTo)
}
