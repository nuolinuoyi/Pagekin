// node:crypto / node:os / node:util / node:module / node:url 等内置模块的浏览器实现
import { Buffer } from 'buffer'
import { md5 as nobleMd5, sha1 as nobleSha1 } from '@noble/hashes/legacy'
import { sha256 as nobleSha256, sha512 as nobleSha512 } from '@noble/hashes/sha2'
import { hmac as nobleHmac } from '@noble/hashes/hmac'
import { scrypt as nobleScrypt } from '@noble/hashes/scrypt'
import { deflateSync as fflateDeflateSync, gunzipSync as fflateGunzipSync, gzipSync as fflateGzipSync, inflateSync as fflateInflateSync, unzlibSync as fflateUnzlibSync, zlibSync as fflateZlibSync } from 'fflate'
import * as pathModule from './path'

type HashFn = (data: Uint8Array) => Uint8Array

function hashFn(algorithm: string): HashFn {
  const key = algorithm.toLowerCase().replace(/-/g, '')
  if (key === 'md5') return nobleMd5
  if (key === 'sha1') return nobleSha1
  if (key === 'sha256') return nobleSha256
  if (key === 'sha512') return nobleSha512
  throw new Error(`不支持的哈希算法: ${algorithm}`)
}

class Hash {
  private readonly mFn: HashFn
  private mChunks: Uint8Array[] = []

  constructor(algorithm: string) {
    this.mFn = hashFn(algorithm)
  }

  update(data: string | Uint8Array, encoding?: BufferEncoding): this {
    this.mChunks.push(typeof data === 'string' ? new Uint8Array(Buffer.from(data, encoding ?? 'utf8')) : new Uint8Array(data))
    return this
  }

  digest(encoding?: BufferEncoding | 'buffer'): unknown {
    const total = this.mChunks.reduce((sum, chunk) => sum + chunk.length, 0)
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of this.mChunks) { merged.set(chunk, offset); offset += chunk.length }
    const result = this.mFn(merged)
    if (encoding && encoding !== 'buffer') return Buffer.from(result).toString(encoding)
    return Buffer.from(result)
  }

  copy(): Hash {
    const clone = new Hash('sha256')
    const target = clone as unknown as { mFn: HashFn; mChunks: Uint8Array[] }
    target.mFn = this.mFn
    target.mChunks = [...this.mChunks]
    return clone
  }
}

class Hmac {
  private readonly mFn: HashFn
  private readonly mKey: Uint8Array
  private mChunks: Uint8Array[] = []

  constructor(algorithm: string, key: string | Uint8Array) {
    this.mFn = hashFn(algorithm)
    this.mKey = typeof key === 'string' ? new Uint8Array(Buffer.from(key)) : new Uint8Array(key)
  }

  update(data: string | Uint8Array, encoding?: BufferEncoding): this {
    this.mChunks.push(typeof data === 'string' ? new Uint8Array(Buffer.from(data, encoding ?? 'utf8')) : new Uint8Array(data))
    return this
  }

  digest(encoding?: BufferEncoding | 'buffer'): unknown {
    const total = this.mChunks.reduce((sum, chunk) => sum + chunk.length, 0)
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of this.mChunks) { merged.set(chunk, offset); offset += chunk.length }
    const result = nobleHmac(this.mFn, this.mKey, merged)
    if (encoding && encoding !== 'buffer') return Buffer.from(result).toString(encoding)
    return Buffer.from(result)
  }
}

function toBytes(data: string | Uint8Array, encoding?: BufferEncoding): Uint8Array {
  return typeof data === 'string' ? new Uint8Array(Buffer.from(data, encoding ?? 'utf8')) : new Uint8Array(data)
}

export const cryptoShim = {
  /** 与 Node 默认一致：N=16384、r=8、p=1、maxmem=32MB；上游用它给 API Key 做持久化的超时标记哈希 */
  scryptSync: (
    password: string | Uint8Array,
    salt: string | Uint8Array,
    keylen: number,
    options?: { N?: number; r?: number; p?: number; maxmem?: number },
  ): Buffer => Buffer.from(nobleScrypt(toBytes(password), toBytes(salt), {
    N: options?.N ?? 16384,
    r: options?.r ?? 8,
    p: options?.p ?? 1,
    dkLen: keylen,
    maxmem: options?.maxmem ?? 32 * 1024 * 1024,
  })),
  createHash: (algorithm: string): Hash => new Hash(algorithm),
  createHmac: (algorithm: string, key: string | Uint8Array): Hmac => new Hmac(algorithm, key),
  randomUUID: (): string => {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  },
  randomBytes: (size: number): Buffer => {
    const bytes = new Uint8Array(size)
    crypto.getRandomValues(bytes)
    return Buffer.from(bytes)
  },
  randomFillSync: (buffer: Uint8Array): Uint8Array => {
    crypto.getRandomValues(buffer)
    return buffer
  },
  randomInt: (min: number, max?: number): number => {
    const low = max === undefined ? 0 : min
    const high = max === undefined ? min : max
    return Math.floor(Math.random() * (high - low)) + low
  },
  timingSafeEqual: (a: Uint8Array, b: Uint8Array): boolean => {
    if (a.length !== b.length) return false
    let diff = 0
    for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i]
    return diff === 0
  },
  createCipheriv: (): never => { throw new Error('AES_CIPHER_NOT_SUPPORTED_ON_ANDROID') },
  createDecipheriv: (): never => { throw new Error('AES_CIPHER_NOT_SUPPORTED_ON_ANDROID') },
  subtle: globalThis.crypto?.subtle,
  webcrypto: globalThis.crypto,
  getRandomValues: (buffer: Uint8Array): Uint8Array => crypto.getRandomValues(buffer),
  randomBytesHex: (size: number): string => {
    const bytes = new Uint8Array(size)
    crypto.getRandomValues(bytes)
    return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
  },
}

export const osShim = {
  EOL: '\n',
  homedir: (): string => '/home/pagekin',
  tmpdir: (): string => '/tmp',
  platform: (): string => 'android',
  type: (): string => 'Android',
  release: (): string => '15',
  version: (): string => 'Android 15',
  arch: (): string => 'arm64',
  hostname: (): string => 'pagekin-android',
  cpus: (): Array<Record<string, unknown>> => [{ model: 'Android ARM64', speed: 2000 }],
  totalmem: (): number => 6 * 1024 * 1024 * 1024,
  freemem: (): number => 2 * 1024 * 1024 * 1024,
  endianness: (): string => 'LE',
  networkInterfaces: (): Record<string, unknown> => ({}),
  userInfo: (): Record<string, unknown> => ({ username: 'pagekin', homedir: '/home/pagekin', uid: 10000, gid: 10000 }),
}

function inspect(value: unknown, options?: { depth?: number } | undefined): string {
  const depthLimit = options?.depth ?? 2
  const seen = new WeakSet<object>()
  const walk = (input: unknown, depth: number): string => {
    if (input === null) return 'null'
    if (input === undefined) return 'undefined'
    if (typeof input === 'string') return `'${input}'`
    if (typeof input === 'number' || typeof input === 'boolean' || typeof input === 'bigint') return String(input)
    if (typeof input === 'function') return `[Function ${input.name || 'anonymous'}]`
    if (input instanceof Uint8Array) return `Uint8Array(${input.length})`
    if (input instanceof Error) return input.stack ?? `${input.name}: ${input.message}`
    if (typeof input === 'object') {
      if (seen.has(input as object)) return '[Circular]'
      seen.add(input as object)
      if (depth > depthLimit) return Array.isArray(input) ? '[Array]' : '[Object]'
      if (Array.isArray(input)) return `[ ${input.map(item => walk(item, depth + 1)).join(', ')} ]`
      const entries = Object.entries(input as Record<string, unknown>)
        .map(([key, val]) => `${key}: ${walk(val, depth + 1)}`)
      return `{ ${entries.join(', ')} }`
    }
    return String(input)
  }
  return walk(value, 0)
}

function promisify(fn: unknown): unknown {
  if (typeof fn !== 'function') return fn
  const wrapped = (...args: unknown[]): Promise<unknown> => new Promise((resolve, reject) => {
    const callback = (error: unknown, ...results: unknown[]): void => {
      if (error) reject(error)
      else resolve(results.length > 1 ? results : results[0])
    }
    try {
      ;(fn as (...inner: unknown[]) => void)(...args, callback)
    } catch (error) {
      reject(error)
    }
  })
  return wrapped
}

type SeenPairs = WeakMap<object, Set<object>>

function ownPropertyKeys(value: object): (string | symbol)[] {
  const keys: (string | symbol)[] = Object.keys(value)
  for (const symbol of Object.getOwnPropertySymbols(value)) {
    if (Object.prototype.propertyIsEnumerable.call(value, symbol)) keys.push(symbol)
  }
  return keys
}

function sameOwnProperties(a: object, b: object, seen: SeenPairs): boolean {
  const keysA = ownPropertyKeys(a)
  if (keysA.length !== ownPropertyKeys(b).length) return false
  const recordA = a as Record<string | symbol, unknown>
  const recordB = b as Record<string | symbol, unknown>
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (!deepStrictEqualValue(recordA[key], recordB[key], seen)) return false
  }
  return true
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false
  }
  return true
}

function viewBytes(view: ArrayBufferView): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
}

function deepStrictEqualValue(a: unknown, b: unknown, seen: SeenPairs): boolean {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b)
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false
  const known = seen.get(a)
  if (known?.has(b)) return true
  if (known) known.add(b)
  else seen.set(a, new Set([b]))

  const tag = Object.prototype.toString.call(a)
  if (tag === '[object Date]') {
    const timeA = (a as Date).getTime(), timeB = (b as Date).getTime()
    return (timeA === timeB || (Number.isNaN(timeA) && Number.isNaN(timeB))) && sameOwnProperties(a, b, seen)
  }
  if (tag === '[object RegExp]') {
    return (a as RegExp).source === (b as RegExp).source && (a as RegExp).flags === (b as RegExp).flags
      && (a as RegExp).lastIndex === (b as RegExp).lastIndex && sameOwnProperties(a, b, seen)
  }
  if (tag === '[object Number]' || tag === '[object String]' || tag === '[object Boolean]' || tag === '[object Symbol]' || tag === '[object BigInt]') {
    return deepStrictEqualValue((a as { valueOf(): unknown }).valueOf(), (b as { valueOf(): unknown }).valueOf(), seen)
      && sameOwnProperties(a, b, seen)
  }
  if (tag === '[object ArrayBuffer]') {
    return bytesEqual(new Uint8Array(a as ArrayBuffer), new Uint8Array(b as ArrayBuffer))
  }
  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
    return bytesEqual(viewBytes(a), viewBytes(b)) && sameOwnProperties(a, b, seen)
  }
  if (a instanceof Set && b instanceof Set) {
    if (a.size !== b.size) return false
    const listB = [...b]
    const used = listB.map(() => false)
    for (const item of a) {
      let matched = false
      for (let index = 0; index < listB.length; index += 1) {
        if (used[index]) continue
        if (deepStrictEqualValue(item, listB[index], seen)) { used[index] = true; matched = true; break }
      }
      if (!matched) return false
    }
    return sameOwnProperties(a, b, seen)
  }
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false
    const entriesB = [...b.entries()]
    const used = entriesB.map(() => false)
    for (const [keyA, valueA] of a) {
      let matched = false
      for (let index = 0; index < entriesB.length; index += 1) {
        if (used[index]) continue
        if (deepStrictEqualValue(keyA, entriesB[index][0], seen) && deepStrictEqualValue(valueA, entriesB[index][1], seen)) {
          used[index] = true
          matched = true
          break
        }
      }
      if (!matched) return false
    }
    return sameOwnProperties(a, b, seen)
  }
  if (tag === '[object Error]') {
    const errorA = a as Error, errorB = b as Error
    if (errorA.name !== errorB.name || errorA.message !== errorB.message) return false
    return sameOwnProperties(a, b, seen)
  }
  if (Array.isArray(a) && Array.isArray(b)) return sameOwnProperties(a, b, seen)
  return sameOwnProperties(a, b, seen)
}

/** 与 Node util.isDeepStrictEqual 语义一致：忽略对象键顺序、比较原型与值、处理循环引用 */
function isDeepStrictEqualImpl(a: unknown, b: unknown): boolean {
  try {
    return deepStrictEqualValue(a, b, new WeakMap())
  } catch {
    return false
  }
}

export const utilShim = {
  inspect,
  format: (formatString: string, ...args: unknown[]): string => {
    let index = 0
    return String(formatString).replace(/%[sdjif%]/g, token => {
      if (token === '%%') return '%'
      if (index >= args.length) return token
      const value = args[index++]
      if (token === '%s') return String(value)
      if (token === '%j') return JSON.stringify(value)
      if (token === '%d' || token === '%i') return String(Number(value))
      if (token === '%f') return String(Number(value))
      return inspect(value)
    }) + (index < args.length ? ` ${args.slice(index).map(item => inspect(item)).join(' ')}` : '')
  },
  promisify,
  inherits: (constructor: { prototype: object }, superConstructor: { prototype: object }): void => {
    Object.setPrototypeOf(constructor.prototype, superConstructor.prototype)
  },
  deprecate: (fn: unknown): unknown => fn,
  isDeepStrictEqual: (a: unknown, b: unknown): boolean => isDeepStrictEqualImpl(a, b),
  types: {
    isDate: (value: unknown): boolean => value instanceof Date,
    isUint8Array: (value: unknown): boolean => value instanceof Uint8Array,
    isMap: (value: unknown): boolean => value instanceof Map,
    isSet: (value: unknown): boolean => value instanceof Set,
    isRegExp: (value: unknown): boolean => value instanceof RegExp,
    isNativeError: (value: unknown): boolean => value instanceof Error,
    isPromise: (value: unknown): boolean => value instanceof Promise,
    isArrayBuffer: (value: unknown): boolean => value instanceof ArrayBuffer,
  },
  TextEncoder: globalThis.TextEncoder,
  TextDecoder: globalThis.TextDecoder,
  parseArgs: (): Record<string, unknown> => ({ values: {}, positionals: [] }),
}

const mRequireRegistry = new Map<string, unknown>()

/** 注册 createRequire 可解析的模块表 */
export function registerRequireModule(id: string, moduleValue: unknown): void {
  mRequireRegistry.set(id, moduleValue)
}

export function createRequireShim(): (id: string) => unknown {
  const requireFn = (id: string): unknown => {
    if (mRequireRegistry.has(id)) return mRequireRegistry.get(id)
    throw new Error(`MODULE_NOT_FOUND: ${id}`)
  }
  ;(requireFn as unknown as { resolve: (id: string) => string }).resolve = (id: string): string => id
  ;(requireFn as unknown as { cache: Record<string, unknown> }).cache = {}
  return requireFn
}

export const moduleShim = {
  createRequire: (): ((id: string) => unknown) => createRequireShim(),
  builtinModules: ['fs', 'path', 'crypto', 'os', 'util', 'module', 'url', 'events', 'stream'],
  default: { createRequire: (): ((id: string) => unknown) => createRequireShim() },
}

function fileURLToPath(url: string | URL): string {
  const text = url instanceof URL ? url.href : String(url)
  if (!text.startsWith('file://')) return text
  const withoutScheme = text.slice('file://'.length)
  const slashIndex = withoutScheme.indexOf('/')
  return decodeURIComponent(slashIndex >= 0 ? withoutScheme.slice(slashIndex) : '/')
}

function pathToFileURL(filePath: string): URL {
  const normalized = filePath.startsWith('/') ? filePath : `/${filePath}`
  return new URL(`file://${encodeURI(normalized)}`)
}

export const urlShim = { fileURLToPath, pathToFileURL, URL: globalThis.URL, URLSearchParams: globalThis.URLSearchParams }

export const timersPromises = {
  setTimeout: (delay: number, value?: unknown): Promise<unknown> => new Promise(resolve => setTimeout(() => resolve(value), delay)),
  setInterval: (): never => { throw new Error('setInterval 未在 Android 运行时实现') },
  immediate: (value?: unknown): Promise<unknown> => Promise.resolve(value),
  scheduler: { wait: (delay: number): Promise<void> => new Promise(resolve => setTimeout(resolve, delay)), yield: (): Promise<void> => Promise.resolve() },
}

export class SimpleEventEmitter {
  private readonly mListeners = new Map<string, Array<(...args: unknown[]) => void>>()

  on(event: string, listener: (...args: unknown[]) => void): this {
    const list = this.mListeners.get(event) ?? []
    list.push(listener)
    this.mListeners.set(event, list)
    return this
  }

  addListener(event: string, listener: (...args: unknown[]) => void): this { return this.on(event, listener) }

  once(event: string, listener: (...args: unknown[]) => void): this {
    const wrapper = (...args: unknown[]): void => { this.off(event, wrapper); listener(...args) }
    return this.on(event, wrapper)
  }

  off(event: string, listener: (...args: unknown[]) => void): this {
    const list = this.mListeners.get(event) ?? []
    this.mListeners.set(event, list.filter(item => item !== listener))
    return this
  }

  removeListener(event: string, listener: (...args: unknown[]) => void): this { return this.off(event, listener) }

  removeAllListeners(event?: string): this {
    if (event === undefined) this.mListeners.clear()
    else this.mListeners.delete(event)
    return this
  }

  emit(event: string, ...args: unknown[]): boolean {
    const list = this.mListeners.get(event)
    if (!list || list.length === 0) return false
    for (const listener of [...list]) listener(...args)
    return true
  }

  listeners(event: string): Array<(...args: unknown[]) => void> { return [...(this.mListeners.get(event) ?? [])] }
  listenerCount(event: string): number { return (this.mListeners.get(event) ?? []).length }
  setMaxListeners(): this { return this }
  getMaxListeners(): number { return 10 }
  eventNames(): string[] { return [...this.mListeners.keys()] }
}

export const eventsShim = { EventEmitter: SimpleEventEmitter, default: SimpleEventEmitter }

let mCrcTable: Uint32Array | undefined

function crc32(data: Uint8Array, initial = 0): number {
  if (!mCrcTable) {
    mCrcTable = new Uint32Array(256)
    for (let index = 0; index < 256; index += 1) {
      let value = index
      for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
      mCrcTable[index] = value >>> 0
    }
  }
  let crc = (initial ^ 0xffffffff) >>> 0
  for (const byte of data) crc = (crc >>> 8) ^ mCrcTable[(crc ^ byte) & 0xff]
  return (crc ^ 0xffffffff) >>> 0
}

// 用 fflate 替换原来的直通桩：zip 导入（Skill / 项目存档）与 EPUB/DOCX 解析依赖真实的解压和 CRC 校验
export const zlibShim = {
  gunzipSync: (data: Uint8Array): Uint8Array => fflateGunzipSync(data),
  gzipSync: (data: Uint8Array): Uint8Array => fflateGzipSync(data),
  inflateSync: (data: Uint8Array): Uint8Array => fflateUnzlibSync(data),
  deflateSync: (data: Uint8Array): Uint8Array => fflateZlibSync(data),
  inflateRawSync: (data: Uint8Array, options?: { maxOutputLength?: number }): Uint8Array => {
    const output = fflateInflateSync(data)
    if (options?.maxOutputLength !== undefined && output.length > options.maxOutputLength) {
      throw new RangeError('ERR_BUFFER_TOO_LARGE')
    }
    return output
  },
  deflateRawSync: (data: Uint8Array): Uint8Array => fflateDeflateSync(data),
  crc32,
}

export const workerThreadsShim = {
  isMainThread: true,
  parentPort: null,
  workerData: undefined,
  Worker: class Worker {
    constructor() { throw new Error('WORKER_THREADS_NOT_SUPPORTED_ON_ANDROID') }
  },
  MessageChannel: class MessageChannel {
    port1 = new SimpleEventEmitter() as unknown
    port2 = new SimpleEventEmitter() as unknown
  },
  MessagePort: SimpleEventEmitter,
}

export const childProcessShim = {
  execFile: (...args: unknown[]): never => { throw new Error(`CHILD_PROCESS_NOT_SUPPORTED_ON_ANDROID: ${String(args[0])}`) },
  execFileSync: (...args: unknown[]): never => { throw new Error(`CHILD_PROCESS_NOT_SUPPORTED_ON_ANDROID: ${String(args[0])}`) },
  execSync: (): never => { throw new Error('CHILD_PROCESS_NOT_SUPPORTED_ON_ANDROID') },
  spawn: (...args: unknown[]): never => { throw new Error(`CHILD_PROCESS_NOT_SUPPORTED_ON_ANDROID: ${String(args[0])}`) },
  spawnSync: (): { error: Error; status: number; stdout: Buffer; stderr: Buffer } => ({
    error: new Error('CHILD_PROCESS_NOT_SUPPORTED_ON_ANDROID'), status: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0),
  }),
}

const mUnsupported = (name: string) => (): never => { throw new Error(`${name}_NOT_SUPPORTED_ON_ANDROID`) }

export const netShim = {
  createServer: mUnsupported('NET_SERVER'),
  createConnection: mUnsupported('NET_CONNECTION'),
  connect: mUnsupported('NET_CONNECT'),
  isIP: (): number => 0,
  isIPv4: (): boolean => false,
  isIPv6: (): boolean => false,
  Socket: SimpleEventEmitter,
}

export const httpShim = {
  createServer: mUnsupported('HTTP_SERVER'),
  request: mUnsupported('HTTP_REQUEST'),
  get: mUnsupported('HTTP_GET'),
  Agent: class Agent {},
  STATUS_CODES: {},
}

export const streamShim = {
  Readable: class Readable extends SimpleEventEmitter {
    destroyed = false
    private mSource: AsyncIterator<unknown> | null = null

    constructor(source?: AsyncIterable<unknown>) {
      super()
      if (source) this.mSource = source[Symbol.asyncIterator]()
    }

    static from(source: AsyncIterable<unknown>): Readable {
      return new Readable(source)
    }

    push(): boolean { return true }
    destroy(): void { this.destroyed = true }
    pipe(dest: unknown): unknown { return dest }

    async *[Symbol.asyncIterator](): AsyncGenerator<unknown> {
      if (!this.mSource) return
      while (!this.destroyed) {
        const step = await this.mSource.next()
        if (step.done) return
        yield step.value
      }
    }
  },
  Writable: class Writable extends SimpleEventEmitter {
    destroyed = false
    end(): void {}
    write(): boolean { return true }
    destroy(): void { this.destroyed = true }
  },
  Transform: class Transform extends SimpleEventEmitter {
    pipe(dest: unknown): unknown { return dest }
    end(): void {}
    write(): boolean { return true }
  },
  PassThrough: class PassThrough extends SimpleEventEmitter {
    pipe(dest: unknown): unknown { return dest }
    end(): void {}
    write(): boolean { return true }
  },
  Duplex: class Duplex extends SimpleEventEmitter {
    pipe(dest: unknown): unknown { return dest }
  },
  finished: (_stream: unknown, callback: () => void): void => callback(),
  pipeline: (...args: unknown[]): unknown => args[args.length - 1],
  Stream: SimpleEventEmitter,
  defaults: { highWaterMark: 16384 },
}

export const asyncHooksShim = {
  AsyncLocalStorage: class AsyncLocalStorage<T> {
    private mStore: T | undefined
    getStore(): T | undefined { return this.mStore }
    run<R>(store: T, callback: () => R): R { this.mStore = store; return callback() }
    enterWith(store: T): void { this.mStore = store }
    disable(): void { this.mStore = undefined }
  },
}

export const assertShim = Object.assign(
  (value: unknown, message?: string): void => { if (!value) throw new Error(message ?? 'Assertion failed') },
  {
    ok: (value: unknown, message?: string): void => { if (!value) throw new Error(message ?? 'Assertion failed') },
    equal: (a: unknown, b: unknown, message?: string): void => { if (a !== b) throw new Error(message ?? `断言失败 ${String(a)} !== ${String(b)}`) },
    strictEqual: (a: unknown, b: unknown, message?: string): void => { if (a !== b) throw new Error(message ?? `断言失败 ${String(a)} !== ${String(b)}`) },
    deepEqual: (a: unknown, b: unknown): void => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('断言失败 deepEqual') },
    deepStrictEqual: (a: unknown, b: unknown): void => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('断言失败 deepStrictEqual') },
    throws: (fn: () => void): void => { fn() },
    rejects: async (fn: () => Promise<unknown>): Promise<void> => { await fn() },
  },
)

export const perfHooksShim = {
  performance: globalThis.performance,
  now: (): number => globalThis.performance?.now?.() ?? Date.now(),
}

export const vmShim = { runInNewContext: mUnsupported('VM'), createContext: (): Record<string, unknown> => ({}) }

export const pathShim = pathModule
