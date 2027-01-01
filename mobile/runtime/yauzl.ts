// 安卓端 yauzl 兼容实现：在 WebView 里解析 ZIP（项目归档 .ainovel / EPUB / DOCX）
// 只依赖 fflate 的 inflateRawSync 与纯 JS 缓冲区解析，接口对齐 yauzl 里实际用到的部分
import { Buffer } from 'buffer'
import { inflateSync as inflateRaw } from 'fflate'
import { SimpleEventEmitter } from './node-shims'

const SIG_LOCAL_HEADER = 0x04034b50
const SIG_CENTRAL_HEADER = 0x02014b50
const SIG_EOCD = 0x06054b50
const SIG_EOCD64 = 0x06064b50
const SIG_EOCD64_LOCATOR = 0x07064b50
const ZIP64_EXTRA_ID = 0x0001
const MAX_UINT16 = 0xffff
const MAX_UINT32 = 0xffffffff
const CHUNK_SIZE = 64 * 1024

function readUInt64LE(buffer: Buffer, offset: number): number {
  const low = buffer.readUInt32LE(offset)
  const high = buffer.readUInt32LE(offset + 4)
  const value = high * 0x100000000 + low
  if (!Number.isSafeInteger(value)) throw new Error('ZIP64 value out of range')
  return value
}

interface RawExtraField {
  id: number
  data: Buffer
}

function parseExtraFields(buffer: Buffer): RawExtraField[] {
  const fields: RawExtraField[] = []
  let offset = 0
  while (offset + 4 <= buffer.length) {
    const id = buffer.readUInt16LE(offset)
    const size = buffer.readUInt16LE(offset + 2)
    const start = offset + 4
    const end = start + size
    if (end > buffer.length) throw new Error('invalid extra field')
    fields.push({ id, data: Buffer.from(buffer.subarray(start, end)) })
    offset = end
  }
  if (offset !== buffer.length) throw new Error('invalid extra field')
  return fields
}

function decodeEntryName(bytes: Buffer, flags: number, decodeStrings: boolean): string | Buffer {
  if (!decodeStrings) return Buffer.from(bytes)
  if ((flags & 0x0800) !== 0) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new Error('invalid UTF-8 file name')
    }
  }
  // 未标记 UTF-8 时按 latin1 近似处理（中文 zip 通常带 0x800 标志）
  return bytes.toString('latin1')
}

function decodeComment(bytes: Buffer, decodeStrings: boolean): string | Buffer {
  if (!decodeStrings) return Buffer.from(bytes)
  return new TextDecoder('utf-8').decode(bytes)
}

export class Entry {
  versionMadeBy = 0
  versionNeededToExtract = 0
  generalPurposeBitFlag = 0
  compressionMethod = 0
  lastModFileTime = 0
  lastModFileDate = 0
  crc32 = 0
  compressedSize = 0
  uncompressedSize = 0
  fileName: string | Buffer = ''
  extraFields: RawExtraField[] = []
  fileComment: string | Buffer = ''
  diskNumberStart = 0
  internalFileAttributes = 0
  externalFileAttributes = 0
  relativeOffsetOfLocalHeader = 0

  isEncrypted(): boolean { return (this.generalPurposeBitFlag & 0x0001) !== 0 }
  isCompressed(): boolean { return this.compressionMethod !== 0 }
  getLastModDate(): Date {
    const time = this.lastModFileTime
    const date = this.lastModFileDate
    return new Date(
      ((date >> 9) & 0x7f) + 1980,
      ((date >> 5) & 0x0f) - 1,
      date & 0x1f,
      (time >> 11) & 0x1f,
      (time >> 5) & 0x3f,
      (time & 0x1f) * 2,
    )
  }
}

function findEndOfCentralDirectory(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 22 - MAX_UINT16)
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== SIG_EOCD) continue
    const commentLength = buffer.readUInt16LE(offset + 20)
    if (offset + 22 + commentLength <= buffer.length) return offset
  }
  throw new Error('End of central directory record not found')
}

interface DirectoryInfo {
  entryCount: number
  centralDirectorySize: number
  centralDirectoryOffset: number
}

function readDirectoryInfo(buffer: Buffer, eocdOffset: number): DirectoryInfo {
  let entryCount = buffer.readUInt16LE(eocdOffset + 10)
  let centralDirectorySize = buffer.readUInt32LE(eocdOffset + 12)
  let centralDirectoryOffset = buffer.readUInt32LE(eocdOffset + 16)
  if (entryCount === MAX_UINT16 || centralDirectorySize === MAX_UINT32 || centralDirectoryOffset === MAX_UINT32) {
    const locatorOffset = eocdOffset - 20
    if (locatorOffset < 0 || buffer.readUInt32LE(locatorOffset) !== SIG_EOCD64_LOCATOR) {
      throw new Error('ZIP64 end of central directory locator not found')
    }
    const eocd64Offset = readUInt64LE(buffer, locatorOffset + 8)
    if (eocd64Offset + 56 > buffer.length || buffer.readUInt32LE(eocd64Offset) !== SIG_EOCD64) {
      throw new Error('ZIP64 end of central directory record not found')
    }
    entryCount = readUInt64LE(buffer, eocd64Offset + 32)
    centralDirectorySize = readUInt64LE(buffer, eocd64Offset + 40)
    centralDirectoryOffset = readUInt64LE(buffer, eocd64Offset + 48)
  }
  return { entryCount, centralDirectorySize, centralDirectoryOffset }
}

function parseArchive(buffer: Buffer, decodeStrings: boolean): { entries: Entry[]; comment: string | Buffer } {
  if (buffer.length < 22) throw new Error('file too short to be a ZIP archive')
  const eocdOffset = findEndOfCentralDirectory(buffer)
  const { entryCount, centralDirectorySize, centralDirectoryOffset } = readDirectoryInfo(buffer, eocdOffset)
  if (centralDirectoryOffset + centralDirectorySize > buffer.length) throw new Error('central directory out of bounds')
  const commentLength = buffer.readUInt16LE(eocdOffset + 20)
  const comment = decodeComment(buffer.subarray(eocdOffset + 22, eocdOffset + 22 + commentLength), decodeStrings)

  const entries: Entry[] = []
  let offset = centralDirectoryOffset
  const centralEnd = centralDirectoryOffset + centralDirectorySize
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > centralEnd || buffer.readUInt32LE(offset) !== SIG_CENTRAL_HEADER) {
      throw new Error('invalid central directory entry')
    }
    const entry = new Entry()
    entry.versionMadeBy = buffer.readUInt16LE(offset + 4)
    entry.versionNeededToExtract = buffer.readUInt16LE(offset + 6)
    entry.generalPurposeBitFlag = buffer.readUInt16LE(offset + 8)
    entry.compressionMethod = buffer.readUInt16LE(offset + 10)
    entry.lastModFileTime = buffer.readUInt16LE(offset + 12)
    entry.lastModFileDate = buffer.readUInt16LE(offset + 14)
    entry.crc32 = buffer.readUInt32LE(offset + 16) >>> 0
    entry.compressedSize = buffer.readUInt32LE(offset + 20)
    entry.uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const entryCommentLength = buffer.readUInt16LE(offset + 32)
    entry.diskNumberStart = buffer.readUInt16LE(offset + 34)
    entry.internalFileAttributes = buffer.readUInt16LE(offset + 36)
    entry.externalFileAttributes = buffer.readUInt32LE(offset + 38) >>> 0
    entry.relativeOffsetOfLocalHeader = buffer.readUInt32LE(offset + 42)
    const nameStart = offset + 46
    const extraStart = nameStart + nameLength
    const commentStart = extraStart + extraLength
    const nextOffset = commentStart + entryCommentLength
    if (nextOffset > centralEnd) throw new Error('central directory entry out of bounds')
    const nameBytes = buffer.subarray(nameStart, extraStart)
    const extraBytes = buffer.subarray(extraStart, commentStart)
    const entryCommentBytes = buffer.subarray(commentStart, nextOffset)
    offset = nextOffset

    entry.fileName = decodeEntryName(nameBytes, entry.generalPurposeBitFlag, decodeStrings)
    entry.fileComment = decodeComment(entryCommentBytes, decodeStrings)
    entry.extraFields = parseExtraFields(extraBytes)

    // ZIP64 扩展字段：按需补齐 32 位溢出的大小与偏移
    if (
      entry.uncompressedSize === MAX_UINT32
      || entry.compressedSize === MAX_UINT32
      || entry.relativeOffsetOfLocalHeader === MAX_UINT32
      || entry.diskNumberStart === MAX_UINT16
    ) {
      const zip64 = entry.extraFields.find(field => field.id === ZIP64_EXTRA_ID)
      if (!zip64) throw new Error('ZIP64 extra field missing')
      let cursor = 0
      const take = (): number => {
        if (cursor + 8 > zip64.data.length) throw new Error('ZIP64 extra field too short')
        const value = readUInt64LE(zip64.data, cursor)
        cursor += 8
        return value
      }
      if (entry.uncompressedSize === MAX_UINT32) entry.uncompressedSize = take()
      if (entry.compressedSize === MAX_UINT32) entry.compressedSize = take()
      if (entry.relativeOffsetOfLocalHeader === MAX_UINT32) entry.relativeOffsetOfLocalHeader = take()
      if (entry.diskNumberStart === MAX_UINT16) {
        if (cursor + 4 > zip64.data.length) throw new Error('ZIP64 extra field too short')
        entry.diskNumberStart = zip64.data.readUInt32LE(cursor)
      }
    }
    entries.push(entry)
  }
  return { entries, comment }
}

/** 读取条目解压后的字节（stored / deflate） */
function extractEntryData(buffer: Buffer, entry: Entry, validateEntrySizes: boolean): Buffer {
  if (entry.isEncrypted()) throw new Error('entry is encrypted')
  const localOffset = entry.relativeOffsetOfLocalHeader
  if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== SIG_LOCAL_HEADER) {
    throw new Error('invalid local file header')
  }
  const nameLength = buffer.readUInt16LE(localOffset + 26)
  const extraLength = buffer.readUInt16LE(localOffset + 28)
  const dataStart = localOffset + 30 + nameLength + extraLength
  const dataEnd = dataStart + entry.compressedSize
  if (dataEnd > buffer.length) throw new Error('entry data out of bounds')
  const compressed = buffer.subarray(dataStart, dataEnd)
  let data: Buffer
  if (entry.compressionMethod === 0) {
    data = Buffer.from(compressed)
  } else if (entry.compressionMethod === 8) {
    try {
      data = Buffer.from(inflateRaw(compressed))
    } catch {
      throw new Error('failed to inflate entry')
    }
  } else {
    throw new Error(`unsupported compression method ${entry.compressionMethod}`)
  }
  if (validateEntrySizes && data.length !== entry.uncompressedSize) {
    throw new Error('entry size mismatch')
  }
  return data
}

/** 供调用方消费的只读流：同时支持 on('data')/on('end') 与 for await */
class EntryReadable extends SimpleEventEmitter {
  destroyed = false
  private mQueue: Buffer[] = []
  private mEnded = false
  private mWaiters: Array<{
    resolve: (result: { value: Buffer | undefined; done: boolean }) => void
  }> = []

  constructor(private readonly mData: Buffer) {
    super()
    setTimeout(() => this.mStart(), 0)
  }

  private mStart(): void {
    if (this.destroyed) return
    for (let offset = 0; offset < this.mData.length; offset += CHUNK_SIZE) {
      if (this.destroyed) return
      const chunk = this.mData.subarray(offset, Math.min(offset + CHUNK_SIZE, this.mData.length))
      this.mDeliver(chunk)
    }
    this.mEnded = true
    this.emit('end')
    this.mDrain()
  }

  private mDeliver(chunk: Buffer): void {
    if (this.listenerCount('data') > 0) this.emit('data', chunk)
    else this.mQueue.push(chunk)
    this.mDrain()
  }

  private mDrain(): void {
    while (this.mWaiters.length > 0) {
      const waiter = this.mWaiters[0]!
      if (this.mQueue.length > 0) {
        this.mWaiters.shift()
        waiter.resolve({ value: this.mQueue.shift()!, done: false })
      } else if (this.mEnded) {
        this.mWaiters.shift()
        waiter.resolve({ value: undefined, done: true })
      } else {
        break
      }
    }
  }

  next(): Promise<{ value: Buffer | undefined; done: boolean }> {
    if (this.mQueue.length > 0) return Promise.resolve({ value: this.mQueue.shift()!, done: false })
    if (this.mEnded) return Promise.resolve({ value: undefined, done: true })
    return new Promise(resolve => { this.mWaiters.push({ resolve }) })
  }

  [Symbol.asyncIterator](): { next: () => Promise<{ value: Buffer | undefined; done: boolean }> } {
    return { next: () => this.next() }
  }

  push(): boolean { return true }

  destroy(): void {
    this.destroyed = true
    this.mEnded = true
    this.mQueue = []
    this.mDrain()
  }

  pipe(destination: unknown): unknown { return destination }
}

export class RandomAccessReader {
  _readStreamForRange(_start: number, _end: number): unknown {
    throw new Error('not implemented')
  }

  read(_buffer: Buffer, _offset: number, _length: number, _position: number, callback: (error: Error | null, bytesRead: number) => void): void {
    callback(new Error('not implemented'), 0)
  }

  close(callback?: (error: Error | null) => void): void { callback?.(null) }
}

export interface ZipFileOptions {
  lazyEntries?: boolean
  decodeStrings?: boolean
  validateEntrySizes?: boolean
  strictFileNames?: boolean
  autoClose?: boolean
}

export class ZipFile extends SimpleEventEmitter {
  readonly entryCount: number
  readonly comment: string | Buffer
  private readonly mBuffer: Buffer
  private readonly mEntries: Entry[]
  private readonly mLazy: boolean
  private readonly mValidateEntrySizes: boolean
  private readonly mAutoClose: boolean
  private readonly mReader: RandomAccessReader | null
  private mCursor = 0
  private mClosed = false
  private mEnded = false

  constructor(
    buffer: Buffer,
    entries: Entry[],
    comment: string | Buffer,
    options: ZipFileOptions,
    reader: RandomAccessReader | null,
  ) {
    super()
    this.mBuffer = buffer
    this.mEntries = entries
    this.comment = comment
    this.entryCount = entries.length
    this.mLazy = Boolean(options.lazyEntries)
    this.mValidateEntrySizes = options.validateEntrySizes !== false
    this.mAutoClose = options.autoClose !== false
    this.mReader = reader
    if (!this.mLazy) setTimeout(() => this.mPumpAll(), 0)
  }

  private mPumpAll(): void {
    if (this.mClosed) return
    while (!this.mClosed && this.mCursor < this.mEntries.length) {
      const entry = this.mEntries[this.mCursor++]
      this.emit('entry', entry)
    }
    if (!this.mClosed) this.mFinish()
  }

  readEntry(): void {
    if (this.mClosed) return
    if (this.mLazy) {
      if (this.mCursor >= this.mEntries.length) {
        this.mFinish()
        return
      }
      const entry = this.mEntries[this.mCursor++]
      queueMicrotask(() => {
        if (this.mClosed) return
        this.emit('entry', entry)
      })
      return
    }
    this.mPumpAll()
  }

  private mFinish(): void {
    if (this.mEnded) return
    this.mEnded = true
    queueMicrotask(() => {
      if (this.mClosed) return
      this.emit('end')
      if (this.mAutoClose) this.close()
    })
  }

  openReadStream(entry: Entry, optionsOrCallback: unknown, maybeCallback?: unknown): void {
    const callback = (typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback) as
      ((error: Error | null, stream?: EntryReadable) => void) | undefined
    if (!callback) throw new Error('callback required')
    queueMicrotask(() => {
      try {
        const data = extractEntryData(this.mBuffer, entry, this.mValidateEntrySizes)
        callback(null, new EntryReadable(data))
      } catch (error) {
        callback(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  close(): void {
    if (this.mClosed) return
    this.mClosed = true
    const reader = this.mReader
    if (reader) {
      try { reader.close(() => {}) } catch { /* 忽略关闭错误 */ }
    }
  }
}

function createZip(buffer: Buffer, reader: RandomAccessReader | null, options: ZipFileOptions): ZipFile {
  const decodeStrings = options.decodeStrings !== false
  const { entries, comment } = parseArchive(buffer, decodeStrings)
  return new ZipFile(buffer, entries, comment, options, reader)
}

export function fromBuffer(
  buffer: Buffer,
  options: ZipFileOptions | ((error: Error | null, zipFile?: ZipFile) => void),
  callback?: (error: Error | null, zipFile?: ZipFile) => void,
): void {
  const opts = typeof options === 'function' ? {} : options
  const done = (typeof options === 'function' ? options : callback)!
  queueMicrotask(() => {
    try {
      done(null, createZip(Buffer.from(buffer), null, opts))
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

export function fromRandomAccessReader(
  reader: RandomAccessReader,
  totalSize: number,
  options: ZipFileOptions | ((error: Error | null, zipFile?: ZipFile) => void),
  callback?: (error: Error | null, zipFile?: ZipFile) => void,
): void {
  const opts = typeof options === 'function' ? {} : options
  const done = (typeof options === 'function' ? options : callback)!
  void (async () => {
    try {
      const chunks: Buffer[] = []
      let total = 0
      const stream = reader._readStreamForRange(0, totalSize) as AsyncIterable<Buffer | Uint8Array>
      for await (const chunk of stream) {
        const bytes = Buffer.from(chunk)
        chunks.push(bytes)
        total += bytes.length
      }
      if (total < totalSize) throw new Error('unexpected EOF reading zip archive')
      const buffer = Buffer.concat(chunks, total)
      done(null, createZip(buffer, reader, opts))
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)))
    }
  })()
}

export function open(
  _path: string,
  options: ZipFileOptions | ((error: Error | null, zipFile?: ZipFile) => void),
  callback?: (error: Error | null, zipFile?: ZipFile) => void,
): void {
  const done = (typeof options === 'function' ? options : callback)!
  queueMicrotask(() => done(new Error('yauzl.open is not supported on Android; use fromBuffer/fromRandomAccessReader')))
}

export default { Entry, RandomAccessReader, ZipFile, fromBuffer, fromRandomAccessReader, open }
