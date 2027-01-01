// 内存虚拟文件系统，用于在 Android WebView 中模拟 Node 文件系统语义，并持久化到 IndexedDB
import { mirrorDeviceDelete, mirrorDeviceMkdir, mirrorDeviceRename, mirrorDeviceWrite, resolveDeviceOut } from './device-out'
import { deviceFsList, deviceFsRead, deviceFsStat } from './device-fs'

export type VfsKind = 'file' | 'dir' | 'symlink'

export interface VfsStat {
  kind: VfsKind
  size: number
  mtimeMs: number
  ctimeMs: number
  mode: number
  ino: number
}

interface VfsFile { kind: 'file'; data: Uint8Array; mtimeMs: number; ctimeMs: number; mode: number; ino: number }
interface VfsDir { kind: 'dir'; mtimeMs: number; ctimeMs: number; mode: number; ino: number }
interface VfsLink { kind: 'symlink'; target: string; mtimeMs: number; ctimeMs: number; mode: number; ino: number }
type VfsEntry = VfsFile | VfsDir | VfsLink

const DEFAULT_FILE_MODE = 0o644
const DEFAULT_DIR_MODE = 0o755
const FLUSH_DELAY_MS = 120

const mEntries = new Map<string, VfsEntry>()
let mNextIno = 1
const mPending = new Map<string, VfsEntry | null>()
let mFlushTimer: ReturnType<typeof setTimeout> | undefined
let mFlushing: Promise<void> = Promise.resolve()
let mDb: IDBDatabase | undefined
let mReady: Promise<void> | undefined

function now(): number {
  return Date.now()
}

function makeIno(): number {
  mNextIno += 1
  return mNextIno
}

export function normalizePath(input: string): string {
  let p = String(input)
  if (p.startsWith('file://')) p = p.slice('file://'.length)
  p = p.replace(/\\/g, '/')
  const parts: string[] = []
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') { parts.pop(); continue }
    parts.push(seg)
  }
  return '/' + parts.join('/')
}

export function dirnameOf(p: string): string {
  const n = normalizePath(p)
  if (n === '/') return '/'
  const idx = n.lastIndexOf('/')
  return idx <= 0 ? '/' : n.slice(0, idx)
}

export function basenameOf(p: string): string {
  const n = normalizePath(p)
  if (n === '/') return '/'
  return n.slice(n.lastIndexOf('/') + 1)
}

function vfsError(code: string, syscall: string, p: string): NodeJS.ErrnoException {
  const err = new Error(`${code}: ${syscall} '${p}'`) as NodeJS.ErrnoException
  err.code = code
  err.path = p
  return err
}

function ensureRoot(): void {
  if (!mEntries.has('/')) {
    mEntries.set('/', { kind: 'dir', mtimeMs: now(), ctimeMs: now(), mode: DEFAULT_DIR_MODE, ino: makeIno() })
  }
}

/** 打开 IndexedDB 并把已持久化的节点载入内存 */
export function initVfs(): Promise<void> {
  if (mReady) return mReady
  mReady = (async () => {
    ensureRoot()
    if (typeof indexedDB === 'undefined') return
    try {
      mDb = await openDb()
      await loadAll()
    } catch (error) {
      console.warn('[vfs] IndexedDB 不可用，使用纯内存模式', error)
      mDb = undefined
    }
  })()
  return mReady
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('pagekin-vfs', 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('nodes')) db.createObjectStore('nodes')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function loadAll(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!mDb) { resolve(); return }
    const tx = mDb.transaction('nodes', 'readonly')
    const store = tx.objectStore('nodes')
    const req = store.openCursor()
    req.onsuccess = () => {
      const cursor = req.result
      if (!cursor) return
      const key = String(cursor.key)
      const value = cursor.value as VfsEntry
      mEntries.set(key, value)
      if (typeof value.ino === 'number' && value.ino >= mNextIno) mNextIno = value.ino + 1
      cursor.continue()
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

function markDirty(p: string): void {
  mPending.set(p, mEntries.get(p) ?? null)
  if (mFlushTimer) return
  mFlushTimer = setTimeout(() => { mFlushTimer = undefined; void flushVfs() }, FLUSH_DELAY_MS)
}

/** 立即把待写入节点刷入 IndexedDB */
export function flushVfs(): Promise<void> {
  if (mFlushTimer) { clearTimeout(mFlushTimer); mFlushTimer = undefined }
  if (!mDb || mPending.size === 0) return mFlushing
  const batch = new Map(mPending)
  mPending.clear()
  mFlushing = mFlushing.then(() => new Promise<void>(resolve => {
    if (!mDb) { resolve(); return }
    try {
      const tx = mDb.transaction('nodes', 'readwrite')
      const store = tx.objectStore('nodes')
      for (const [p, entry] of batch) {
        if (entry === null) store.delete(p)
        else store.put(entry, p)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch (error) {
      console.warn('[vfs] 写入 IndexedDB 失败', error)
      resolve()
    }
  }))
  return mFlushing
}

function isDir(p: string): boolean {
  return mEntries.get(p)?.kind === 'dir'
}

function resolveLink(p: string, depth = 0): string {
  if (depth > 16) throw vfsError('ELOOP', 'stat', p)
  let cur = normalizePath(p)
  const segs = cur.split('/').filter(Boolean)
  let prefix = ''
  for (let i = 0; i < segs.length; i += 1) {
    prefix += '/' + segs[i]
    const entry = mEntries.get(prefix)
    if (entry && entry.kind === 'symlink') {
      const target = entry.target.startsWith('/')
        ? entry.target
        : normalizePath(dirnameOf(prefix) + '/' + entry.target)
      const rest = segs.slice(i + 1).join('/')
      return resolveLink(rest ? target + '/' + rest : target, depth + 1)
    }
  }
  return cur
}

function requireDir(p: string): void {
  const n = normalizePath(p)
  if (!isDir(n)) throw vfsError('ENOENT', 'mkdir', p)
}

function parentDir(p: string, syscall: string): string {
  const parent = dirnameOf(p)
  if (!isDir(parent)) throw vfsError('ENOENT', syscall, p)
  return parent
}

function touchDir(p: string): void {
  const entry = mEntries.get(p)
  if (entry && entry.kind === 'dir') { entry.mtimeMs = now(); markDirty(p) }
}

/** 手机导出挂载（/storage/device-out/<id>）的读穿透：VFS 里没有的文件按真实目录补出来 */
function deviceStatFor(p: string): VfsStat | null {
  const real = resolveDeviceOut(p)
  if (!real) return null
  const info = deviceFsStat(real)
  if (!info || !info.exists) return null
  return {
    kind: info.dir ? 'dir' : 'file',
    size: info.size,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.mtimeMs,
    mode: info.dir ? DEFAULT_DIR_MODE : DEFAULT_FILE_MODE,
    ino: 0,
  }
}

export function vfsExists(p: string): boolean {
  try {
    if (mEntries.has(resolveLinkExact(normalizePath(p)))) return true
    return deviceStatFor(p) !== null
  } catch {
    return false
  }
}

function resolveLinkExact(p: string): string {
  const entry = mEntries.get(p)
  if (!entry || entry.kind !== 'symlink') return p
  return resolveLink(p)
}

export function vfsMkdir(p: string, recursive = false, mode = DEFAULT_DIR_MODE): void {
  const target = normalizePath(p)
  if (mEntries.has(target)) {
    if (isDir(target) && recursive) return
    throw vfsError('EEXIST', 'mkdir', p)
  }
  const parent = dirnameOf(target)
  if (!mEntries.has(parent)) {
    if (!recursive) throw vfsError('ENOENT', 'mkdir', p)
    vfsMkdir(parent, true, mode)
  }
  if (!isDir(parent)) throw vfsError('ENOTDIR', 'mkdir', p)
  mEntries.set(target, { kind: 'dir', mtimeMs: now(), ctimeMs: now(), mode, ino: makeIno() })
  markDirty(target)
  touchDir(parent)
  mirrorDeviceMkdir(target)
}

export function vfsWriteFile(p: string, data: Uint8Array, options: { append?: boolean; mode?: number } = {}): void {
  const target = normalizePath(p)
  const parent = parentDir(target, 'open')
  const existed = mEntries.get(target)
  if (existed?.kind === 'dir') throw vfsError('EISDIR', 'open', p)
  const base = options.append && existed?.kind === 'file' ? existed.data : new Uint8Array(0)
  let merged: Uint8Array
  if (options.append && existed?.kind === 'file') {
    merged = new Uint8Array(base.length + data.length)
    merged.set(base, 0)
    merged.set(data, base.length)
  } else {
    merged = data.slice()
  }
  const ts = now()
  mEntries.set(target, {
    kind: 'file', data: merged, mtimeMs: ts, ctimeMs: existed?.ctimeMs ?? ts,
    mode: existed?.mode ?? options.mode ?? DEFAULT_FILE_MODE, ino: existed?.ino ?? makeIno(),
  })
  markDirty(target)
  touchDir(parent)
  mirrorDeviceWrite(target, merged)
}

export function vfsReadFile(p: string): Uint8Array {
  const target = resolveLink(normalizePath(p))
  const entry = mEntries.get(target)
  if (!entry) {
    const real = resolveDeviceOut(target)
    const stat = deviceStatFor(target)
    if (real && stat?.kind === 'file') {
      const data = deviceFsRead(real)
      if (data) return data
    }
    throw vfsError('ENOENT', 'open', p)
  }
  if (entry.kind === 'dir') throw vfsError('EISDIR', 'read', p)
  if (entry.kind === 'symlink') throw vfsError('ENOENT', 'open', p)
  return entry.data
}

export function vfsUnlink(p: string): void {
  const target = normalizePath(p)
  const entry = mEntries.get(target)
  if (!entry) throw vfsError('ENOENT', 'unlink', p)
  if (entry.kind === 'dir') throw vfsError('EISDIR', 'unlink', p)
  mEntries.delete(target)
  mPending.set(target, null)
  touchDir(dirnameOf(target))
  mirrorDeviceDelete(target)
}

export function vfsRmdir(p: string): void {
  const target = normalizePath(p)
  const entry = mEntries.get(target)
  if (!entry) throw vfsError('ENOENT', 'rmdir', p)
  if (entry.kind !== 'dir') throw vfsError('ENOTDIR', 'rmdir', p)
  for (const key of mEntries.keys()) {
    if (key !== target && key.startsWith(target === '/' ? '/' : target + '/')) {
      throw vfsError('ENOTEMPTY', 'rmdir', p)
    }
  }
  if (target === '/') return
  mEntries.delete(target)
  mPending.set(target, null)
  touchDir(dirnameOf(target))
  mirrorDeviceDelete(target)
}

export function vfsRm(p: string, recursive = false): void {
  const target = normalizePath(p)
  if (!mEntries.has(target)) {
    if (recursive) return
    throw vfsError('ENOENT', 'rm', p)
  }
  const entry = mEntries.get(target)!
  if (entry.kind === 'dir' && !recursive) throw vfsError('EISDIR', 'rm', p)
  if (entry.kind === 'dir') {
    for (const key of [...mEntries.keys()]) {
      if (key.startsWith(target === '/' ? '/' : target + '/')) {
        mEntries.delete(key)
        mPending.set(key, null)
      }
    }
  }
  mEntries.delete(target)
  mPending.set(target, null)
  touchDir(dirnameOf(target))
  mirrorDeviceDelete(target)
}

export function vfsReaddir(p: string): Array<{ name: string; isDir: boolean; isFile: boolean; isSymlink: boolean }> {
  const target = resolveLink(normalizePath(p))
  const entry = mEntries.get(target)
  if (!entry) throw vfsError('ENOENT', 'scandir', p)
  if (entry.kind !== 'dir') throw vfsError('ENOTDIR', 'scandir', p)
  const prefix = target === '/' ? '/' : target + '/'
  const out: Array<{ name: string; isDir: boolean; isFile: boolean; isSymlink: boolean }> = []
  for (const [key, value] of mEntries) {
    if (!key.startsWith(prefix) || key === target) continue
    const rest = key.slice(prefix.length)
    if (rest.includes('/')) continue
    out.push({ name: rest, isDir: value.kind === 'dir', isFile: value.kind === 'file', isSymlink: value.kind === 'symlink' })
  }
  const real = resolveDeviceOut(target)
  if (real) {
    const seen = new Set(out.map(item => item.name))
    for (const item of deviceFsList(real) ?? []) {
      if (seen.has(item.name)) continue
      out.push({ name: item.name, isDir: item.dir, isFile: !item.dir, isSymlink: false })
    }
  }
  return out
}

export function vfsRename(from: string, to: string): void {
  const src = normalizePath(from)
  const dst = normalizePath(to)
  const entry = mEntries.get(src)
  if (!entry) throw vfsError('ENOENT', 'rename', from)
  parentDir(dst, 'rename')
  const moving: Array<[string, VfsEntry]> = []
  for (const [key, value] of mEntries) {
    if (key === src || key.startsWith(src + '/')) moving.push([key, value])
  }
  for (const [key] of moving) { mEntries.delete(key); mPending.set(key, null) }
  for (const [key, value] of moving) {
    const next = dst + key.slice(src.length)
    mEntries.set(next, value)
    markDirty(next)
  }
  touchDir(dirnameOf(src))
  touchDir(dirnameOf(dst))
  mirrorDeviceRename(src, dst)
}

export function vfsLstat(p: string): VfsStat {
  const target = normalizePath(p)
  const entry = mEntries.get(target)
  if (!entry) return deviceStatFor(target) ?? (() => { throw vfsError('ENOENT', 'lstat', p) })()
  return toStat(entry)
}

export function vfsStat(p: string): VfsStat {
  const target = resolveLink(normalizePath(p))
  const entry = mEntries.get(target)
  if (!entry) return deviceStatFor(target) ?? (() => { throw vfsError('ENOENT', 'stat', p) })()
  return toStat(entry)
}

function toStat(entry: VfsEntry): VfsStat {
  const size = entry.kind === 'file' ? entry.data.length : entry.kind === 'symlink' ? entry.target.length : 0
  return {
    kind: entry.kind, size, mtimeMs: entry.mtimeMs, ctimeMs: entry.ctimeMs,
    mode: entry.mode, ino: entry.ino,
  }
}

export function vfsRealpath(p: string): string {
  const target = resolveLink(normalizePath(p))
  if (mEntries.has(target)) return target
  if (deviceStatFor(target)) return target
  throw vfsError('ENOENT', 'realpath', p)
}

export function vfsSymlink(target: string, p: string): void {
  const linkPath = normalizePath(p)
  if (mEntries.has(linkPath)) throw vfsError('EEXIST', 'symlink', p)
  parentDir(linkPath, 'symlink')
  const ts = now()
  mEntries.set(linkPath, { kind: 'symlink', target, mtimeMs: ts, ctimeMs: ts, mode: 0o777, ino: makeIno() })
  markDirty(linkPath)
}

export function vfsReadlink(p: string): string {
  const entry = mEntries.get(normalizePath(p))
  if (!entry) throw vfsError('ENOENT', 'readlink', p)
  if (entry.kind !== 'symlink') throw vfsError('EINVAL', 'readlink', p)
  return entry.target
}

export function vfsChmod(p: string, mode: number): void {
  const target = resolveLink(normalizePath(p))
  const entry = mEntries.get(target)
  if (!entry) throw vfsError('ENOENT', 'chmod', p)
  entry.mode = mode
  entry.ctimeMs = now()
  markDirty(target)
}

export function vfsUtimes(p: string, atime: number, mtime: number): void {
  const target = resolveLink(normalizePath(p))
  const entry = mEntries.get(target)
  if (!entry) throw vfsError('ENOENT', 'utimes', p)
  entry.mtimeMs = mtime * 1000
  entry.ctimeMs = now()
  markDirty(target)
}

export function vfsCopyFile(from: string, to: string): void {
  const data = vfsReadFile(from)
  vfsWriteFile(to, data)
}

/** 硬链接：两个路径共享同一条目录项（同 inode），项目归档发布时用 linkSync 保证原子性与身份一致 */
export function vfsLink(from: string, to: string): void {
  const src = normalizePath(from)
  const dst = normalizePath(to)
  const entry = mEntries.get(src)
  if (!entry) throw vfsError('ENOENT', 'link', from)
  if (entry.kind === 'dir') throw vfsError('EPERM', 'link', from)
  if (mEntries.has(dst)) throw vfsError('EEXIST', 'link', to)
  parentDir(dst, 'link')
  mEntries.set(dst, entry)
  markDirty(dst)
  touchDir(dirnameOf(dst))
  if (entry.kind === 'file') mirrorDeviceWrite(dst, entry.data)
}

export function vfsTruncate(p: string, len: number): void {
  const target = normalizePath(p)
  const entry = mEntries.get(target)
  if (!entry) throw vfsError('ENOENT', 'truncate', p)
  if (entry.kind !== 'file') throw vfsError('EISDIR', 'truncate', p)
  const next = new Uint8Array(len)
  next.set(entry.data.subarray(0, Math.min(len, entry.data.length)), 0)
  entry.data = next
  entry.mtimeMs = now()
  markDirty(target)
}

export function vfsCp(from: string, to: string, recursive = false): void {
  const src = normalizePath(from)
  const dst = normalizePath(to)
  const entry = mEntries.get(src)
  if (!entry) throw vfsError('ENOENT', 'cp', from)
  if (entry.kind === 'dir') {
    if (!recursive) throw vfsError('EISDIR', 'cp', from)
    vfsMkdir(dst, true)
    for (const child of vfsReaddir(src)) vfsCp(src + '/' + child.name, dst + '/' + child.name, true)
    return
  }
  vfsWriteFile(dst, entry.kind === 'file' ? entry.data : new TextEncoder().encode(entry.target))
}

export function vfsMkdtemp(prefix: string): string {
  const base = normalizePath(prefix)
  const suffix = Math.random().toString(36).slice(2, 8)
  const dir = `${base}${suffix}`
  vfsMkdir(dir, true)
  return dir
}

export function vfsListAll(): string[] {
  return [...mEntries.keys()]
}
