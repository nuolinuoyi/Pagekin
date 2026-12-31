// Android 端 LanceDB 兼容层：用项目目录下的 mobile-vectors.json 保存表数据，在内存里执行查询与暴力向量检索
// 语义退化点：
// 1. checkout/restore/checkoutLatest 只记录版本号，不做历史版本回滚（写入方改为整份 JSON 原子替换）
// 2. optimize 为空操作，stats 固定报告 0 个 fragment
// 3. mergeInsert 仅支持按 key 合并且按 where 删除旧行的常用组合
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export interface StoredRow {
  [key: string]: unknown
}

export interface StoredTable {
  version: number
  dimension?: number
  rows: StoredRow[]
}

export interface MobileVectorState {
  format: 1
  tables: Record<string, StoredTable>
}

const STATE_FILE_NAME = 'mobile-vectors.json'

function emptyState(): MobileVectorState {
  return { format: 1, tables: {} }
}

/** 解析 openLanceDatabase 目录对应的项目数据根目录 */
export function storageRootForDirectory(directory: string): string {
  const resolved = path.resolve(directory)
  return path.basename(resolved) === 'lancedb' ? path.dirname(resolved) : resolved
}

/** 项目数据根目录下的向量 JSON 文件路径 */
export function stateFileForStorageRoot(storageRoot: string): string {
  return path.join(path.resolve(storageRoot), STATE_FILE_NAME)
}

/** 从表状态文件读取整库数据 */
export function readStateFile(file: string): MobileVectorState {
  if (!fs.existsSync(file)) return emptyState()
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<MobileVectorState>
  if (!parsed || parsed.format !== 1 || !parsed.tables || typeof parsed.tables !== 'object' || Array.isArray(parsed.tables)) {
    throw new Error('VECTOR_STATE_INVALID')
  }
  const tables: Record<string, StoredTable> = {}
  for (const [name, table] of Object.entries(parsed.tables)) {
    if (!table || typeof table !== 'object' || !Array.isArray((table as StoredTable).rows)) {
      throw new Error('VECTOR_STATE_INVALID')
    }
    const value = table as StoredTable
    tables[name] = {
      version: typeof value.version === 'number' ? value.version : 1,
      ...(typeof value.dimension === 'number' ? { dimension: value.dimension } : {}),
      rows: value.rows.map(row => ({ ...row })),
    }
  }
  return { format: 1, tables }
}

/** 原子写回整库数据 */
export function writeStateFile(file: string, state: MobileVectorState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(state), 'utf8')
    fs.renameSync(temporary, file)
  } finally {
    if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true })
  }
}

/** 读取项目数据根目录下的向量库 */
export function readVectorState(storageRoot: string): MobileVectorState {
  return readStateFile(stateFileForStorageRoot(storageRoot))
}

/** 写回项目数据根目录下的向量库 */
export function writeVectorState(storageRoot: string, state: MobileVectorState): void {
  writeStateFile(stateFileForStorageRoot(storageRoot), state)
}

export function cloneState(state: MobileVectorState): MobileVectorState {
  return {
    format: 1,
    tables: Object.fromEntries(Object.entries(state.tables).map(([name, table]) => [name, {
      version: table.version,
      ...(table.dimension === undefined ? {} : { dimension: table.dimension }),
      rows: table.rows.map(row => ({ ...row })),
    }])),
  }
}

// ===== 简易 SQL 过滤与表达式求值 =====

interface Token {
  kind: 'ident' | 'string' | 'number' | 'punct' | 'eof'
  value: string
  quoted?: boolean
}

function tokenize(sql: string): Token[] {
  const tokens: Token[] = []
  let index = 0
  while (index < sql.length) {
    const ch = sql[index]!
    if (/\s/.test(ch)) { index += 1; continue }
    if (ch === "'") {
      let out = ''
      index += 1
      for (;;) {
        if (index >= sql.length) throw new Error('SQL_STRING_UNTERMINATED')
        const current = sql[index]!
        if (current === "'") {
          if (sql[index + 1] === "'") { out += "'"; index += 2; continue }
          index += 1
          break
        }
        out += current
        index += 1
      }
      tokens.push({ kind: 'string', value: out })
      continue
    }
    if (ch === '`') {
      let out = ''
      index += 1
      for (;;) {
        if (index >= sql.length) throw new Error('SQL_IDENT_UNTERMINATED')
        const current = sql[index]!
        if (current === '`') {
          if (sql[index + 1] === '`') { out += '`'; index += 2; continue }
          index += 1
          break
        }
        out += current
        index += 1
      }
      tokens.push({ kind: 'ident', value: out, quoted: true })
      continue
    }
    if (/[0-9]/.test(ch)) {
      let out = ''
      while (index < sql.length && /[0-9.]/.test(sql[index]!)) { out += sql[index]!; index += 1 }
      tokens.push({ kind: 'number', value: out })
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      let out = ''
      while (index < sql.length && /[A-Za-z0-9_]/.test(sql[index]!)) { out += sql[index]!; index += 1 }
      tokens.push({ kind: 'ident', value: out })
      continue
    }
    const two = sql.slice(index, index + 2)
    if (['!=', '<>', '<=', '>='].includes(two)) { tokens.push({ kind: 'punct', value: two }); index += 2; continue }
    if ('(),=<>-+*/%;'.includes(ch)) { tokens.push({ kind: 'punct', value: ch }); index += 1; continue }
    throw new Error(`SQL_TOKEN_UNSUPPORTED:${ch}`)
  }
  tokens.push({ kind: 'eof', value: '' })
  return tokens
}

type ExprNode =
  | { kind: 'literal'; value: unknown }
  | { kind: 'column'; name: string }
  | { kind: 'unary'; op: string; value: ExprNode }
  | { kind: 'binary'; op: string; left: ExprNode; right: ExprNode }
  | { kind: 'in'; value: ExprNode; list: ExprNode[]; not: boolean }
  | { kind: 'isNull'; value: ExprNode; not: boolean }
  | { kind: 'call'; name: string; args: ExprNode[] }
  | { kind: 'cast'; value: ExprNode; target: string }

class SqlParser {
  private readonly mTokens: Token[]
  private mIndex = 0

  constructor(sql: string) {
    this.mTokens = tokenize(sql)
  }

  parse(): ExprNode {
    const node = this.parseOr()
    if (this.peek().kind !== 'eof') throw new Error(`SQL_UNEXPECTED_TOKEN:${this.peek().value}`)
    return node
  }

  private peek(): Token {
    return this.mTokens[this.mIndex]!
  }

  private advance(): Token {
    const token = this.mTokens[this.mIndex]!
    this.mIndex += 1
    return token
  }

  private isKeyword(word: string): boolean {
    const token = this.peek()
    return token.kind === 'ident' && !token.quoted && token.value.toUpperCase() === word
  }

  private matchKeyword(word: string): boolean {
    if (!this.isKeyword(word)) return false
    this.mIndex += 1
    return true
  }

  private matchPunct(value: string): boolean {
    const token = this.peek()
    if (token.kind === 'punct' && token.value === value) { this.mIndex += 1; return true }
    return false
  }

  private expectPunct(value: string): void {
    if (!this.matchPunct(value)) throw new Error(`SQL_EXPECTED:${value}`)
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd()
    while (this.matchKeyword('OR')) {
      left = { kind: 'binary', op: 'OR', left, right: this.parseAnd() }
    }
    return left
  }

  private parseAnd(): ExprNode {
    let left = this.parseNot()
    while (this.matchKeyword('AND')) {
      left = { kind: 'binary', op: 'AND', left, right: this.parseNot() }
    }
    return left
  }

  private parseNot(): ExprNode {
    if (this.matchKeyword('NOT')) return { kind: 'unary', op: 'NOT', value: this.parseNot() }
    return this.parseComparison()
  }

  private parseComparison(): ExprNode {
    const left = this.parseAdditive()
    if (this.matchKeyword('IS')) {
      const not = this.matchKeyword('NOT')
      if (!this.matchKeyword('NULL')) throw new Error('SQL_EXPECTED_NULL')
      return { kind: 'isNull', value: left, not }
    }
    if (this.matchKeyword('IN')) {
      return { kind: 'in', value: left, list: this.parseList(), not: false }
    }
    if (this.matchKeyword('NOT')) {
      if (this.matchKeyword('IN')) return { kind: 'in', value: left, list: this.parseList(), not: true }
      if (this.matchKeyword('LIKE')) {
        return { kind: 'unary', op: 'NOT', value: { kind: 'binary', op: 'LIKE', left, right: this.parseAdditive() } }
      }
      throw new Error('SQL_UNEXPECTED_NOT')
    }
    if (this.matchKeyword('LIKE')) {
      return { kind: 'binary', op: 'LIKE', left, right: this.parseAdditive() }
    }
    const token = this.peek()
    if (token.kind === 'punct' && ['=', '!=', '<>', '<', '<=', '>', '>='].includes(token.value)) {
      this.advance()
      return { kind: 'binary', op: token.value, left, right: this.parseAdditive() }
    }
    return left
  }

  private parseList(): ExprNode[] {
    this.expectPunct('(')
    const list: ExprNode[] = []
    if (this.matchPunct(')')) return list
    for (;;) {
      list.push(this.parseOr())
      if (this.matchPunct(')')) break
      this.expectPunct(',')
    }
    return list
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative()
    for (;;) {
      const token = this.peek()
      if (token.kind === 'punct' && (token.value === '+' || token.value === '-')) {
        this.advance()
        left = { kind: 'binary', op: token.value, left, right: this.parseMultiplicative() }
        continue
      }
      return left
    }
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary()
    for (;;) {
      const token = this.peek()
      if (token.kind === 'punct' && (token.value === '*' || token.value === '/')) {
        this.advance()
        left = { kind: 'binary', op: token.value, left, right: this.parseUnary() }
        continue
      }
      return left
    }
  }

  private parseUnary(): ExprNode {
    if (this.matchPunct('-')) return { kind: 'unary', op: '-', value: this.parseUnary() }
    if (this.matchPunct('+')) return this.parseUnary()
    return this.parsePrimary()
  }

  private parsePrimary(): ExprNode {
    if (this.matchPunct('(')) {
      const value = this.parseOr()
      this.expectPunct(')')
      return value
    }
    const token = this.advance()
    if (token.kind === 'string') return { kind: 'literal', value: token.value }
    if (token.kind === 'number') return { kind: 'literal', value: Number(token.value) }
    if (token.kind === 'ident') {
      const upper = token.quoted ? '' : token.value.toUpperCase()
      if (upper === 'TRUE') return { kind: 'literal', value: true }
      if (upper === 'FALSE') return { kind: 'literal', value: false }
      if (upper === 'NULL') return { kind: 'literal', value: null }
      if (upper === 'CAST') {
        this.expectPunct('(')
        const value = this.parseOr()
        if (!this.matchKeyword('AS')) throw new Error('SQL_EXPECTED_AS')
        const targetToken = this.advance()
        if (targetToken.kind !== 'ident') throw new Error('SQL_EXPECTED_TYPE')
        this.expectPunct(')')
        return { kind: 'cast', value, target: targetToken.value.toUpperCase() }
      }
      if (this.matchPunct('(')) {
        const args: ExprNode[] = []
        if (!this.matchPunct(')')) {
          for (;;) {
            args.push(this.parseOr())
            if (this.matchPunct(')')) break
            this.expectPunct(',')
          }
        }
        return { kind: 'call', name: token.value.toLowerCase(), args }
      }
      return { kind: 'column', name: token.value }
    }
    throw new Error(`SQL_UNEXPECTED_TOKEN:${token.value}`)
  }
}

const compiledFilters = new Map<string, ExprNode>()

function compile(sql: string): ExprNode {
  const cached = compiledFilters.get(sql)
  if (cached) return cached
  const node = new SqlParser(sql).parse()
  compiledFilters.set(sql, node)
  return node
}

function likeRegex(pattern: string): RegExp {
  let source = '^'
  for (const ch of pattern) {
    if (ch === '%') source += '.*'
    else if (ch === '_') source += '.'
    else source += /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
  }
  return new RegExp(`${source}$`, 'su')
}

function sqlTruthy(value: unknown): boolean {
  if (value === null || value === undefined) return false
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value)
  if (typeof value === 'string') return value.length > 0
  return true
}

function sqlEquals(left: unknown, right: unknown): boolean {
  if (left === null || left === undefined || right === null || right === undefined) return false
  if (typeof left === 'number' && typeof right === 'number') return left === right
  if (left instanceof Date || right instanceof Date) return String(left) === String(right)
  if (typeof left === typeof right) return left === right
  return String(left) === String(right)
}

function sqlNumber(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value === null || value === undefined) return 0
  const parsed = Number(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

function evalScalar(node: ExprNode, row: StoredRow): unknown {
  switch (node.kind) {
    case 'literal': return node.value
    case 'column': return row[node.name]
    case 'unary':
      if (node.op === 'NOT') return !sqlTruthy(evalScalar(node.value, row))
      return -sqlNumber(evalScalar(node.value, row))
    case 'cast': {
      const value = evalScalar(node.value, row)
      if (value === null || value === undefined) return null
      if (['INT', 'INT32', 'INTEGER', 'BIGINT'].includes(node.target)) {
        if (typeof value === 'boolean') return value ? 1 : 0
        return Math.trunc(sqlNumber(value))
      }
      if (['DOUBLE', 'FLOAT', 'FLOAT32', 'REAL'].includes(node.target)) return sqlNumber(value)
      return String(value)
    }
    case 'call': {
      const args = node.args.map(arg => evalScalar(arg, row))
      if (node.name === 'character_length' || node.name === 'char_length' || node.name === 'length') {
        const value = args[0]
        return value === null || value === undefined ? null : Array.from(String(value)).length
      }
      if (node.name === 'replace') {
        const value = args[0], from = args[1], to = args[2]
        if (value === null || value === undefined) return null
        return String(value).split(String(from ?? '')).join(String(to ?? ''))
      }
      if (node.name === 'lower') return args[0] == null ? null : String(args[0]).toLowerCase()
      if (node.name === 'upper') return args[0] == null ? null : String(args[0]).toUpperCase()
      if (node.name === 'coalesce') return args.find(value => value !== null && value !== undefined) ?? null
      if (node.name === 'abs') return Math.abs(sqlNumber(args[0]))
      throw new Error(`SQL_FUNCTION_UNSUPPORTED:${node.name}`)
    }
    case 'in': {
      const value = evalScalar(node.value, row)
      const found = node.list.some(item => sqlEquals(value, evalScalar(item, row)))
      return node.not ? !found : found
    }
    case 'isNull': {
      const value = evalScalar(node.value, row)
      const isNull = value === null || value === undefined
      return node.not ? !isNull : isNull
    }
    case 'binary': {
      if (node.op === 'AND') {
        if (!sqlTruthy(evalScalar(node.left, row))) return false
        return sqlTruthy(evalScalar(node.right, row))
      }
      if (node.op === 'OR') {
        if (sqlTruthy(evalScalar(node.left, row))) return true
        return sqlTruthy(evalScalar(node.right, row))
      }
      const left = evalScalar(node.left, row)
      const right = evalScalar(node.right, row)
      switch (node.op) {
        case 'LIKE':
          if (left === null || left === undefined || right === null || right === undefined) return false
          return likeRegex(String(right)).test(String(left))
        case '=': return sqlEquals(left, right)
        case '!=':
        case '<>': return !sqlEquals(left, right)
        case '<': return sqlNumber(left) < sqlNumber(right)
        case '<=': return sqlNumber(left) <= sqlNumber(right)
        case '>': return sqlNumber(left) > sqlNumber(right)
        case '>=': return sqlNumber(left) >= sqlNumber(right)
        case '+': return sqlNumber(left) + sqlNumber(right)
        case '-': return sqlNumber(left) - sqlNumber(right)
        case '*': return sqlNumber(left) * sqlNumber(right)
        case '/': return sqlNumber(right) === 0 ? null : sqlNumber(left) / sqlNumber(right)
        default: throw new Error(`SQL_OPERATOR_UNSUPPORTED:${node.op}`)
      }
    }
  }
}

/** 判断一行数据是否满足 SQL 过滤条件 */
export function matchesFilter(row: StoredRow, filter: string | undefined): boolean {
  if (!filter || !filter.trim()) return true
  return sqlTruthy(evalScalar(compile(filter), row))
}

/** 在行数据上求值一个 SQL 标量表达式 */
export function evaluateExpression(row: StoredRow, expression: string): unknown {
  return evalScalar(compile(expression), row)
}

// ===== Arrow 风格结果表（供 knowledge-word-search 等读取） =====

export class ArrowColumn {
  private readonly mValues: unknown[]

  constructor(values: unknown[]) {
    this.mValues = values
  }

  [Symbol.iterator](): Iterator<unknown> {
    return this.mValues[Symbol.iterator]()
  }

  toArray(): unknown[] {
    return this.mValues
  }

  get length(): number {
    return this.mValues.length
  }

  map<T>(fn: (value: unknown, index: number) => T): T[] {
    return this.mValues.map(fn)
  }

  every(fn: (value: unknown, index: number) => unknown): boolean {
    return this.mValues.every(fn)
  }

  some(fn: (value: unknown, index: number) => unknown): boolean {
    return this.mValues.some(fn)
  }

  forEach(fn: (value: unknown, index: number) => void): void {
    this.mValues.forEach(fn)
  }
}

interface ArrowFieldLike {
  name: string
  type: { name: string; listSize?: number; children: ArrowFieldLike[]; toString: () => string }
  nullable: boolean
  metadata: Map<string, string>
  children: ArrowFieldLike[]
}

function arrowField(name: string, typeName: string, nullable = true, listSize?: number): ArrowFieldLike {
  const type = {
    name: typeName,
    ...(listSize === undefined ? {} : { listSize }),
    children: [] as ArrowFieldLike[],
    toString: (): string => typeName,
  }
  const field: ArrowFieldLike = { name, type, nullable, metadata: new Map(), children: [] }
  if (typeName === 'FixedSizeList') {
    const item = arrowField('item', 'Float32', false)
    type.children.push(item)
    field.children.push(item)
  }
  return field
}

export class JsonArrowTable {
  readonly numRows: number
  readonly schema: { fields: ArrowFieldLike[]; metadata: Map<string, string> }
  private readonly mColumns: Map<string, unknown[]>
  private readonly mFieldOrder: string[]

  constructor(fields: ArrowFieldLike[], columns: Map<string, unknown[]>, rowCount: number) {
    this.schema = { fields, metadata: new Map() }
    this.mColumns = columns
    this.numRows = rowCount
    this.mFieldOrder = fields.map(field => field.name)
  }

  getChild(name: string): ArrowColumn | undefined {
    return new ArrowColumn(this.mColumns.get(name) ?? [])
  }

  getChildAt(index: number): ArrowColumn | undefined {
    const name = this.mFieldOrder[index]
    return name === undefined ? undefined : this.getChild(name)
  }

  toArray(): StoredRow[] {
    const rows: StoredRow[] = []
    for (let row = 0; row < this.numRows; row += 1) {
      const value: StoredRow = {}
      for (const name of this.mFieldOrder) value[name] = this.mColumns.get(name)?.[row] ?? null
      rows.push(value)
    }
    return rows
  }

  [Symbol.iterator](): Iterator<StoredRow> {
    return this.toArray()[Symbol.iterator]()
  }
}

// ===== 表与查询 =====

type SelectSpec = readonly string[] | ReadonlyMap<string, string>

interface QueryOptions {
  where: string[]
  select?: SelectSpec
  limit?: number
  withRowId?: boolean
  vector?: number[]
  distanceMetric: string
  preloadedIds?: number[]
}

interface QueryEntry {
  row: StoredRow
  rowId: number
  distance?: number
}

function cloneValues(values: unknown[], field: string): unknown[] {
  if (field === 'vector') return values.map(value => Array.isArray(value) ? [...value] : value)
  return values
}

function inferFieldType(name: string, values: unknown[], dimension?: number): ArrowFieldLike {
  if (name === 'vector') {
    const size = dimension ?? values.find(value => Array.isArray(value))?.length as number | undefined ?? 0
    return arrowField('vector', 'FixedSizeList', false, size)
  }
  if (name === '_rowid' || ['chunkCount', 'chunkIndex', 'totalChunks', 'chapterNumber'].includes(name)) {
    return arrowField(name, 'Int32', true)
  }
  const first = values.find(value => value !== null && value !== undefined)
  if (typeof first === 'number') return arrowField(name, 'Int32', true)
  if (typeof first === 'boolean') return arrowField(name, 'Bool', true)
  return arrowField(name, 'Utf8', true)
}

export interface TableSnapshot {
  name: string
  rows: StoredRow[]
  version: number
  dimension?: number
}

const DOCUMENT_FIELDS = ['id', 'fileName', 'importedAt', 'chunkCount', 'filePath', 'corpusKind', 'materialRole']
const CHUNK_FIELDS = ['id', 'docId', 'fileName', 'chapterNumber', 'chapterTitle', 'text', 'chunkIndex', 'totalChunks', 'importedAt', 'corpusKind']
const EMBEDDING_FIELDS = ['id', 'docId', 'fileName', 'chapterNumber', 'chapterTitle', 'text', 'vector', 'chunkIndex', 'totalChunks', 'importedAt', 'corpusKind']

function schemaFieldNames(name: string, dimension?: number): string[] {
  if (name === 'documents') return DOCUMENT_FIELDS
  if (name === 'chunks') return CHUNK_FIELDS
  if (name.startsWith('chunks__space_') || dimension !== undefined) return EMBEDDING_FIELDS
  return []
}

function buildTableSchema(name: string, rows: StoredRow[], dimension?: number): { fields: ArrowFieldLike[]; names: string[] } {
  const known = schemaFieldNames(name, dimension)
  const names = known.length > 0
    ? known.filter(field => field !== 'materialRole' || name !== 'documents' || rows.some(row => 'materialRole' in row))
    : [...new Set(rows.flatMap(row => Object.keys(row)))]
  const seen = new Set<string>()
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!names.includes(key) && known.length === 0 && !seen.has(key)) { names.push(key); seen.add(key) }
    }
  }
  const vectorDim = dimension ?? (() => {
    for (const row of rows) {
      if (Array.isArray(row.vector)) return row.vector.length
    }
    return undefined
  })()
  const objectFields: Record<string, ArrowFieldLike> = {}
  if (name === 'documents') {
    objectFields.id = arrowField('id', 'Utf8', false)
    objectFields.fileName = arrowField('fileName', 'Utf8', false)
    objectFields.importedAt = arrowField('importedAt', 'Utf8', false)
    objectFields.chunkCount = arrowField('chunkCount', 'Int32', false)
    objectFields.filePath = arrowField('filePath', 'Utf8', false)
    objectFields.corpusKind = arrowField('corpusKind', 'Utf8', true)
    objectFields.materialRole = arrowField('materialRole', 'Utf8', true)
  } else if (known.length > 0) {
    for (const field of known) {
      const nullable = ['chapterNumber', 'chapterTitle', 'corpusKind'].includes(field)
      if (field === 'vector') objectFields[field] = arrowField(field, dimension === undefined ? 'FixedSizeList' : 'FixedSizeList', false, vectorDim)
      else if (['chunkIndex', 'totalChunks', 'chapterNumber'].includes(field)) objectFields[field] = arrowField(field, 'Int32', nullable)
      else objectFields[field] = arrowField(field, 'Utf8', nullable)
    }
  } else {
    for (const field of names) {
      const values = rows.map(row => row[field])
      objectFields[field] = inferFieldType(field, values, vectorDim)
    }
  }
  const fields = names.map(field => objectFields[field] ?? arrowField(field, 'Utf8', true))
  return { fields, names }
}

function l2Distance(left: readonly number[], right: readonly number[]): number {
  let sum = 0
  for (let index = 0; index < left.length; index += 1) {
    const diff = left[index]! - right[index]!
    sum += diff * diff
  }
  return sum
}

function cosineDistance(left: readonly number[], right: readonly number[]): number {
  let dot = 0, leftNorm = 0, rightNorm = 0
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!, b = right[index]!
    dot += a * b
    leftNorm += a * a
    rightNorm += b * b
  }
  if (leftNorm === 0 || rightNorm === 0) return 1
  return Math.max(0, 1 - dot / Math.sqrt(leftNorm * rightNorm))
}

function dotDistance(left: readonly number[], right: readonly number[]): number {
  let dot = 0
  for (let index = 0; index < left.length; index += 1) dot += left[index]! * right[index]!
  return -dot
}

function vectorDistance(metric: string, left: readonly number[], right: readonly number[]): number {
  if (metric === 'cosine') return cosineDistance(left, right)
  if (metric === 'dot') return dotDistance(left, right)
  return l2Distance(left, right)
}

function projectedRows(entries: QueryEntry[], options: QueryOptions, fieldNames: string[]): StoredRow[] {
  return entries.map(({ row, rowId, distance }) => {
    if (options.select instanceof Map) {
      const projected: StoredRow = {}
      for (const [alias, expression] of options.select) projected[alias] = evaluateExpression(row, expression)
      if (options.withRowId) projected._rowid = rowId
      if (distance !== undefined) projected._distance = distance
      return projected
    }
    if (Array.isArray(options.select)) {
      const projected: StoredRow = {}
      for (const field of options.select) {
        const value = row[field]
        projected[field] = Array.isArray(value) ? [...value] : value
      }
      if (options.withRowId) projected._rowid = rowId
      if (distance !== undefined) projected._distance = distance
      return projected
    }
    const projected: StoredRow = {}
    for (const field of fieldNames) {
      const value = row[field]
      if (value !== undefined) projected[field] = Array.isArray(value) ? [...value] : value
    }
    for (const [key, value] of Object.entries(row)) {
      if (!(key in projected)) projected[key] = Array.isArray(value) ? [...value] : value
    }
    if (options.withRowId) projected._rowid = rowId
    if (distance !== undefined) projected._distance = distance
    return projected
  })
}

export class JsonQuery implements AsyncIterable<StoredRow[]> {
  private readonly mTable: BaseJsonTable
  private readonly mOptions: QueryOptions

  constructor(table: BaseJsonTable, options: Partial<QueryOptions> = {}) {
    this.mTable = table
    this.mOptions = {
      where: options.where ? [...options.where] : [],
      select: options.select,
      limit: options.limit,
      withRowId: options.withRowId,
      vector: options.vector,
      distanceMetric: options.distanceMetric ?? 'l2',
      preloadedIds: options.preloadedIds,
    }
  }

  private derive(patch: Partial<QueryOptions>): JsonQuery {
    return new JsonQuery(this.mTable, { ...this.mOptions, ...patch, where: patch.where ? [...patch.where] : [...this.mOptions.where] })
  }

  where(condition: string): JsonQuery {
    return this.derive({ where: condition ? [...this.mOptions.where, condition] : [...this.mOptions.where] })
  }

  filter(condition: string): JsonQuery {
    return this.where(condition)
  }

  select(columns: SelectSpec): JsonQuery {
    return this.derive({ select: columns })
  }

  limit(count: number): JsonQuery {
    return this.derive({ limit: count })
  }

  withRowId(): JsonQuery {
    return this.derive({ withRowId: true })
  }

  distanceType(metric: string): JsonQuery {
    return this.derive({ distanceMetric: metric })
  }

  private entries(): QueryEntry[] {
    const snapshot = this.mTable.snapshot()
    let entries: QueryEntry[]
    if (this.mOptions.preloadedIds) {
      entries = this.mOptions.preloadedIds
        .map(rowId => ({ row: snapshot.rows[rowId], rowId }))
        .filter((entry): entry is QueryEntry => entry.row !== undefined)
    } else {
      entries = snapshot.rows.map((row, rowId) => ({ row, rowId }))
    }
    for (const condition of this.mOptions.where) {
      if (!condition || !condition.trim()) continue
      entries = entries.filter(entry => matchesFilter(entry.row, condition))
    }
    const queryVector = this.mOptions.vector
    if (queryVector) {
      const metric = this.mOptions.distanceMetric
      const scored: QueryEntry[] = []
      for (const entry of entries) {
        const vector = entry.row.vector
        if (!Array.isArray(vector) || vector.length !== queryVector.length) continue
        const values = vector.map(Number)
        if (values.some(value => !Number.isFinite(value))) continue
        scored.push({ ...entry, distance: vectorDistance(metric, queryVector, values) })
      }
      scored.sort((left, right) => (left.distance! - right.distance!) || (left.rowId - right.rowId))
      entries = scored
    }
    if (this.mOptions.limit !== undefined) entries = entries.slice(0, Math.max(0, this.mOptions.limit))
    return entries
  }

  private outputFieldNames(entries: QueryEntry[]): string[] {
    const select = this.mOptions.select
    let names: string[]
    if (select instanceof Map) names = [...select.keys()]
    else if (Array.isArray(select)) names = [...select]
    else names = this.mTable.snapshot().schemaNames
    if (this.mOptions.withRowId && !names.includes('_rowid')) names.push('_rowid')
    if (this.mOptions.vector && !names.includes('_distance')) names.push('_distance')
    if (names.length === 0 && entries[0]) names = Object.keys(entries[0].row)
    return names
  }

  async toArray(): Promise<StoredRow[]> {
    const entries = this.entries()
    const snapshot = this.mTable.snapshot()
    const fieldNames = this.outputFieldNames(entries)
    const rows = projectedRows(entries, this.mOptions, snapshot.schemaNames)
    return rows.map(row => Object.fromEntries(fieldNames.filter(name => name in row).map(name => [name, row[name]])))
  }

  async toArrow(): Promise<JsonArrowTable> {
    const entries = this.entries()
    const snapshot = this.mTable.snapshot()
    const fieldNames = this.outputFieldNames(entries)
    const rows = projectedRows(entries, this.mOptions, snapshot.schemaNames).map(row => Object.fromEntries(
      fieldNames.map(name => [name, row[name] === undefined ? null : row[name]]),
    ))
    const tableSchema = this.mTable.schemaInfo()
    const fields = fieldNames.map((name) => {
      const known = tableSchema.fields.find(field => field.name === name)
      if (known) return known
      return inferFieldType(name, rows.map(row => row[name]), snapshot.dimension)
    })
    const columns = new Map<string, unknown[]>()
    for (const field of fields) columns.set(field.name, cloneValues(rows.map(row => row[field.name] ?? null), field.name))
    return new JsonArrowTable(fields, columns, rows.length)
  }

  async execute(): Promise<unknown> {
    return this.toArray()
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<StoredRow[]> {
    yield await this.toArray()
  }
}

export abstract class BaseJsonTable {
  abstract readonly name: string
  abstract snapshot(): TableSnapshot & { schemaNames: string[] }

  schemaInfo(): { fields: ArrowFieldLike[]; names: string[] } {
    const snapshot = this.snapshot()
    return buildTableSchema(this.name, snapshot.rows, snapshot.dimension)
  }

  async schema(): Promise<{ fields: ArrowFieldLike[]; names: string[] }> {
    return this.schemaInfo()
  }

  query(): JsonQuery {
    return new JsonQuery(this)
  }

  search(vector: number[]): JsonQuery {
    return new JsonQuery(this, { vector, distanceMetric: 'l2' })
  }

  vectorSearch(vector: number[]): JsonQuery {
    return new JsonQuery(this, { vector, distanceMetric: 'l2' })
  }

  takeRowIds(ids: number[]): JsonQuery {
    return new JsonQuery(this, { preloadedIds: ids })
  }

  async countRows(filter?: string): Promise<number> {
    const rows = this.snapshot().rows
    if (!filter || !filter.trim()) return rows.length
    return rows.filter(row => matchesFilter(row, filter)).length
  }

  async version(): Promise<number> {
    return this.snapshot().version
  }

  async checkout(_version: number): Promise<void> {}

  async checkoutLatest(): Promise<void> {}

  async restore(): Promise<void> {}

  async optimize(_options?: unknown): Promise<void> {}

  async stats(): Promise<{ fragmentStats: { numFragments: number } }> {
    return { fragmentStats: { numFragments: 0 } }
  }

  close(): void {}
}

class JsonTable extends BaseJsonTable {
  readonly name: string
  private readonly mConnection: OpenLanceConnection

  constructor(connection: OpenLanceConnection, name: string) {
    super()
    this.mConnection = connection
    this.name = name
  }

  snapshot(): TableSnapshot & { schemaNames: string[] } {
    const state = readStateFile(this.mConnection.stateFile)
    const table = state.tables[this.name]
    if (!table) throw new Error(`TABLE_NOT_FOUND:${this.name}`)
    const snapshot = buildTableSchema(this.name, table.rows, table.dimension)
    return {
      name: this.name,
      rows: table.rows.map(row => ({ ...row })),
      version: table.version,
      ...(table.dimension === undefined ? {} : { dimension: table.dimension }),
      schemaNames: snapshot.names,
    }
  }

  private mutate(action: (state: MobileVectorState, table: StoredTable) => void): void {
    const state = readStateFile(this.mConnection.stateFile)
    const table = state.tables[this.name]
    if (!table) throw new Error(`TABLE_NOT_FOUND:${this.name}`)
    action(state, table)
    table.version += 1
    writeStateFile(this.mConnection.stateFile, state)
  }

  async delete(filter: string): Promise<void> {
    this.mutate((_state, table) => {
      table.rows = table.rows.filter(row => !matchesFilter(row, filter))
    })
  }

  async add(records: readonly StoredRow[] | unknown): Promise<void> {
    if (!Array.isArray(records)) return
    this.mutate((_state, table) => {
      for (const record of records as StoredRow[]) table.rows.push({ ...record })
      if (table.dimension === undefined) {
        const vectorRow = table.rows.find(row => Array.isArray(row.vector))
        if (vectorRow) table.dimension = (vectorRow.vector as unknown[]).length
      }
    })
  }

  async addColumns(columns: ReadonlyArray<{ name: string; valueSql: string }>): Promise<void> {
    this.mutate((_state, table) => {
      for (const column of columns) {
        for (const row of table.rows) {
          if (column.name in row && row[column.name] !== undefined) continue
          const sql = column.valueSql.trim().toUpperCase()
          if (sql.includes('NULL')) row[column.name] = null
          else if (sql === "'UNKNOWN'") row[column.name] = 'unknown'
          else row[column.name] = evaluateExpression(row, column.valueSql)
        }
      }
    })
  }

  async update(options: { where: string; values: StoredRow }): Promise<void> {
    this.mutate((_state, table) => {
      for (const row of table.rows) {
        if (matchesFilter(row, options.where)) Object.assign(row, options.values)
      }
    })
  }

  mergeInsert(key: string) {
    let deleteOptions: { where?: string } | undefined
    let insertAll = false
    const execute = async (records: readonly StoredRow[]): Promise<void> => {
      this.mutate((_state, table) => {
        const incoming = new Map(records.map(record => [String(record[key]), record]))
        const matched = new Set<string>()
        const kept: StoredRow[] = []
        for (const row of table.rows) {
          const id = String(row[key])
          if (incoming.has(id)) {
            matched.add(id)
            kept.push(row)
          } else if (deleteOptions && matchesFilter(row, deleteOptions.where ?? 'true')) {
            continue
          } else kept.push(row)
        }
        if (insertAll) {
          for (const [id, record] of incoming) if (!matched.has(id)) kept.push({ ...record })
        }
        table.rows = kept
      })
    }
    const builder = {
      whenNotMatchedInsertAll: () => { insertAll = true; return builder },
      whenNotMatchedBySourceDelete: (options: { where?: string }) => { deleteOptions = options; return builder },
      execute,
    }
    return builder
  }
}

export class MemoryTable extends BaseJsonTable {
  readonly name: string
  private readonly mRows: StoredRow[]
  private readonly mDimension?: number

  constructor(name: string, rows: readonly StoredRow[], dimension?: number) {
    super()
    this.name = name
    this.mRows = rows.map(row => ({ ...row }))
    this.mDimension = dimension
  }

  snapshot(): TableSnapshot & { schemaNames: string[] } {
    const snapshot = buildTableSchema(this.name, this.mRows, this.mDimension)
    return {
      name: this.name,
      rows: this.mRows,
      version: 0,
      ...(this.mDimension === undefined ? {} : { dimension: this.mDimension }),
      schemaNames: snapshot.names,
    }
  }
}

/** 用内存行数据构造一个只读表，供全文检索等读取 */
export function createMemoryTable(name: string, rows: readonly StoredRow[], dimension?: number): MemoryTable {
  return new MemoryTable(name, rows, dimension)
}

export class OpenLanceConnection {
  readonly directory: string
  readonly stateFile: string

  constructor(directory: string) {
    this.directory = path.resolve(directory)
    this.stateFile = stateFileForStorageRoot(storageRootForDirectory(directory))
  }

  async tableNames(): Promise<string[]> {
    return Object.keys(readStateFile(this.stateFile).tables)
  }

  async openTable(name: string): Promise<JsonTable> {
    const state = readStateFile(this.stateFile)
    if (!state.tables[name]) throw new Error(`TABLE_NOT_FOUND:${name}`)
    return new JsonTable(this, name)
  }

  async createTable(name: string, records: readonly StoredRow[] | { toArray?: () => StoredRow[]; schema?: unknown } | unknown, options?: { mode?: string; schema?: unknown }): Promise<JsonTable> {
    const state = readStateFile(this.stateFile)
    if (state.tables[name] && options?.mode === 'create') throw new Error(`TABLE_ALREADY_EXISTS:${name}`)
    let rows: StoredRow[] = []
    let dimension: number | undefined
    if (Array.isArray(records)) {
      rows = (records as StoredRow[]).map(record => ({ ...record }))
    } else if (records && typeof records === 'object' && typeof (records as { toArray?: unknown }).toArray === 'function') {
      const arrowLike = records as { toArray: () => StoredRow[]; schema?: { fields?: Array<{ name: string; type?: { listSize?: number } }> } }
      rows = arrowLike.toArray().map(row => ({ ...row }))
      const vectorField = arrowLike.schema?.fields?.find(field => field.name === 'vector')
      if (typeof vectorField?.type?.listSize === 'number') dimension = vectorField.type.listSize
    }
    if (dimension === undefined && name.startsWith('chunks__space_')) {
      const vectorRow = rows.find(row => Array.isArray(row.vector))
      if (vectorRow) dimension = (vectorRow.vector as unknown[]).length
    }
    state.tables[name] = {
      version: 1,
      ...(dimension === undefined ? {} : { dimension }),
      rows,
    }
    writeStateFile(this.stateFile, state)
    return new JsonTable(this, name)
  }

  async dropTable(name: string): Promise<void> {
    const state = readStateFile(this.stateFile)
    if (!state.tables[name]) throw new Error(`TABLE_NOT_FOUND:${name}`)
    delete state.tables[name]
    writeStateFile(this.stateFile, state)
  }

  close(): void {}
}

function resolveConnectDirectory(directory: string | undefined): string {
  return path.resolve(directory ?? '.')
}

/** 打开项目向量库（实际读写 mobile-vectors.json） */
export function openLanceDatabase(directory: string): Promise<OpenLanceConnection> {
  const resolved = resolveConnectDirectory(directory)
  fs.mkdirSync(resolved, { recursive: true })
  return Promise.resolve(new OpenLanceConnection(resolved))
}
