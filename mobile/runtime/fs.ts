// 将虚拟文件系统包装成 node:fs 兼容接口
import { Buffer } from 'buffer'
import {
  dirnameOf, normalizePath, vfsChmod, vfsCopyFile, vfsCp, vfsExists, vfsLink, vfsLstat, vfsMkdir, vfsMkdtemp,
  vfsReadFile, vfsReaddir, vfsReadlink, vfsRealpath, vfsRename, vfsRm, vfsRmdir, vfsStat, vfsSymlink,
  vfsTruncate, vfsUnlink, vfsUtimes, vfsWriteFile,
} from './vfs'

export class Stats {
  kind: 'file' | 'dir' | 'symlink'
  size: number
  mtimeMs: number
  ctimeMs: number
  birthtimeMs: number
  atimeMs: number
  mode: number
  ino: number
  nlink = 1
  dev = 1
  rdev = 0
  blksize = 4096
  blocks: number
  uid = 10000
  gid = 10000
  mtime: Date
  ctime: Date
  atime: Date
  birthtime: Date

  constructor(stat: { kind: 'file' | 'dir' | 'symlink'; size: number; mtimeMs: number; ctimeMs: number; mode: number; ino: number }) {
    this.kind = stat.kind
    this.size = stat.size
    this.mtimeMs = stat.mtimeMs
    this.ctimeMs = stat.ctimeMs
    this.birthtimeMs = stat.ctimeMs
    this.atimeMs = stat.mtimeMs
    this.mode = stat.mode
    this.ino = stat.ino
    this.blocks = Math.ceil(stat.size / 512)
    this.mtime = new Date(stat.mtimeMs)
    this.ctime = new Date(stat.ctimeMs)
    this.atime = new Date(stat.mtimeMs)
    this.birthtime = new Date(stat.ctimeMs)
  }

  isFile(): boolean { return this.kind === 'file' }
  isDirectory(): boolean { return this.kind === 'dir' }
  isSymbolicLink(): boolean { return this.kind === 'symlink' }
  isFIFO(): boolean { return false }
  isSocket(): boolean { return false }
  isCharacterDevice(): boolean { return false }
  isBlockDevice(): boolean { return false }
}

export class Dirent {
  name: string
  isDirFlag: boolean
  isFileFlag: boolean
  isSymlinkFlag: boolean

  constructor(entry: { name: string; isDir: boolean; isFile: boolean; isSymlink: boolean }) {
    this.name = entry.name
    this.isDirFlag = entry.isDir
    this.isFileFlag = entry.isFile
    this.isSymlinkFlag = entry.isSymlink
  }

  isDirectory(): boolean { return this.isDirFlag }
  isFile(): boolean { return this.isFileFlag }
  isSymbolicLink(): boolean { return this.isSymlinkFlag }
}

export const constants = {
  F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1,
  COPYFILE_EXCL: 1, COPYFILE_FICLONE: 2, COPYFILE_FICLONE_FORCE: 4,
  O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128, O_TRUNC: 512, O_APPEND: 1024,
  O_NONBLOCK: 2048, O_DIRECTORY: 65536, O_NOFOLLOW: 131072, O_CLOEXEC: 524288,
  S_IFMT: 0o170000, S_IFDIR: 0o040000, S_IFREG: 0o100000, S_IFLNK: 0o120000,
}

type PathLike = string | URL | { toString(): string }
function toPath(p: PathLike): string {
  if (typeof p === 'string') return p
  if (p instanceof URL) return p.pathname
  return String(p)
}

interface ReadOptions { encoding?: BufferEncoding | null; flag?: string }
interface WriteOptions { encoding?: BufferEncoding | null; mode?: number; flag?: string }

function encodeText(text: string, encoding: BufferEncoding | null | undefined): Uint8Array {
  return new Uint8Array(Buffer.from(text, encoding ?? 'utf8'))
}

function decodeText(data: Uint8Array, encoding: BufferEncoding | null | undefined): string {
  return Buffer.from(data).toString(encoding ?? 'utf8')
}

function encodeError(code: string, syscall: string, p: string): NodeJS.ErrnoException {
  const err = new Error(`${code}: ${syscall} '${p}'`) as NodeJS.ErrnoException
  err.code = code
  err.path = p
  return err
}

export function existsSync(p: PathLike): boolean {
  return vfsExists(toPath(p))
}

export function mkdirSync(p: PathLike, options: number | { recursive?: boolean; mode?: number } = {}): string | undefined {
  const path = toPath(p)
  const opts = typeof options === 'number' ? { mode: options } : options
  vfsMkdir(path, Boolean(opts.recursive), opts.mode ?? 0o755)
  return opts.recursive ? normalizePath(path) : undefined
}

export function mkdtempSync(prefix: PathLike): string {
  return vfsMkdtemp(toPath(prefix))
}

export function readFileSync(p: PathLike | number, options?: BufferEncoding | ReadOptions): unknown {
  if (typeof p === 'number') {
    const record = mFds.get(p)
    if (!record) throw encodeError('EBADF', 'read', String(p))
    const encoding = typeof options === 'string' ? options : options?.encoding
    const data = vfsReadFile(record.path)
    if (encoding) return decodeText(data, encoding)
    return Buffer.from(data)
  }
  const path = toPath(p)
  const encoding = typeof options === 'string' ? options : options?.encoding
  const data = vfsReadFile(path)
  if (encoding) return decodeText(data, encoding)
  return Buffer.from(data)
}

export function writeFileSync(p: PathLike | number, data: string | Uint8Array, options?: BufferEncoding | WriteOptions): void {
  if (typeof p === 'number') {
    const opts: WriteOptions = typeof options === 'string' ? { encoding: options } : options ?? {}
    const bytes = typeof data === 'string' ? encodeText(data, opts.encoding) : new Uint8Array(data)
    const record = mFds.get(p)
    if (!record) throw encodeError('EBADF', 'write', String(p))
    const existing = vfsExists(record.path) ? vfsReadFile(record.path) : new Uint8Array(0)
    const merged = new Uint8Array(existing.length + bytes.length)
    merged.set(existing, 0)
    merged.set(bytes, existing.length)
    vfsWriteFile(record.path, merged)
    return
  }
  const path = toPath(p)
  const opts: WriteOptions = typeof options === 'string' ? { encoding: options } : options ?? {}
  const bytes = typeof data === 'string' ? encodeText(data, opts.encoding) : new Uint8Array(data)
  vfsWriteFile(path, bytes, { append: opts.flag === 'a' || opts.flag === 'a+', mode: opts.mode })
}

export function appendFileSync(p: PathLike, data: string | Uint8Array, options?: BufferEncoding | WriteOptions): void {
  const path = toPath(p)
  const opts: WriteOptions = typeof options === 'string' ? { encoding: options } : options ?? {}
  const bytes = typeof data === 'string' ? encodeText(data, opts.encoding) : new Uint8Array(data)
  const existing = vfsExists(path) ? vfsReadFile(path) : new Uint8Array(0)
  const merged = new Uint8Array(existing.length + bytes.length)
  merged.set(existing, 0)
  merged.set(bytes, existing.length)
  vfsWriteFile(path, merged, { mode: opts.mode })
}

interface StatOptions { throwIfNoEntry?: boolean; bigint?: boolean }

/** 上游不少模块用 { bigint: true } 做同文件/同目录身份比较（size/nlink/ino/mtimeNs 都按 BigInt 比） */
function toBigIntStats(stat: { kind: 'file' | 'dir' | 'symlink'; size: number; mtimeMs: number; ctimeMs: number; mode: number; ino: number }): Stats {
  const stats = new Stats(stat)
  Object.assign(stats, {
    dev: 1n,
    ino: BigInt(stat.ino),
    nlink: 1n,
    rdev: 0n,
    uid: 10000n,
    gid: 10000n,
    blksize: 4096n,
    size: BigInt(stat.size),
    blocks: BigInt(Math.ceil(stat.size / 512)),
    mtimeNs: BigInt(Math.round(stat.mtimeMs * 1e6)),
    atimeNs: BigInt(Math.round(stat.mtimeMs * 1e6)),
    ctimeNs: BigInt(Math.round(stat.ctimeMs * 1e6)),
    birthtimeNs: BigInt(Math.round(stat.ctimeMs * 1e6)),
  })
  return stats
}

function buildStats(stat: { kind: 'file' | 'dir' | 'symlink'; size: number; mtimeMs: number; ctimeMs: number; mode: number; ino: number }, bigint: boolean): Stats {
  return bigint ? toBigIntStats(stat) : new Stats(stat)
}

export function statSync(p: PathLike, options?: StatOptions): Stats | undefined {
  try {
    return buildStats(vfsStat(toPath(p)), Boolean(options?.bigint))
  } catch (error) {
    if (options?.throwIfNoEntry === false && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export function lstatSync(p: PathLike, options?: StatOptions): Stats | undefined {
  try {
    return buildStats(vfsLstat(toPath(p)), Boolean(options?.bigint))
  } catch (error) {
    if (options?.throwIfNoEntry === false && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export function fstatSync(fd: number, options?: StatOptions): Stats {
  return buildStats(vfsLstat(openFdPath(fd)), Boolean(options?.bigint))
}

export function readdirSync(p: PathLike, options?: { withFileTypes?: boolean } | BufferEncoding): unknown {
  const entries = vfsReaddir(toPath(p))
  if (typeof options === 'object' && options?.withFileTypes) return entries.map(entry => new Dirent(entry))
  return entries.map(entry => entry.name)
}

export function realpathSync(p: PathLike): string {
  return vfsRealpath(toPath(p))
}

export function rmSync(p: PathLike, options: { recursive?: boolean; force?: boolean } = {}): void {
  const path = toPath(p)
  try {
    vfsRm(path, Boolean(options.recursive))
  } catch (error) {
    if (options.force && (error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
}

export function rmdirSync(p: PathLike, options?: { recursive?: boolean }): void {
  const path = toPath(p)
  if (options?.recursive) { vfsRm(path, true); return }
  vfsRmdir(path)
}

export function unlinkSync(p: PathLike): void {
  vfsUnlink(toPath(p))
}

export function renameSync(from: PathLike, to: PathLike): void {
  vfsRename(toPath(from), toPath(to))
}

export function copyFileSync(from: PathLike, to: PathLike): void {
  vfsCopyFile(toPath(from), toPath(to))
}

export function cpSync(from: PathLike, to: PathLike, options: { recursive?: boolean } = {}): void {
  vfsCp(toPath(from), toPath(to), Boolean(options.recursive))
}

export function symlinkSync(target: PathLike, p: PathLike): void {
  vfsSymlink(toPath(target), toPath(p))
}

export function linkSync(from: PathLike, to: PathLike): void {
  vfsLink(toPath(from), toPath(to))
}

export function readlinkSync(p: PathLike): string {
  return vfsReadlink(toPath(p))
}

export function chmodSync(p: PathLike, mode: number | string): void {
  const numeric = typeof mode === 'string' ? parseInt(mode, 8) : mode
  vfsChmod(toPath(p), numeric)
}

export function utimesSync(p: PathLike, atime: number | Date, mtime: number | Date): void {
  const toSec = (value: number | Date): number => (value instanceof Date ? value.getTime() / 1000 : value)
  vfsUtimes(toPath(p), toSec(atime), toSec(mtime))
}

export function truncateSync(p: PathLike, len = 0): void {
  vfsTruncate(toPath(p), len)
}

export function accessSync(p: PathLike): void {
  const path = toPath(p)
  if (!vfsExists(path)) throw encodeError('ENOENT', 'access', path)
}

// ===== 文件描述符 =====

interface FdRecord { path: string; flags: string; position: number; buffer?: Uint8Array }
const mFds = new Map<number, FdRecord>()
let mNextFd = 100

function openFdPath(fd: number): string {
  const record = mFds.get(fd)
  if (!record) throw encodeError('EBADF', 'read', String(fd))
  return record.path
}

export function openSync(p: PathLike, flags: string | number = 'r', mode = 0o644): number {
  // 上游不少代码用数字位标志（O_RDONLY | O_NOFOLLOW | O_DIRECTORY），这里统一转成文本模式
  const flagText = typeof flags === 'number' ? flagsToText(flags) : flags
  const path = normalizePath(toPath(p))
  const creates = flagText.includes('w') || flagText.includes('a') || flagText.includes('+')
  const exists = vfsExists(path)
  if (exists && flagText.includes('x')) throw encodeError('EEXIST', 'open', path)
  if (!exists) {
    if (!creates) throw encodeError('ENOENT', 'open', path)
    vfsWriteFile(path, new Uint8Array(0), { mode })
  }
  if (flagText.startsWith('w')) vfsWriteFile(path, new Uint8Array(0), { mode })
  const fd = mNextFd
  mNextFd += 1
  const append = flagText.startsWith('a')
  const existing = append ? vfsReadFile(path) : new Uint8Array(0)
  mFds.set(fd, { path, flags: flagText, position: 0, buffer: append ? new Uint8Array(existing) : undefined })
  return fd
}

export function closeSync(fd: number): void {
  const record = mFds.get(fd)
  if (!record) throw encodeError('EBADF', 'close', String(fd))
  if (record.buffer) vfsWriteFile(record.path, record.buffer)
  mFds.delete(fd)
}

export function readSync(fd: number, buffer: Uint8Array, offset = 0, length = buffer.length - offset, position?: number | null): number {
  const record = mFds.get(fd)
  if (!record) throw encodeError('EBADF', 'read', String(fd))
  const data = vfsReadFile(record.path)
  const start = position === null || position === undefined ? record.position : position
  const available = data.subarray(start, start + length)
  buffer.set(available, offset)
  if (position === null || position === undefined) record.position = start + available.length
  return available.length
}

/** 回调式 read（portable-project-archive 的归档读取用它按位置取块） */
export function read(
  fd: number,
  buffer: Uint8Array,
  offset: number,
  length: number,
  position: number | null,
  callback: (error: Error | null, bytesRead: number, buffer: Uint8Array) => void,
): void {
  try {
    const bytesRead = readSync(fd, buffer, offset, length, position)
    queueMicrotask(() => callback(null, bytesRead, buffer))
  } catch (error) {
    queueMicrotask(() => callback(error instanceof Error ? error : new Error(String(error)), 0, buffer))
  }
}

export function writeSync(fd: number, data: string | Uint8Array, offsetOrPosition?: number, lengthOrEncoding?: number | BufferEncoding, position?: number): number {
  const record = mFds.get(fd)
  if (!record) throw encodeError('EBADF', 'write', String(fd))
  let bytes: Uint8Array
  let targetPosition = position
  if (typeof data === 'string') {
    bytes = encodeText(data, (lengthOrEncoding as BufferEncoding) ?? 'utf8')
    if (typeof offsetOrPosition === 'number') targetPosition = offsetOrPosition
  } else {
    const offset = typeof offsetOrPosition === 'number' ? offsetOrPosition : 0
    const length = typeof lengthOrEncoding === 'number' ? lengthOrEncoding : data.length - offset
    bytes = data.subarray(offset, offset + length)
    targetPosition = position
  }
  const existing = vfsExists(record.path) ? vfsReadFile(record.path) : new Uint8Array(0)
  const appendMode = record.flags.startsWith('a')
  const start = appendMode || targetPosition === undefined || targetPosition === null
    ? existing.length
    : targetPosition
  const end = start + bytes.length
  const next = new Uint8Array(Math.max(existing.length, end))
  next.set(existing, 0)
  next.set(bytes, start)
  vfsWriteFile(record.path, next)
  record.position = end
  return bytes.length
}

export function fsyncSync(fd: number): void {
  const record = mFds.get(fd)
  if (!record) throw encodeError('EBADF', 'fsync', String(fd))
  if (record.buffer) vfsWriteFile(record.path, record.buffer)
}

export function fdatasyncSync(fd: number): void {
  fsyncSync(fd)
}

export function fchmodSync(fd: number, mode: number): void {
  vfsChmod(openFdPath(fd), mode)
}

export function ftruncateSync(fd: number, len = 0): void {
  vfsTruncate(openFdPath(fd), len)
}

export function fchownSync(): void {
  // 虚拟文件系统不维护属主信息
}

export function writeSyncFile(p: PathLike, data: string | Uint8Array, options?: BufferEncoding | WriteOptions): void {
  writeFileSync(p, data, options)
}

// ===== 流 =====

class VirtualReadStream {
  listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  destroyed = false
  path: string

  constructor(path: string, private readonly mOptions?: { encoding?: BufferEncoding; start?: number; end?: number }) {
    this.path = path
    queueMicrotask(() => this.pump())
  }

  on(event: string, listener: (...args: unknown[]) => void): this {
    const list = this.listeners.get(event) ?? []
    list.push(listener)
    this.listeners.set(event, list)
    return this
  }

  once(event: string, listener: (...args: unknown[]) => void): this {
    const wrapper = (...args: unknown[]): void => { this.off(event, wrapper); listener(...args) }
    return this.on(event, wrapper)
  }

  off(event: string, listener: (...args: unknown[]) => void): this {
    const list = this.listeners.get(event) ?? []
    this.listeners.set(event, list.filter(item => item !== listener))
    return this
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }

  private pump(): void {
    try {
      let data = vfsReadFile(this.path)
      if (this.mOptions?.start !== undefined || this.mOptions?.end !== undefined) {
        data = data.subarray(this.mOptions.start ?? 0, (this.mOptions.end ?? data.length - 1) + 1)
      }
      const payload = this.mOptions?.encoding ? decodeText(data, this.mOptions.encoding) : Buffer.from(data)
      if (!this.destroyed) this.emit('data', payload)
      if (!this.destroyed) this.emit('end')
      if (!this.destroyed) this.emit('close')
    } catch (error) {
      this.emit('error', error)
    }
  }

  pipe(dest: { write(chunk: unknown): unknown; end?: () => void; on?: (event: string, listener: (...args: unknown[]) => void) => void }): unknown {
    this.on('data', chunk => dest.write(chunk))
    this.on('end', () => { if (dest.end) dest.end() })
    this.on('error', error => {
      const errListener = (dest.on ? chunk => chunk : null) as unknown
      void errListener
      void error
    })
    return dest
  }

  destroy(): void {
    this.destroyed = true
  }

  pause(): this { return this }
  resume(): this { return this }
  setEncoding(encoding: BufferEncoding): this {
    (this.mOptions as { encoding?: BufferEncoding } | undefined) = { ...(this.mOptions ?? {}), encoding }
    return this
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Buffer | string> {
    const data = vfsReadFile(this.path)
    yield this.mOptions?.encoding ? decodeText(data, this.mOptions.encoding) : Buffer.from(data)
  }
}

export function createReadStream(p: PathLike, options?: { encoding?: BufferEncoding; start?: number; end?: number }): VirtualReadStream {
  return new VirtualReadStream(toPath(p), options)
}

export function createWriteStream(p: PathLike): { write(chunk: unknown): boolean; end(): void; on(): void } {
  const path = toPath(p)
  return {
    write: (chunk: unknown): boolean => {
      const bytes = typeof chunk === 'string' ? encodeText(chunk, 'utf8') : new Uint8Array(chunk as Uint8Array)
      const existing = vfsExists(path) ? vfsReadFile(path) : new Uint8Array(0)
      const merged = new Uint8Array(existing.length + bytes.length)
      merged.set(existing, 0)
      merged.set(bytes, existing.length)
      vfsWriteFile(path, merged)
      return true
    },
    end: (): void => {},
    on: (): void => {},
  }
}

export function watch(): { close(): void; unref(): void; on(): void } {
  return { close: (): void => {}, unref: (): void => {}, on: (): void => {} }
}

export function opendirSync(p: PathLike): { readSync(): { name: string } | null; closeSync(): void } {
  const entries = vfsReaddir(toPath(p)).map(entry => new Dirent(entry))
  let index = 0
  return {
    readSync: () => (index < entries.length ? entries[index++] : null),
    closeSync: () => {},
  }
}

export function rmSyncWithRetry(p: PathLike, options: { recursive?: boolean; force?: boolean } = {}): void {
  rmSync(p, options)
}

export function exists(p: PathLike, callback: (result: boolean) => void): void {
  callback(existsSync(p))
}

// ===== Promise API =====

const promises = {
  readFile: async (p: PathLike, options?: BufferEncoding | ReadOptions): Promise<unknown> => readFileSync(p, options),
  writeFile: async (p: PathLike, data: string | Uint8Array, options?: BufferEncoding | WriteOptions): Promise<void> => writeFileSync(p, data, options),
  appendFile: async (p: PathLike, data: string | Uint8Array, options?: BufferEncoding | WriteOptions): Promise<void> => appendFileSync(p, data, options),
  mkdir: async (p: PathLike, options?: { recursive?: boolean; mode?: number }): Promise<string | undefined> => mkdirSync(p, options),
  mkdtemp: async (prefix: PathLike): Promise<string> => mkdtempSync(prefix),
  readdir: async (p: PathLike, options?: { withFileTypes?: boolean }): Promise<unknown> => readdirSync(p, options),
  stat: async (p: PathLike, options?: StatOptions): Promise<Stats> => statSync(p, options) as Stats,
  lstat: async (p: PathLike, options?: StatOptions): Promise<Stats> => lstatSync(p, options) as Stats,
  realpath: async (p: PathLike): Promise<string> => realpathSync(p),
  rm: async (p: PathLike, options?: { recursive?: boolean; force?: boolean }): Promise<void> => rmSync(p, options),
  rmdir: async (p: PathLike, options?: { recursive?: boolean }): Promise<void> => rmdirSync(p, options),
  unlink: async (p: PathLike): Promise<void> => unlinkSync(p),
  rename: async (from: PathLike, to: PathLike): Promise<void> => renameSync(from, to),
  copyFile: async (from: PathLike, to: PathLike): Promise<void> => copyFileSync(from, to),
  cp: async (from: PathLike, to: PathLike, options?: { recursive?: boolean }): Promise<void> => cpSync(from, to, options),
  symlink: async (target: PathLike, p: PathLike): Promise<void> => symlinkSync(target, p),
  link: async (from: PathLike, to: PathLike): Promise<void> => linkSync(from, to),
  readlink: async (p: PathLike): Promise<string> => readlinkSync(p),
  chmod: async (p: PathLike, mode: number): Promise<void> => chmodSync(p, mode),
  utimes: async (p: PathLike, atime: number | Date, mtime: number | Date): Promise<void> => utimesSync(p, atime, mtime),
  truncate: async (p: PathLike, len?: number): Promise<void> => truncateSync(p, len),
  access: async (p: PathLike): Promise<void> => accessSync(p),
  open: async (p: PathLike, flags?: string | number, mode?: number): Promise<FileHandleLike> => {
    const flagText = typeof flags === 'number' ? flagsToText(flags) : flags ?? 'r'
    const fd = openSync(p, flagText, mode)
    return makeFileHandle(fd)
  },
  opendir: async (p: PathLike): Promise<DirHandleLike> => {
    const entries = vfsReaddir(toPath(p)).map(entry => new Dirent(entry))
    let index = 0
    const handle: DirHandleLike = {
      read: async () => (index < entries.length ? entries[index++] : null),
      close: async (): Promise<void> => {},
      [Symbol.asyncIterator]: () => ({
        next: async () => (index < entries.length
          ? { value: entries[index++], done: false as const }
          : { value: undefined, done: true as const }),
      }),
    }
    return handle
  },
}

interface FileHandleLike {
  fd: number
  read: (buffer: Uint8Array, offset?: number, length?: number, position?: number | null) => Promise<{ bytesRead: number }>
  write: (buffer: Uint8Array) => Promise<{ bytesWritten: number }>
  writeFile: (data: string | Uint8Array, options?: BufferEncoding | WriteOptions) => Promise<void>
  readFile: (options?: BufferEncoding | ReadOptions) => Promise<unknown>
  sync: () => Promise<void>
  close: () => Promise<void>
  stat: () => Promise<Stats>
  truncate: (len?: number) => Promise<void>
}

interface DirHandleLike {
  read: () => Promise<Dirent | null>
  close: () => Promise<void>
  [Symbol.asyncIterator]: () => { next: () => Promise<{ value: Dirent; done: false } | { value: undefined; done: true }> }
}

function makeFileHandle(fd: number): FileHandleLike {
  return {
    fd,
    read: async (buffer: Uint8Array, offset = 0, length = buffer.length - offset, position: number | null = null) => ({
      bytesRead: readSync(fd, buffer, offset, length, position),
    }),
    write: async (buffer: Uint8Array, offset = 0, length = buffer.length - offset, position: number | null = null) => ({
      bytesWritten: writeSync(fd, buffer, offset, length, position),
    }),
    writeFile: async (data: string | Uint8Array, options?: BufferEncoding | WriteOptions): Promise<void> => { writeFileSync(fd, data, options) },
    readFile: async (options?: BufferEncoding | ReadOptions): Promise<unknown> => readFileSync(fd, options),
    sync: async (): Promise<void> => { fsyncSync(fd) },
    close: async (): Promise<void> => { closeSync(fd) },
    stat: async (options?: StatOptions): Promise<Stats> => fstatSync(fd, options),
    truncate: async (len = 0): Promise<void> => { ftruncateSync(fd, len) },
  }
}

function flagsToText(flags: number): string {
  const base = flags & 3
  const append = (flags & constants.O_APPEND) !== 0
  const exclusive = (flags & constants.O_EXCL) !== 0
  if (base === constants.O_RDONLY) return 'r'
  if (base === constants.O_WRONLY) return `${append ? 'a' : 'w'}${exclusive ? 'x' : ''}`
  return `${append ? 'a' : 'w'}${exclusive ? 'x' : ''}+`
}

const fsDefault = {
  Stats, Dirent, constants, promises, createReadStream, createWriteStream, watch, opendirSync, exists,
  existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync, statSync, lstatSync, fstatSync,
  readdirSync, realpathSync, rmSync, rmdirSync, unlinkSync, renameSync, copyFileSync, cpSync, symlinkSync, linkSync,
  readlinkSync, chmodSync, utimesSync, truncateSync, accessSync, openSync, closeSync, readSync, writeSync, fsyncSync, read,
  fdatasyncSync, fchmodSync, ftruncateSync, fchownSync,
}

const realpathNative = (p: PathLike): string => realpathSync(p)
Object.assign(realpathSync, { native: realpathNative })
Object.assign(promises.realpath, { native: async (p: PathLike): Promise<string> => realpathSync(p) })

export default fsDefault
export { promises }
export type { PathLike }
export { dirnameOf }
