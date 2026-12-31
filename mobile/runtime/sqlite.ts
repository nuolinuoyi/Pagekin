// 用 sql.js（WebAssembly 版 SQLite）模拟 better-sqlite3 的同步接口
import initSqlJs from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import { dirnameOf, normalizePath, vfsExists, vfsMkdir, vfsReadFile, vfsWriteFile } from './vfs'

type SqlJsDatabase = {
  run(sql: string, params?: unknown): unknown
  exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>
  prepare(sql: string, params?: unknown): SqlJsStatement
  export(): Uint8Array
  close(): void
  getRowsModified(): number
  create_function(name: string, func: (...args: unknown[]) => unknown): void
}
type SqlJsStatement = {
  bind(params?: unknown): boolean
  step(): boolean
  getColumnNames(): string[]
  getAsObject(params?: unknown): Record<string, unknown>
  get(params?: unknown): unknown[]
  run(params?: unknown): void
  reset(): void
  free(): void
}

let mSqlJs: { Database: new (data?: Uint8Array) => SqlJsDatabase } | undefined
let mSqlJsPromise: Promise<void> | undefined

/** 载入 sql.js 的 WebAssembly 模块 */
export function initSqliteEngine(): Promise<void> {
  if (mSqlJs) return Promise.resolve()
  if (!mSqlJsPromise) {
    mSqlJsPromise = (initSqlJs as unknown as (opts: { locateFile: () => string }) => Promise<{ Database: new (data?: Uint8Array) => SqlJsDatabase }>)({
      locateFile: () => wasmUrl,
    }).then(module => { mSqlJs = module })
  }
  return mSqlJsPromise
}

function sqlJs(): { Database: new (data?: Uint8Array) => SqlJsDatabase } {
  if (!mSqlJs) throw new Error('SQLITE_ENGINE_NOT_READY')
  return mSqlJs
}

const SAVE_DELAY_MS = 200
const mDirtyDatabases = new Set<BetterSqliteDatabase>()
let mSaveTimer: ReturnType<typeof setTimeout> | undefined

function scheduleSave(database: BetterSqliteDatabase): void {
  mDirtyDatabases.add(database)
  if (mSaveTimer) return
  mSaveTimer = setTimeout(() => {
    mSaveTimer = undefined
    for (const db of mDirtyDatabases) db.saveToDisk()
    mDirtyDatabases.clear()
  }, SAVE_DELAY_MS)
}

/** 立即写入所有脏数据库 */
export function flushAllDatabases(): void {
  if (mSaveTimer) { clearTimeout(mSaveTimer); mSaveTimer = undefined }
  for (const db of mDirtyDatabases) db.saveToDisk()
  mDirtyDatabases.clear()
}

function coerceValue(value: unknown): unknown {
  if (value === undefined) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'bigint') return Number(value)
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (value === null || typeof value === 'number' || typeof value === 'string') return value
  if (typeof value === 'object') {
    const maybeBuffer = value as { type?: string; data?: number[] }
    if (maybeBuffer.type === 'Buffer' && Array.isArray(maybeBuffer.data)) return new Uint8Array(maybeBuffer.data)
    throw new TypeError(`SQLite 参数类型不支持: ${Object.prototype.toString.call(value)}`)
  }
  return value
}

function toBindParams(params: unknown[]): unknown {
  if (params.length === 0) return undefined
  if (params.length === 1) {
    const first = params[0]
    if (Array.isArray(first)) return first.map(coerceValue)
    if (first && typeof first === 'object' && !(first instanceof Uint8Array) && !(first instanceof ArrayBuffer)) {
      const obj: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(first as Record<string, unknown>)) obj[key] = coerceValue(value)
      return obj
    }
    return [coerceValue(first)]
  }
  return params.map(coerceValue)
}

function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row)) {
    out[key] = value instanceof Uint8Array ? Buffer.from(value) : value
  }
  return out
}

class BetterSqliteStatement {
  private readonly mDatabase: BetterSqliteDatabase
  private readonly mSql: string
  private mPluck = false
  private mRaw = false
  private mSafeIntegers = false
  private mBoundParams: unknown[] | undefined

  constructor(database: BetterSqliteDatabase, sql: string) {
    this.mDatabase = database
    this.mSql = sql
  }

  private execute<T>(mode: 'all' | 'get' | 'run', params: unknown[]): T {
    const db = this.mDatabase.requireHandle()
    const bind = this.mBoundParams !== undefined && params.length === 0
      ? toBindParams(this.mBoundParams)
      : toBindParams(params)
    let statement: SqlJsStatement
    try {
      statement = db.prepare(this.mSql)
    } catch (error) {
      console.error('[sqlite] 语句准备失败:', this.mSql, error)
      throw error
    }
    try {
      if (bind !== undefined) statement.bind(bind)
      if (mode === 'run') {
        statement.step()
        const changes = db.getRowsModified()
        const lastRow = db.exec('SELECT last_insert_rowid() AS id')
        const lastInsertRowid = Number(lastRow[0]?.values?.[0]?.[0] ?? 0)
        this.mDatabase.markDirty()
        return { changes, lastInsertRowid } as unknown as T
      }
      const rows: unknown[] = []
      while (statement.step()) rows.push(this.shape(statement))
      if (mode === 'get') return (rows[0] ?? undefined) as T
      return rows as T
    } finally {
      statement.free()
    }
  }

  private shape(statement: SqlJsStatement): unknown {
    if (this.mRaw) {
      const values = statement.get()
      return values.map(value => (value instanceof Uint8Array ? Buffer.from(value) : value))
    }
    const row = normalizeRow(statement.getAsObject())
    if (this.mPluck) {
      const keys = Object.keys(row)
      return keys.length > 0 ? row[keys[0]] : undefined
    }
    return row
  }

  all(...params: unknown[]): unknown[] { return this.execute<unknown[]>('all', params) }
  get(...params: unknown[]): unknown { return this.execute<unknown>('get', params) }
  run(...params: unknown[]): { changes: number; lastInsertRowid: number } {
    return this.execute<{ changes: number; lastInsertRowid: number }>('run', params)
  }
  iterate(...params: unknown[]): IterableIterator<unknown> {
    const rows = this.execute<unknown[]>('all', params)
    return rows[Symbol.iterator]()
  }
  pluck(toggle = true): this { this.mPluck = toggle; return this }
  raw(toggle = true): this { this.mRaw = toggle; return this }
  safeIntegers(toggle = true): this { this.mSafeIntegers = toggle; return this }
  bind(...params: unknown[]): this { this.mBoundParams = params; return this }
  columns(): Array<{ name: string; column: string | null; table: string | null; database: string | null; type: string | null }> {
    const db = this.mDatabase.requireHandle()
    let statement: SqlJsStatement
    try {
      statement = db.prepare(this.mSql)
    } catch (error) {
      console.error('[sqlite] 语句准备失败:', this.mSql, error)
      throw error
    }
    try {
      return statement.getColumnNames().map(name => ({ name, column: name, table: null, database: null, type: null }))
    } catch {
      return []
    } finally {
      statement.free()
    }
  }
  get reader(): boolean { return true }
}

export class BetterSqliteDatabase {
  private mHandle: SqlJsDatabase | undefined
  private mPath: string
  private mIsMemory = false
  private mIsOpen = true
  private mTransactionDepth = 0

  constructor(filename: string, options: { readonly?: boolean; fileMustExist?: boolean } = {}) {
    this.mIsMemory = filename === ':memory:' || filename === ''
    this.mPath = this.mIsMemory ? ':memory:' : normalizePath(filename)
    const exists = !this.mIsMemory && vfsExists(this.mPath)
    if (!exists && options.fileMustExist) throw new Error(`SQLITE_CANTOPEN: 数据库文件不存在 ${filename}`)
    const Database = sqlJs().Database
    if (exists) {
      const bytes = vfsReadFile(this.mPath)
      this.mHandle = new Database(bytes)
    } else {
      if (!this.mIsMemory) {
        const parent = dirnameOf(this.mPath)
        if (!vfsExists(parent)) vfsMkdir(parent, true)
      }
      this.mHandle = new Database()
      if (!this.mIsMemory) vfsWriteFile(this.mPath, this.mHandle.export())
    }
  }

  requireHandle(): SqlJsDatabase {
    if (!this.mHandle) throw new Error('SQLITE_MISUSE: 数据库已关闭')
    return this.mHandle
  }

  markDirty(): void {
    scheduleSave(this)
  }

  /** 把当前内存数据库导出写回虚拟文件系统 */
  saveToDisk(): void {
    if (!this.mHandle || !this.mIsOpen || this.mIsMemory) return
    try {
      vfsWriteFile(this.mPath, this.mHandle.export())
    } catch (error) {
      console.warn('[sqlite] 数据库写盘失败', error)
    }
  }

  get name(): string { return this.mPath }
  get open(): boolean { return this.mIsOpen }
  get readonly(): boolean { return false }
  get inTransaction(): boolean { return this.mTransactionDepth > 0 }
  get memory(): boolean { return false }

  prepare(sql: string): BetterSqliteStatement {
    this.requireHandle()
    return new BetterSqliteStatement(this, sql)
  }

  exec(sql: string): this {
    const db = this.requireHandle()
    try {
      db.exec(sql)
    } catch (error) {
      console.error('[sqlite] 执行失败:', sql.slice(0, 400), error)
      throw error
    }
    this.markDirty()
    return this
  }

  pragma(statement: string, options: { simple?: boolean } = {}): unknown {
    const db = this.requireHandle()
    const trimmed = statement.trim()
    if (trimmed.includes('=')) {
      try {
        db.exec(`PRAGMA ${trimmed}`)
      } catch {
        return []
      }
      return []
    }
    if (trimmed.toLowerCase().startsWith('journal_mode')) {
      if (options.simple) return 'memory'
      return [{ journal_mode: 'memory' }]
    }
    const result = db.exec(`PRAGMA ${trimmed}`)
    const rows = result[0]?.values ?? []
    if (options.simple) return rows[0]?.[0]
    const columns = result[0]?.columns ?? []
    return rows.map(values => {
      const row: Record<string, unknown> = {}
      columns.forEach((column, index) => { row[column] = values[index] })
      return row
    })
  }

  transaction<Args extends unknown[], R>(fn: (...args: Args) => R): (...args: Args) => R {
    const wrapped = (...args: Args): R => {
      const db = this.requireHandle()
      const depth = this.mTransactionDepth
      const savepoint = `sp_${depth}`
      if (depth === 0) db.exec('BEGIN')
      else db.exec(`SAVEPOINT ${savepoint}`)
      this.mTransactionDepth += 1
      try {
        const result = fn(...args)
        this.mTransactionDepth -= 1
        if (depth === 0) db.exec('COMMIT')
        else db.exec(`RELEASE ${savepoint}`)
        this.markDirty()
        return result
      } catch (error) {
        this.mTransactionDepth -= 1
        if (depth === 0) db.exec('ROLLBACK')
        else {
          db.exec(`ROLLBACK TO ${savepoint}`)
          db.exec(`RELEASE ${savepoint}`)
        }
        throw error
      }
    }
    const immediate = (...args: Args): R => wrapped(...args)
    return Object.assign(wrapped, { immediate, exclusive: immediate, deferred: immediate })
  }

  function(name: string, options: unknown, fn?: (...args: unknown[]) => unknown): this {
    const callback = typeof options === 'function' ? options as (...args: unknown[]) => unknown : fn
    if (callback) this.requireHandle().create_function(name, callback)
    return this
  }

  serialize(_options?: unknown): Uint8Array {
    return this.requireHandle().export()
  }

  backup(destination: string): Promise<void> {
    const bytes = this.requireHandle().export()
    return Promise.resolve().then(() => { vfsWriteFile(normalizePath(destination), bytes) })
  }

  defaultSafeIntegers(): this { return this }
  unsafeMode(): this { return this }

  close(): this {
    if (this.mHandle) {
      this.saveToDisk()
      this.mIsOpen = false
      this.mDirtyClearedAfterClose()
      this.mHandle.close()
      this.mHandle = undefined
    }
    return this
  }

  private mDirtyClearedAfterClose(): void {
    mDirtyDatabases.delete(this)
  }
}

/** better-sqlite3 默认导出形态：支持 new Database(...) */
const DatabaseFactory = function DatabaseCtor(this: unknown, filename: string, options?: { readonly?: boolean; fileMustExist?: boolean }) {
  if (!(this instanceof DatabaseFactory)) return new BetterSqliteDatabase(filename, options)
  return new BetterSqliteDatabase(filename, options)
} as unknown as { new (filename: string, options?: { readonly?: boolean; fileMustExist?: boolean }): BetterSqliteDatabase; (filename: string, options?: { readonly?: boolean; fileMustExist?: boolean }): BetterSqliteDatabase }

export default DatabaseFactory
export type Database = BetterSqliteDatabase
export type Statement = BetterSqliteStatement
