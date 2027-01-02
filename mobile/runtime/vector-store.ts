// Android 端知识库向量存储：用项目目录下 .ai-novel/mobile-vectors.json 保存文档、分块与各嵌入空间向量
import { ignoreFailure, ignoreFailureSync } from '../../src/shared/ignore-failure'
import { assertKnowledgeSourceIdle, withKnowledgeSourceGate } from '../../electron/services/knowledge-source-gate'
import { knowledgeFailureCode } from '../../electron/services/knowledge-base-failure'
import { queueKnowledgeTidy, tidyKnowledgeTables, type KnowledgeTables } from '../../electron/services/knowledge-tidy'
import { searchWords } from '../../electron/services/knowledge-word-search'
import { getProjectDataRoot } from '../../electron/services/project-data-locator'
import { isKnowledgeMaterialRole, type KnowledgeMaterialRole } from '../../src/shared/knowledge-document-role'
import { CANONICAL_PROJECT_DIRECTORY } from '../../src/shared/project-format'
import { firstOfEach } from '../../src/shared/full-text-search'
import { textKnowledgeQuery, knowledgeTerms } from '../../src/shared/knowledge-query'
import { fuseRecall } from '../../src/shared/knowledge-recall'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import {
  createMemoryTable,
  openLanceDatabase,
  readVectorState,
  stateFileForStorageRoot,
  writeVectorState,
  type MobileVectorState,
  type OpenLanceConnection,
  type StoredRow,
  type StoredTable,
} from './lance-database'

export interface ChunkRecord {
  [key: string]: unknown
  id: string
  docId: string
  fileName: string
  chapterNumber?: number
  chapterTitle?: string
  text: string
  vector?: number[]
  chunkIndex: number
  totalChunks: number
  importedAt: string
  corpusKind: KnowledgeCorpusKind
}

export type KnowledgeCorpusKind = 'reference' | 'project-knowledge' | 'unknown'

export interface DocumentInfo {
  [key: string]: unknown
  id: string
  fileName: string
  importedAt: string
  chunkCount: number
  filePath: string
  corpusKind: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
}

export interface PortableKnowledgeDocument {
  docId: string
  fileName: string
  corpusKind: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
  chunks: Array<{ chunkIndex: number; text: string }>
  copy?: KnowledgeCopy
}

export interface PortableKnowledgeSnapshot {
  version: 1
  documents: PortableKnowledgeDocument[]
}

export interface SearchResult {
  text: string
  score: number
  fileName: string
  docId: string
  corpusKind: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
}

export interface KBStats {
  documentCount: number
  totalChunks: number
  vectorDimension: number
}

export interface EmbeddingSpaceIdentity {
  modelFingerprint?: string
  distanceMetric?: string
}

export type KnownEmbeddingSpace = EmbeddingSpaceIdentity & { modelFingerprint: string }

export interface VectorQuery {
  queryVector: number[]
  embeddingSpace: KnownEmbeddingSpace
}

export interface EmbeddingVectors {
  vectors: number[][]
  embeddingSpace: KnownEmbeddingSpace
}

export type EmbeddingSpaceStatus = 'active' | 'building' | 'inactive'

export interface EmbeddingSpace {
  generation: number
  tableName: string
  modelFingerprint: string
  vectorDimension: number
  distanceMetric: string
  status: EmbeddingSpaceStatus
  createdAt: string
}

export interface EmbeddingSpaceRegistry {
  version: 1
  activeGeneration: number | null
  spaces: EmbeddingSpace[]
}

export type IncrementalEmbeddingPlan = { mode: 'text-only' } | { mode: 'embed'; vectorDimension?: number }

export interface EmbeddingRebuildRound {
  space: EmbeddingSpace
  total: number
  missing: string[]
}

export interface ChunkText {
  id: string
  text: string
}
export interface EmbeddedChunk {
  id: string
  vector: number[]
}

export interface RankedHits<T> {
  topK: number
  ranked: (count: number, staleDocumentIds: ReadonlySet<unknown>) => Promise<readonly T[]>
  documentId: (hit: T) => unknown
  distinct?: (hits: readonly T[]) => readonly T[]
}

const TABLE_NAME = 'chunks'
const DOCS_TABLE_NAME = 'documents'
const EMBEDDING_TABLE_PREFIX = 'chunks__space_'
const EMBEDDING_REGISTRY_FILE = 'embedding-spaces.json'
const LEGACY_MODEL_FINGERPRINT = 'legacy:unknown'
const LEGACY_COMPAT_MODEL_PREFIX = 'legacy:dimension:'
const DEFAULT_DISTANCE_METRIC = 'l2'
export const KNOWLEDGE_COPY_MARKER = 'knowledge-copy:'

export interface KnowledgeCopy { content: string; indexedHash: string; edited: boolean; indexDirty: boolean }
const contentHash = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex')
const copyVerdicts = new Map<string, { mtimeMs: number; ctimeMs: number; size: number; ino: number; current: boolean }>()
const COPY_READS_IN_FLIGHT = 8
const copiesDirectory = (projectStorageRoot: string) => path.join(projectStorageRoot, 'knowledge-copies')
const copyFile = (directory: string, docId: string) => path.join(directory, `${contentHash(docId)}.json`)

function knowledgeCopyPath(projectStorageRoot: string, docId: string): string {
  const directory = copiesDirectory(projectStorageRoot)
  if (fs.existsSync(directory)) {
    const stat = fs.lstatSync(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('KNOWLEDGE_COPY_UNSAFE_PATH')
  }
  return copyFile(directory, docId)
}

export function readKnowledgeCopy(projectStorageRoot: string, docId: string): KnowledgeCopy | null {
  const file = knowledgeCopyPath(projectStorageRoot, docId)
  if (!fs.existsSync(file)) return null
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('KNOWLEDGE_COPY_UNSAFE_PATH')
  return parseKnowledgeCopy(fs.readFileSync(file, 'utf8') as string)
}

function parseKnowledgeCopy(text: string): KnowledgeCopy {
  const value = JSON.parse(text) as Partial<KnowledgeCopy>
  if (typeof value.content !== 'string' || typeof value.indexedHash !== 'string' || typeof value.edited !== 'boolean' || typeof value.indexDirty !== 'boolean') {
    throw new Error('KNOWLEDGE_COPY_INVALID')
  }
  return value as KnowledgeCopy
}

export function writeKnowledgeCopy(projectStorageRoot: string, docId: string, copy: KnowledgeCopy): void {
  const file = knowledgeCopyPath(projectStorageRoot, docId)
  copyVerdicts.delete(file)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(copy), { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(temporary, file)
  } finally {
    if (fs.existsSync(temporary)) fs.rmSync(temporary)
  }
}

export function removeKnowledgeCopy(projectStorageRoot: string, docId: string): void {
  const file = knowledgeCopyPath(projectStorageRoot, docId)
  copyVerdicts.delete(file)
  fs.rmSync(file, { force: true })
}

export function knowledgeCopyIndexed(copy: KnowledgeCopy): boolean {
  return !copy.indexDirty && contentHash(copy.content) === copy.indexedHash
}

function indexMatchesCopy(text: string): boolean {
  try { return knowledgeCopyIndexed(parseKnowledgeCopy(text)) }
  catch { return false }
}

async function copyIndexCurrent(file: string): Promise<boolean> {
  const stat = await fs.promises.lstat(file).catch(() => undefined)
  if (!stat?.isFile() || stat.nlink !== 1) {
    copyVerdicts.delete(file)
    return false
  }
  const known = copyVerdicts.get(file)
  if (known?.mtimeMs === stat.mtimeMs && known.ctimeMs === stat.ctimeMs && known.size === stat.size && known.ino === stat.ino) return known.current
  const text = await fs.promises.readFile(file, 'utf8').catch(() => undefined)
  if (typeof text !== 'string') return false
  const current = indexMatchesCopy(text)
  copyVerdicts.set(file, { mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, size: stat.size, ino: stat.ino, current })
  return current
}

export async function staleCopyDocuments<T extends { id: unknown; filePath: unknown }>(projectStorageRoot: string, documents: readonly T[]): Promise<T[]> {
  const copies = documents.filter(doc => typeof doc.filePath === 'string' && doc.filePath.startsWith(KNOWLEDGE_COPY_MARKER))
  if (!copies.length) return []
  const directory = copiesDirectory(projectStorageRoot)
  const folder = await fs.promises.lstat(directory).catch(() => undefined)
  if (!folder?.isDirectory()) return copies
  const current: boolean[] = []
  for (let start = 0; start < copies.length; start += COPY_READS_IN_FLIGHT) {
    current.push(...await Promise.all(copies.slice(start, start + COPY_READS_IN_FLIGHT).map(doc => copyIndexCurrent(copyFile(directory, String(doc.id))))))
  }
  return copies.filter((_, index) => !current[index])
}

export async function currentCopyHits<T>(
  projectStorageRoot: string,
  documents: readonly { id: unknown; filePath: unknown }[],
  { topK, ranked, documentId, distinct = hits => hits }: RankedHits<T>,
): Promise<readonly T[]> {
  const checked = new Set<unknown>(), stale = new Set<unknown>()
  for (let count = topK; ; count *= 2) {
    const hits = await ranked(count, stale)
    const unchecked = new Set(hits.map(documentId).filter(id => !checked.has(id)))
    const found = unchecked.size ? await staleCopyDocuments(projectStorageRoot, documents.filter(({ id }) => unchecked.has(id))) : []
    for (const { id } of found) stale.add(id)
    for (const id of unchecked) checked.add(id)
    const current = distinct(hits.filter(hit => !stale.has(documentId(hit))))
    const mayHaveMore = hits.length >= count
    if (current.length >= topK || !mayHaveMore) return current.slice(0, topK)
  }
}

// ===== 连接与迁移闸门 =====

const connectionPool = new Map<string, OpenLanceConnection>()
const connectionExposure = new Set<string>()
const migrationFences = new Set<string>()

function migrationProjectKey(projectPath: string): string {
  const resolved = path.resolve(projectPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function closeVectorStoreForMigration(projectPath: string): { closed: true; release: () => void } {
  assertKnowledgeSourceIdle(path.join(path.resolve(projectPath), CANONICAL_PROJECT_DIRECTORY))
  const key = migrationProjectKey(projectPath)
  if (connectionExposure.has(key) || migrationFences.has(key)) throw new Error('VECTOR_MIGRATION_BUSY_OR_HANDLES_UNPROVEN')
  migrationFences.add(key)
  let released = false
  return { closed: true, release: () => { if (!released) { released = true; migrationFences.delete(key) } } }
}

function assertNotFenced(projectPath: string): void {
  const key = migrationProjectKey(projectPath)
  if (migrationFences.has(key)) throw new Error('VECTOR_MIGRATION_FENCED')
  connectionExposure.add(key)
}

const embeddingTableCreationOwners = new Set<string>()

function databasePath(projectPath: string): string {
  return path.join(getProjectDataRoot(projectPath), 'lancedb')
}

function registryPath(projectPath: string): string {
  return path.join(getProjectDataRoot(projectPath), EMBEDDING_REGISTRY_FILE)
}

export async function getConnection(projectPath: string): Promise<OpenLanceConnection> {
  if (migrationFences.has(migrationProjectKey(projectPath))) throw new Error('VECTOR_MIGRATION_FENCED')
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => getConnectionInternal(projectPath))
}

async function getConnectionInternal(projectPath: string): Promise<OpenLanceConnection> {
  if (migrationFences.has(migrationProjectKey(projectPath))) throw new Error('VECTOR_MIGRATION_FENCED')
  const dbPath = databasePath(projectPath)
  connectionExposure.add(migrationProjectKey(projectPath))
  const cached = connectionPool.get(dbPath)
  if (cached) return cached
  fs.mkdirSync(dbPath, { recursive: true })
  const db = await openLanceDatabase(dbPath)
  connectionPool.set(dbPath, db)
  return db
}

const LINK_UNSUPPORTED_CODES = new Set(['EISDIR', 'ENOTSUP'])

export function knowledgeStoreSupportsCommits(projectPath: string): boolean {
  const directory = path.join(getProjectDataRoot(projectPath), 'temp')
  fs.mkdirSync(directory, { recursive: true })
  const source = path.join(directory, `.link-probe-${randomUUID()}`)
  const link = `${source}.link`
  fs.writeFileSync(source, '')
  let failure: NodeJS.ErrnoException | undefined
  try { fs.linkSync(source, link) } catch (error) { failure = error as NodeJS.ErrnoException }
  for (const file of failure ? [source] : [link, source]) {
    ignoreFailureSync(`Failed to remove hard-link probe ${file}`, () => fs.unlinkSync(file))
  }
  if (failure && !LINK_UNSUPPORTED_CODES.has(failure.code ?? '')) throw failure
  return !failure
}

export function closeConnection(projectPath: string): void {
  assertKnowledgeSourceIdle(path.join(path.resolve(projectPath), CANONICAL_PROJECT_DIRECTORY))
  const dbPath = path.join(path.resolve(projectPath), CANONICAL_PROJECT_DIRECTORY, 'lancedb')
  const connection = connectionPool.get(dbPath)
  connectionPool.delete(dbPath)
  connection?.close()
}

// ===== JSON 状态读写辅助 =====

function readRawFile(file: string): string | null {
  if (!fs.existsSync(file)) return null
  return String(fs.readFileSync(file, 'utf8'))
}

function restoreRawFile(file: string, content: string | null): void {
  if (content === null) {
    if (fs.existsSync(file)) fs.rmSync(file, { force: true })
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
}

function ensureLancedbDirectory(storageRoot: string): void {
  fs.mkdirSync(path.join(storageRoot, 'lancedb'), { recursive: true })
}

function loadProjectState(projectPath: string): { root: string; state: MobileVectorState } {
  const root = getProjectDataRoot(projectPath)
  ensureLancedbDirectory(root)
  return { root, state: readVectorState(root) }
}

function tableNamesOf(state: MobileVectorState): string[] {
  return Object.keys(state.tables)
}

function touchTable(table: StoredTable): void {
  table.version += 1
}

function ensureTable(state: MobileVectorState, name: string, dimension?: number): StoredTable {
  const existing = state.tables[name]
  if (existing) return existing
  const table: StoredTable = { version: 1, ...(dimension === undefined ? {} : { dimension }), rows: [] }
  state.tables[name] = table
  return table
}

function vectorDimensionOfTable(state: MobileVectorState, tableName: string): number | undefined {
  const table = state.tables[tableName]
  if (!table) return undefined
  if (typeof table.dimension === 'number' && table.dimension > 0) return table.dimension
  for (const row of table.rows) {
    if (Array.isArray(row.vector) && row.vector.length > 0) return row.vector.length
  }
  return undefined
}

function persistStateAndRegistry(
  projectPath: string,
  storageRoot: string,
  state: MobileVectorState,
  registry: EmbeddingSpaceRegistry | undefined,
  writeRegistryFile: boolean,
): void {
  const stateFile = stateFileForStorageRoot(storageRoot)
  const regFile = registryPath(projectPath)
  const beforeState = readRawFile(stateFile)
  const beforeRegistry = readRawFile(regFile)
  try {
    writeVectorState(storageRoot, state)
    if (writeRegistryFile && registry) writeRegistry(projectPath, registry)
  } catch (error) {
    restoreRawFile(stateFile, beforeState)
    restoreRawFile(regFile, beforeRegistry)
    throw error
  }
}

// ===== 校验与身份换算 =====

function normalizedIdentity(identity: KnownEmbeddingSpace): Required<EmbeddingSpaceIdentity> {
  const modelFingerprint = identity.modelFingerprint.trim()
  if (!modelFingerprint) throw new Error('EMBEDDING_MODEL_NOT_CONFIGURED')
  return {
    modelFingerprint,
    distanceMetric: identity.distanceMetric?.trim().toLowerCase() || DEFAULT_DISTANCE_METRIC,
  }
}

function validateVectorsForChunks(chunks: readonly unknown[], vectors?: unknown): { vectors?: number[][]; dimension?: number; error?: string } {
  if (vectors === undefined) return {}
  if (!Array.isArray(vectors)) return { error: 'EMBEDDING_RESPONSE_INVALID' }
  if (vectors.length !== chunks.length) return { error: 'EMBEDDING_RESPONSE_INVALID' }
  if (vectors.length === 0) return { error: 'EMBEDDING_RESPONSE_INVALID' }

  let dimension: number | undefined
  const normalized: number[][] = []
  for (let index = 0; index < vectors.length; index += 1) {
    const vector = vectors[index]
    if (!Array.isArray(vector) || vector.length === 0) return { error: 'EMBEDDING_RESPONSE_INVALID' }
    if (dimension === undefined) dimension = vector.length
    else if (vector.length !== dimension) return { error: 'EMBEDDING_RESPONSE_INVALID' }
    const values: number[] = []
    for (const value of vector) {
      if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) return { error: 'EMBEDDING_RESPONSE_INVALID' }
      values.push(value)
    }
    normalized.push(values)
  }
  return { vectors: normalized, dimension }
}

function validateChunks(chunks: unknown): chunks is string[] {
  return Array.isArray(chunks) && chunks.length > 0 && chunks.every(chunk => typeof chunk === 'string')
}

function asNumberArray(value: unknown): number[] | undefined {
  if (Array.isArray(value)) return value.filter((entry): entry is number => typeof entry === 'number')
  if (value && typeof value === 'object' && 'toArray' in value && typeof value.toArray === 'function') {
    return asNumberArray((value as { toArray: () => unknown }).toArray())
  }
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    return Array.from(value as unknown as ArrayLike<number>)
  }
  return undefined
}

function vectorIsUsable(value: unknown, dimension?: number): boolean {
  const vector = asNumberArray(value)
  return vector !== undefined
    && vector.length > 0
    && (dimension === undefined || vector.length === dimension)
    && vector.every(Number.isFinite)
}

// ===== 嵌入空间注册表 =====

function emptyRegistry(): EmbeddingSpaceRegistry {
  return { version: 1, activeGeneration: null, spaces: [] }
}

export function validateRegistry(value: unknown): EmbeddingSpaceRegistry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('EMBEDDING_SPACE_REGISTRY_INVALID')
  }
  const candidate = value as Partial<EmbeddingSpaceRegistry>
  if (candidate.version !== 1 || !Array.isArray(candidate.spaces)) {
    throw new Error('EMBEDDING_SPACE_REGISTRY_INVALID')
  }
  const spaces = candidate.spaces.map((space) => {
    if (
      !space
      || typeof space.generation !== 'number'
      || !Number.isInteger(space.generation)
      || space.generation < 0
      || typeof space.tableName !== 'string'
      || !space.tableName
      || typeof space.modelFingerprint !== 'string'
      || !space.modelFingerprint
      || typeof space.vectorDimension !== 'number'
      || !Number.isInteger(space.vectorDimension)
      || space.vectorDimension <= 0
      || typeof space.distanceMetric !== 'string'
      || !space.distanceMetric
      || !['active', 'building', 'inactive'].includes(space.status)
      || typeof space.createdAt !== 'string'
    ) {
      throw new Error('EMBEDDING_SPACE_REGISTRY_INVALID')
    }
    return { ...space }
  })
  const activeGeneration = candidate.activeGeneration ?? null
  if (activeGeneration !== null && (!Number.isInteger(activeGeneration) || !spaces.some(space => space.generation === activeGeneration))) {
    throw new Error('EMBEDDING_SPACE_REGISTRY_INVALID')
  }
  return { version: 1, activeGeneration, spaces }
}

function readRegistry(projectPath: string): EmbeddingSpaceRegistry | undefined {
  const filePath = registryPath(projectPath)
  if (!fs.existsSync(filePath)) return undefined
  try {
    return validateRegistry(JSON.parse(String(fs.readFileSync(filePath, 'utf8'))))
  } catch (error) {
    throw new Error('EMBEDDING_SPACE_REGISTRY_INVALID', { cause: error })
  }
}

function writeRegistry(projectPath: string, registry: EmbeddingSpaceRegistry): void {
  const filePath = registryPath(projectPath)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
    fs.renameSync(temporaryPath, filePath)
  } finally {
    if (fs.existsSync(temporaryPath)) fs.rmSync(temporaryPath, { force: true })
  }
}

const embeddingTableName = (generation: number) => `${EMBEDDING_TABLE_PREFIX}${generation}`
const SPACE_PREFERENCE: readonly EmbeddingSpaceStatus[] = ['active', 'building', 'inactive']

function spacesForIdentity(
  registry: EmbeddingSpaceRegistry,
  identity: Required<EmbeddingSpaceIdentity>,
  dimension?: number,
): EmbeddingSpace[] {
  const candidates = registry.spaces.filter(space => (
    space.modelFingerprint === identity.modelFingerprint
    && space.distanceMetric === identity.distanceMetric
    && (dimension === undefined || space.vectorDimension === dimension)
  ))
  return SPACE_PREFERENCE.flatMap(status => candidates.filter(candidate => candidate.status === status))
}

function spaceForIdentity(
  registry: EmbeddingSpaceRegistry,
  identity: Required<EmbeddingSpaceIdentity>,
  dimension?: number,
): EmbeddingSpace | undefined {
  return spacesForIdentity(registry, identity, dimension)[0]
}

function nextSpace(registry: EmbeddingSpaceRegistry, identity: Required<EmbeddingSpaceIdentity>, dimension: number): EmbeddingSpace {
  const generation = Math.max(0, ...registry.spaces.map(space => space.generation)) + 1
  return {
    generation,
    tableName: embeddingTableName(generation),
    modelFingerprint: identity.modelFingerprint,
    distanceMetric: identity.distanceMetric,
    vectorDimension: dimension,
    status: 'building',
    createdAt: new Date().toISOString(),
  }
}

function activeSpace(registry: EmbeddingSpaceRegistry): EmbeddingSpace | undefined {
  return registry.activeGeneration === null
    ? undefined
    : registry.spaces.find(space => space.generation === registry.activeGeneration)
}

function indexedSpaceForIdentity(registry: EmbeddingSpaceRegistry, identity: KnownEmbeddingSpace): EmbeddingSpace | undefined {
  const space = spaceForIdentity(registry, normalizedIdentity(identity))
  return space?.status === 'inactive' ? undefined : space
}

function embeddingTableCommitted(state: MobileVectorState, tableName: string): boolean {
  return state.tables[tableName] !== undefined
}

function inferLegacyRegistry(state: MobileVectorState, tableNames: readonly string[]): EmbeddingSpaceRegistry {
  const registry = emptyRegistry()
  if (tableNames.includes(TABLE_NAME)) {
    const dimension = vectorDimensionOfTable(state, TABLE_NAME)
    if (dimension !== undefined) {
      registry.activeGeneration = 0
      registry.spaces.push({
        generation: 0,
        tableName: TABLE_NAME,
        modelFingerprint: LEGACY_MODEL_FINGERPRINT,
        vectorDimension: dimension,
        distanceMetric: DEFAULT_DISTANCE_METRIC,
        status: 'active',
        createdAt: new Date().toISOString(),
      })
    }
  }
  return registry
}

function storedRegistry(projectPath: string, state: MobileVectorState, tableNames: readonly string[]): EmbeddingSpaceRegistry | undefined {
  const stored = readRegistry(projectPath)
  if (!stored) return undefined
  const ownsTable = ({ generation, tableName }: EmbeddingSpace) => tableName === embeddingTableName(generation)
    && stored.spaces.filter(space => space.tableName === tableName).length === 1
  const unusable = stored.spaces.filter(space => space.status === 'building'
    && !(ownsTable(space) && tableNames.includes(space.tableName) && embeddingTableCommitted(state, space.tableName)))
  if (unusable.length === 0) return stored
  let stateChanged = false
  for (const { tableName } of unusable.filter(ownsTable)) {
    if (state.tables[tableName]) {
      delete state.tables[tableName]
      stateChanged = true
    }
  }
  if (stateChanged) {
    try { writeVectorState(getProjectDataRoot(projectPath), state) }
    catch (error) { console.warn('[AI Novel VectorStore] 剪掉已删的嵌入表后写回失败', error) }
  }
  const pruned = { ...stored, spaces: stored.spaces.filter(space => !unusable.includes(space)) }
  try { writeRegistry(projectPath, pruned) }
  catch (error) { console.warn('[AI Novel VectorStore] 剪掉已删的嵌入代际后写回失败', error) }
  return pruned
}

function loadOrRegisterLegacyRegistry(
  projectPath: string,
  state: MobileVectorState,
  tableNames: readonly string[],
): EmbeddingSpaceRegistry {
  const stored = storedRegistry(projectPath, state, tableNames)
  if (stored) return stored
  const registry = inferLegacyRegistry(state, tableNames)
  if (registry.spaces.length > 0) writeRegistry(projectPath, registry)
  return registry
}

export async function getEmbeddingSpaces(projectPath: string): Promise<EmbeddingSpaceRegistry> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => getEmbeddingSpacesInternal(projectPath))
}

async function getEmbeddingSpacesInternal(projectPath: string): Promise<EmbeddingSpaceRegistry> {
  assertNotFenced(projectPath)
  const { state } = loadProjectState(projectPath)
  const tableNames = tableNamesOf(state)
  const registry = loadOrRegisterLegacyRegistry(projectPath, state, tableNames)
  return {
    ...registry,
    spaces: registry.spaces.map(space => ({ ...space })),
  }
}

// ===== 向量表与完整性辅助 =====

function idsWithVectors(state: MobileVectorState, space: EmbeddingSpace): unknown[] {
  const table = state.tables[space.tableName]
  if (!table) return []
  if (vectorDimensionOfTable(state, space.tableName) !== space.vectorDimension) return []
  return table.rows.filter(row => row.vector !== null && row.vector !== undefined).map(row => row.id)
}

function canonicalChunkIds(state: MobileVectorState): string[] {
  return (state.tables[TABLE_NAME]?.rows ?? []).map(row => row.id as string)
}

function completeForCanonicalTable(state: MobileVectorState, space: EmbeddingSpace): boolean {
  const canonicalIds = canonicalChunkIds(state)
  const vectorIds = idsWithVectors(state, space)
  const table = state.tables[space.tableName]
  if (!table) return false
  if (
    canonicalIds.length !== vectorIds.length
    || table.rows.length !== vectorIds.length
    || canonicalIds.some(id => typeof id !== 'string' || !id)
    || vectorIds.some(id => typeof id !== 'string' || !id)
    || new Set(canonicalIds).size !== canonicalIds.length
    || new Set(vectorIds).size !== vectorIds.length
  ) {
    return false
  }
  const vectorIdSet = new Set(vectorIds)
  return canonicalIds.every(id => vectorIdSet.has(id))
}

function verifyQueryableEmbeddingSpace(state: MobileVectorState, space: EmbeddingSpace): boolean {
  const table = state.tables[space.tableName]
  if (!table || table.rows.length === 0) return false
  const probe = asNumberArray(table.rows[0]?.vector)
  return !!probe && vectorIsUsable(probe, space.vectorDimension)
}

function removeEmptyUnregisteredTable(state: MobileVectorState, tableName: string): void {
  const table = state.tables[tableName]
  if (!table) return
  if (table.rows.length > 0) throw new Error('EMBEDDING_SPACE_UNREGISTERED_DATA')
  delete state.tables[tableName]
}

function cleanupOwnedTableCreation(
  projectPath: string,
  state: MobileVectorState,
  tableName: string,
): void {
  const registry = readRegistry(projectPath)
  if (registry?.spaces.some(space => space.tableName === tableName)) return
  if (state.tables[tableName]) delete state.tables[tableName]
}

function createOwnedEmbeddingTable(
  projectPath: string,
  state: MobileVectorState,
  space: EmbeddingSpace,
  records: ReadonlyArray<StoredRow>,
  dimension: number,
): void {
  const ownershipKey = `${getProjectDataRoot(projectPath)}\0${space.tableName}`
  if (embeddingTableCreationOwners.has(ownershipKey)) throw new Error('EMBEDDING_SPACE_BUSY')
  embeddingTableCreationOwners.add(ownershipKey)
  try {
    removeEmptyUnregisteredTable(state, space.tableName)
    try {
      state.tables[space.tableName] = {
        version: 1,
        dimension,
        rows: records.map(record => ({ ...record })),
      }
    } catch (error) {
      cleanupOwnedTableCreation(projectPath, state, space.tableName)
      throw error
    }
  } finally {
    embeddingTableCreationOwners.delete(ownershipKey)
  }
}

function appendRowsToTable(state: MobileVectorState, tableName: string, records: ReadonlyArray<StoredRow>, dimension?: number): void {
  if (records.length === 0 && state.tables[tableName]) return
  const table = ensureTable(state, tableName, dimension)
  if (dimension !== undefined && table.dimension === undefined) table.dimension = dimension
  for (const record of records) table.rows.push({ ...record })
  if (records.length > 0) touchTable(table)
}

function writeDocumentInfo(state: MobileVectorState, docInfo: DocumentInfo): void {
  const table = ensureTable(state, DOCS_TABLE_NAME)
  table.rows.push({ ...docInfo })
  touchTable(table)
}

function appendCanonicalRecords(state: MobileVectorState, records: ReadonlyArray<ChunkRecord>): void {
  if (records.length === 0) return
  const table = ensureTable(state, TABLE_NAME)
  for (const record of records) table.rows.push({ ...record })
  touchTable(table)
}

// ===== 检索与重建辅助 =====

export async function getCanonicalChunksForEmbeddingRebuild(projectPath: string): Promise<ChunkText[]> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => {
    assertNotFenced(projectPath)
    const { state } = loadProjectState(projectPath)
    if (!tableNamesOf(state).includes(TABLE_NAME)) return []
    return (state.tables[TABLE_NAME]?.rows ?? []).map(row => ({ id: row.id as string, text: row.text as string }))
  })
}

function canonicalChunkTexts(state: MobileVectorState, ids: readonly string[]): ChunkText[] {
  const wanted = new Set(ids)
  return (state.tables[TABLE_NAME]?.rows ?? [])
    .filter(row => wanted.has(row.id as string))
    .map(row => ({ id: row.id as string, text: row.text as string }))
}

export function chunkTextsInTurn(projectPath: string, ids: readonly string[], batchSize: number): () => Promise<ChunkText[]> {
  const unsent = new Set(ids)
  let texts: ChunkText[] = []
  let readAt: number | undefined
  return () => withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    assertNotFenced(projectPath)
    const { state } = loadProjectState(projectPath)
    const table = state.tables[TABLE_NAME]
    if (!table) throw new Error(`TABLE_NOT_FOUND:${TABLE_NAME}`)
    const version = table.version
    if (version !== readAt) {
      texts = []
      for (const row of table.rows) {
        if (unsent.has(row.id as string)) texts.push({ id: row.id as string, text: row.text as string })
      }
      readAt = version
    }
    const batch = texts.splice(0, batchSize)
    for (const { id } of batch) unsent.delete(id)
    return batch
  })
}

function vectorisedIdsForSpace(state: MobileVectorState, space: EmbeddingSpace | undefined): Set<string> {
  if (!space) return new Set()
  return new Set(idsWithVectors(state, space) as string[])
}

export async function getEmbeddingProbe(
  projectPath: string,
  embeddingSpace: KnownEmbeddingSpace,
): Promise<{ chunk: { id: string; text: string }; total: number; missing: number } | undefined> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    assertNotFenced(projectPath)
    const { state } = loadProjectState(projectPath)
    const tableNames = tableNamesOf(state)
    if (!tableNames.includes(TABLE_NAME)) return undefined
    const registry = storedRegistry(projectPath, state, tableNames) ?? emptyRegistry()
    const ids = canonicalChunkIds(state)
    if (ids.length === 0) return undefined
    const space = indexedSpaceForIdentity(registry, embeddingSpace)
    const currentNames = tableNamesOf(state)
    const vectorised = vectorisedIdsForSpace(state, space && currentNames.includes(space.tableName) ? space : undefined)
    const missing = ids.filter(id => !vectorised.has(id))
    const [chunk] = canonicalChunkTexts(state, [missing[0] ?? ids[0]])
    return { chunk, total: ids.length, missing: missing.length }
  })
}

export async function planIncrementalEmbedding(
  projectPath: string,
  embeddingSpace: KnownEmbeddingSpace,
): Promise<IncrementalEmbeddingPlan> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    assertNotFenced(projectPath)
    const identity = normalizedIdentity(embeddingSpace)
    const { state } = loadProjectState(projectPath)
    const tableNames = tableNamesOf(state)
    const registry = readRegistry(projectPath) ?? inferLegacyRegistry(state, tableNames)
    const space = spaceForIdentity(registry, identity)
    const active = activeSpace(registry)
    if (active) {
      return active === space && tableNames.includes(active.tableName)
        ? { mode: 'embed', vectorDimension: active.vectorDimension }
        : { mode: 'text-only' }
    }
    if (tableNames.includes(TABLE_NAME) && (state.tables[TABLE_NAME]?.rows.length ?? 0) > 0) return { mode: 'text-only' }
    if (registry.spaces.length === 0) return { mode: 'embed' }
    return space && tableNames.includes(space.tableName)
      ? { mode: 'embed', vectorDimension: space.vectorDimension }
      : { mode: 'text-only' }
  })
}

export function usableVectors(texts: readonly string[], vectors: unknown, dimension?: number): number[][] {
  const validation = validateVectorsForChunks(texts, vectors)
  if (!validation.vectors || (dimension !== undefined && validation.dimension !== dimension)) throw new Error('EMBEDDING_RESPONSE_INVALID')
  return validation.vectors
}

function reconciledVectorIds(
  state: MobileVectorState,
  space: EmbeddingSpace,
  canonicalIds: ReadonlySet<string>,
): Set<string> | undefined {
  const table = state.tables[space.tableName]
  if (!table) return undefined
  if (vectorDimensionOfTable(state, space.tableName) !== space.vectorDimension) return undefined
  const vectorised = vectorisedIdsForSpace(state, space)
  const orphans = [...vectorised].filter(id => !canonicalIds.has(id))
  if (orphans.length > 0) {
    if (space.status === 'active') return undefined
    const orphanSet = new Set(orphans)
    table.rows = table.rows.filter(row => !orphanSet.has(row.id as string))
    touchTable(table)
    for (const id of orphans) vectorised.delete(id)
  }
  return table.rows.length === vectorised.size ? vectorised : undefined
}

function discardSpaces(
  state: MobileVectorState,
  registry: EmbeddingSpaceRegistry,
  unwanted: readonly EmbeddingSpace[],
): void {
  const removed = new Set<EmbeddingSpace>()
  for (const space of unwanted) {
    if (!state.tables[space.tableName]) {
      console.warn('[AI Novel VectorStore] 删除没建完的嵌入表失败', space.tableName)
      continue
    }
    delete state.tables[space.tableName]
    removed.add(space)
  }
  if (removed.size === 0) return
  registry.spaces = registry.spaces.filter(space => !removed.has(space))
}

function resumableSpace(
  state: MobileVectorState,
  registry: EmbeddingSpaceRegistry,
  tableNames: readonly string[],
  identity: Required<EmbeddingSpaceIdentity>,
  dimension: number,
  canonicalIds: ReadonlySet<string>,
): { space: EmbeddingSpace; vectorised: Set<string> } | undefined {
  for (const space of spacesForIdentity(registry, identity, dimension)) {
    if (!tableNames.includes(space.tableName)) continue
    let vectorised: Set<string> | undefined
    try {
      vectorised = reconciledVectorIds(state, space, canonicalIds)
    } catch (error) {
      console.warn(`[AI Novel VectorStore] 向量表 ${space.tableName} 读不了，重新建一份:`, error)
      vectorised = undefined
    }
    if (vectorised && (vectorised.size < canonicalIds.size || verifyQueryableEmbeddingSpace(state, space))) {
      return { space, vectorised }
    }
    if (space.status === 'building') discardSpaces(state, registry, [space])
  }
  return undefined
}

function startSpace(
  state: MobileVectorState,
  registry: EmbeddingSpaceRegistry,
  identity: Required<EmbeddingSpaceIdentity>,
  dimension: number,
): EmbeddingSpace {
  const space = nextSpace(registry, identity, dimension)
  removeEmptyUnregisteredTable(state, space.tableName)
  state.tables[space.tableName] = { version: 1, dimension, rows: [] }
  registry.spaces.push(space)
  return space
}

function activateRebuiltSpace(
  state: MobileVectorState,
  registry: EmbeddingSpaceRegistry,
  space: EmbeddingSpace,
): void {
  const switching = registry.activeGeneration !== space.generation
  for (const candidate of registry.spaces) {
    if (candidate.generation === space.generation) candidate.status = 'active'
    else if (switching && candidate.status === 'active') candidate.status = 'inactive'
  }
  if (switching) registry.activeGeneration = space.generation
  discardSpaces(state, registry, registry.spaces.filter(({ status, modelFingerprint }) => (
    status === 'building' && (switching || modelFingerprint === space.modelFingerprint)
  )))
}

export async function openEmbeddingRebuild(
  projectPath: string,
  embeddingSpace: KnownEmbeddingSpace,
  vectorDimension: number,
): Promise<EmbeddingRebuildRound | undefined> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    assertNotFenced(projectPath)
    const identity = normalizedIdentity(embeddingSpace)
    const { root, state } = loadProjectState(projectPath)
    const tableNames = tableNamesOf(state)
    if (!tableNames.includes(TABLE_NAME)) return undefined
    const ids = canonicalChunkIds(state)
    if (ids.length === 0) return undefined
    const registry = loadOrRegisterLegacyRegistry(projectPath, state, tableNames)
    const canonicalIds = new Set(ids)
    const resumable = resumableSpace(state, registry, tableNames, identity, vectorDimension, canonicalIds)
    const { space, vectorised } = resumable
      ?? { space: startSpace(state, registry, identity, vectorDimension), vectorised: new Set<string>() }
    const missing = ids.filter(id => !vectorised.has(id))
    if (missing.length === 0) activateRebuiltSpace(state, registry, space)
    else if (space.status === 'inactive') {
      space.status = 'building'
    }
    persistStateAndRegistry(projectPath, root, state, registry, true)
    return { space, total: ids.length, missing }
  })
}

export async function storeRebuiltVectors(
  projectPath: string,
  space: EmbeddingSpace,
  embedded: readonly EmbeddedChunk[],
): Promise<number> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    assertNotFenced(projectPath)
    const { root, state } = loadProjectState(projectPath)
    const current = readRegistry(projectPath)?.spaces.find(({ generation, createdAt }) => generation === space.generation && createdAt === space.createdAt)
    if (!current || current.status === 'inactive') throw new Error('EMBEDDING_SPACE_CHANGED')
    const table = state.tables[space.tableName]
    if (!table) throw new Error(`TABLE_NOT_FOUND:${space.tableName}`)
    const vectors = new Map(embedded.map(({ id, vector }) => [id, vector]))
    const wantedIds = new Set(vectors.keys())
    const stored = new Set(table.rows.filter(row => wantedIds.has(row.id as string)).map(row => row.id as string))
    const rows = (state.tables[TABLE_NAME]?.rows ?? []).filter(row => wantedIds.has(row.id as string))
    const records = rows.filter(row => !stored.has(row.id as string)).map(row => ({ ...row, vector: vectors.get(row.id as string)! }))
    if (records.length > 0) {
      for (const record of records) table.rows.push({ ...record })
      touchTable(table)
    }
    persistStateAndRegistry(projectPath, root, state, undefined, false)
    return records.length
  })
}

export async function tidyRebuiltVectors(projectPath: string, tableName: string): Promise<void> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () =>
    tidyKnowledgeTables(projectPath, () => getConnection(projectPath), () => ({ text: [], vectors: [tableName] })))
}

// ===== 文档写入与替换 =====

interface EmbeddingWrite {
  space: EmbeddingSpace
  tableName: string
  newlyCreated: boolean
}

function finaliseEmbeddingWrite(
  state: MobileVectorState,
  registry: EmbeddingSpaceRegistry,
  write: EmbeddingWrite,
): boolean {
  if (registry.activeGeneration === write.space.generation) return false
  if (write.newlyCreated) registry.spaces.push(write.space)
  const complete = completeForCanonicalTable(state, write.space)
  const queryable = complete && verifyQueryableEmbeddingSpace(state, write.space)
  if (queryable) {
    for (const space of registry.spaces) {
      if (space.generation === write.space.generation) space.status = 'active'
      else if (space.status === 'active') space.status = 'inactive'
    }
    registry.activeGeneration = write.space.generation
  } else {
    write.space.status = 'building'
  }
  return true
}

export async function addChunks(
  projectPath: string,
  docId: string,
  fileName: string,
  chunks: string[],
  embedding?: EmbeddingVectors,
  filePath?: string,
  metadata?: {
    chapterNumber?: number
    chapterTitle?: string
    corpusKind?: KnowledgeCorpusKind
    materialRole?: KnowledgeMaterialRole
    supersedes?: (document: DocumentInfo) => boolean
    assertActive?: () => void
    onPublished?: () => void
  },
): Promise<{ success: boolean; chunkCount: number; removed?: string[]; error?: string }> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => addChunksInternal(projectPath, docId, fileName, chunks, embedding, filePath, metadata))
}

function writtenTables(names: readonly string[]): KnowledgeTables {
  return {
    text: names.filter(name => name === TABLE_NAME || name === DOCS_TABLE_NAME),
    vectors: names.filter(name => name.startsWith(EMBEDDING_TABLE_PREFIX)),
  }
}

async function addChunksInternal(
  projectPath: string,
  docId: string,
  fileName: string,
  chunks: string[],
  embedding?: EmbeddingVectors,
  filePath?: string,
  metadata?: {
    chapterNumber?: number
    chapterTitle?: string
    corpusKind?: KnowledgeCorpusKind
    materialRole?: KnowledgeMaterialRole
    supersedes?: (document: DocumentInfo) => boolean
    assertActive?: () => void
    onPublished?: () => void
  },
): Promise<{ success: boolean; chunkCount: number; removed?: string[]; error?: string }> {
  if (!validateChunks(chunks)) {
    return { success: false, chunkCount: 0, error: 'KNOWLEDGE_BASE_CHUNKS_INVALID' }
  }
  const validation = validateVectorsForChunks(chunks, embedding?.vectors)
  if (validation.error) {
    return { success: false, chunkCount: 0, error: validation.error }
  }

  try {
    assertNotFenced(projectPath)
    metadata?.assertActive?.()
    const { root, state } = loadProjectState(projectPath)
    const identity = embedding && normalizedIdentity(embedding.embeddingSpace)
    const now = new Date().toISOString()
    const corpusKind = metadata?.corpusKind ?? 'unknown'
    const canonicalRecords: ChunkRecord[] = chunks.map((text, index) => ({
      id: randomUUID(),
      docId,
      fileName,
      text,
      chunkIndex: index,
      totalChunks: chunks.length,
      importedAt: now,
      chapterNumber: metadata?.chapterNumber,
      chapterTitle: metadata?.chapterTitle,
      corpusKind,
    }))
    const tableNames = tableNamesOf(state)
    const registry = loadOrRegisterLegacyRegistry(projectPath, state, tableNames)
    let registryDirty = false
    let embeddingWrite: EmbeddingWrite | undefined

    if (identity && validation.vectors && validation.dimension !== undefined) {
      const existingSpace = spaceForIdentity(registry, identity, validation.dimension)
      const canonicalHasRows = tableNames.includes(TABLE_NAME)
        && (state.tables[TABLE_NAME]?.rows.length ?? 0) > 0
      if (!existingSpace && (registry.spaces.length > 0 || canonicalHasRows)) {
        const active = activeSpace(registry)
        console.warn('[AI Novel VectorStore] 导入的嵌入空间与现有索引不兼容，需要先显式重建', {
          incoming: { ...identity, vectorDimension: validation.dimension },
          active: active ? { modelFingerprint: active.modelFingerprint, vectorDimension: active.vectorDimension } : 'fts-only',
        })
        return { success: false, chunkCount: 0, error: 'EMBEDDING_SPACE_REINDEX_REQUIRED' }
      }
      const vectorRecords = canonicalRecords.map((record, index) => ({
        ...record,
        vector: validation.vectors![index]!,
      }))
      if (existingSpace) {
        const table = state.tables[existingSpace.tableName]
        if (!table) throw new Error(`TABLE_NOT_FOUND:${existingSpace.tableName}`)
        appendRowsToTable(state, existingSpace.tableName, vectorRecords, validation.dimension)
        embeddingWrite = { space: existingSpace, tableName: existingSpace.tableName, newlyCreated: false }
      } else {
        const space = nextSpace(registry, identity, validation.dimension)
        createOwnedEmbeddingTable(projectPath, state, space, vectorRecords, validation.dimension)
        embeddingWrite = { space, tableName: space.tableName, newlyCreated: true }
      }
    }

    const docInfo: DocumentInfo = {
      id: docId,
      fileName,
      importedAt: now,
      chunkCount: chunks.length,
      filePath: filePath || '',
      corpusKind,
      ...(metadata?.materialRole ? { materialRole: metadata.materialRole } : {}),
    }
    writeDocumentInfo(state, docInfo)
    appendCanonicalRecords(state, canonicalRecords)

    if (embeddingWrite) {
      registryDirty = finaliseEmbeddingWrite(state, registry, embeddingWrite)
    }

    metadata?.assertActive?.()
    persistStateAndRegistry(projectPath, root, state, registry, registryDirty)
    metadata?.onPublished?.()

    let removed: string[] | undefined
    if (metadata?.supersedes) {
      removed = []
      try {
        const fresh = loadProjectState(projectPath)
        removed = pruneSupersededDocuments(fresh.state, docInfo, metadata.supersedes)
        if (removed.length > 0) {
          persistStateAndRegistry(projectPath, fresh.root, fresh.state, undefined, false)
          for (const id of removed) {
            try { fs.rmSync(knowledgeCopyPath(getProjectDataRoot(projectPath), id), { force: true }) }
            catch (error) { console.warn('[AI Novel VectorStore] 资料已删除，副本文件没删掉:', error) }
          }
        }
      } catch (error) {
        console.warn('[AI Novel VectorStore] 新文档已保存，旧文档清理未完成:', error)
      }
    }
    await tidyKnowledgeTables(projectPath, () => getConnection(projectPath), writtenTables)
    return { success: true, chunkCount: chunks.length, ...(removed ? { removed } : {}) }
  } catch (error) {
    console.error('[AI Novel VectorStore] 写入失败:', error)
    return { success: false, chunkCount: 0, error: knowledgeFailureCode(error) }
  }
}

function pruneSupersededDocuments(
  state: MobileVectorState,
  docInfo: DocumentInfo,
  supersedes: (document: DocumentInfo) => boolean,
): string[] {
  const documents = (state.tables[DOCS_TABLE_NAME]?.rows ?? []).map(row => documentFromRow(row as DocumentRow))
  const oldIds = new Set(documents.filter(document => document.id !== docInfo.id && supersedes(document)).map(document => document.id))
  const knownIds = new Set(documents.map(document => document.id))
  const chunkRows = state.tables[TABLE_NAME]?.rows ?? []
  const sameSource = chunkRows.filter(row => row.fileName === docInfo.fileName && row.corpusKind === docInfo.corpusKind)
  for (const id of new Set(sameSource.map(row => String(row.docId)))) {
    if (knownIds.has(id)) continue
    const rows = chunkRows.filter(row => row.docId === id)
    if (rows.length > 0 && rows.every(row => row.fileName === docInfo.fileName && row.corpusKind === docInfo.corpusKind
      && typeof row.importedAt === 'string' && row.importedAt <= docInfo.importedAt)) oldIds.add(id)
  }
  const removed: string[] = []
  for (const id of oldIds) {
    let any = false
    const docsTable = state.tables[DOCS_TABLE_NAME]
    if (docsTable) {
      const before = docsTable.rows.length
      docsTable.rows = docsTable.rows.filter(row => row.id !== id)
      if (docsTable.rows.length !== before) { touchTable(docsTable); any = true }
    }
    const chunksTable = state.tables[TABLE_NAME]
    if (chunksTable) {
      const before = chunksTable.rows.length
      chunksTable.rows = chunksTable.rows.filter(row => row.docId !== id)
      if (chunksTable.rows.length !== before) { touchTable(chunksTable); any = true }
    }
    for (const [name, table] of Object.entries(state.tables)) {
      if (!name.startsWith(EMBEDDING_TABLE_PREFIX)) continue
      const before = table.rows.length
      table.rows = table.rows.filter(row => row.docId !== id)
      if (table.rows.length !== before) { touchTable(table); any = true }
    }
    if (any) removed.push(id)
  }
  return removed
}

function retireUnwritableSpace(projectPath: string, unwritable: readonly string[]): EmbeddingSpaceRegistry | undefined {
  if (unwritable.length === 0) return undefined
  const registry = readRegistry(projectPath)
  const active = registry && activeSpace(registry)
  if (!registry || !active || !unwritable.includes(active.tableName)) return undefined
  writeRegistry(projectPath, { ...registry, activeGeneration: null, spaces: registry.spaces.map(space => space === active ? { ...space, status: 'inactive' } : space) })
  return registry
}

export async function restoreFinalChapterChunks(
  projectPath: string, docId: string, fileName: string, chunks: string[],
  chapter: { chapterNumber: number; chapterTitle: string }, commitCopy: () => void,
  assertActive?: () => void,
): Promise<void> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    assertNotFenced(projectPath)
    assertActive?.()
    const root = getProjectDataRoot(projectPath)
    ensureLancedbDirectory(root)
    const beforeState = readRawFile(stateFileForStorageRoot(root))
    const beforeRegistry = readRawFile(registryPath(projectPath))
    try {
      const result = await addChunksInternal(projectPath, docId, fileName, chunks, undefined, KNOWLEDGE_COPY_MARKER + docId,
        { ...chapter, corpusKind: 'project-knowledge', materialRole: 'finalized-chapter', assertActive })
      if (!result.success) throw new Error(result.error ?? 'KNOWLEDGE_BASE_OPERATION_FAILED')
      commitCopy()
    } catch (error) {
      restoreRawFile(stateFileForStorageRoot(root), beforeState)
      restoreRawFile(registryPath(projectPath), beforeRegistry)
      throw error
    }
  })
}

export interface ReplaceDocumentChunksOptions {
  assertActive?: () => void
  beforeWriteCopy?: () => void
  writeCopy?: boolean
}

export async function replaceDocumentChunks(
  projectPath: string,
  docId: string,
  chunks: string[],
  copy: KnowledgeCopy,
  options?: ReplaceDocumentChunksOptions,
): Promise<{ success: boolean; chunkCount: number; error?: string }> {
  const projectStorageRoot = getProjectDataRoot(projectPath)
  return withKnowledgeSourceGate(projectStorageRoot, async () => {
    let beforeRetiring: EmbeddingSpaceRegistry | undefined
    const root = projectStorageRoot
    const beforeState = readRawFile(stateFileForStorageRoot(root))
    const beforeRegistry = readRawFile(registryPath(projectPath))
    try {
      options?.assertActive?.()
      assertNotFenced(projectPath)
      const { state } = loadProjectState(projectPath)
      const vectorTables = tableNamesOf(state).filter(name => name.startsWith(EMBEDDING_TABLE_PREFIX))
      const known = new Map<string, Map<string, number[]>>()
      for (const name of vectorTables) {
        const table = state.tables[name]
        if (!table) continue
        try {
          const vectors = new Map<string, number[]>()
          for (const row of table.rows) {
            if (row.docId !== docId || row.vector === null || row.vector === undefined) continue
            const vector = asNumberArray(row.vector)
            if (!vector) throw new Error('VECTOR_INVALID')
            vectors.set(row.text as string, vector)
          }
          known.set(name, vectors)
        } catch (error) {
          console.warn(`[AI Novel VectorStore] 向量表 ${name} 打不开，这次只更新字词:`, error)
        }
      }
      const previous = (state.tables[TABLE_NAME]?.rows ?? []).filter(row => row.docId === docId)
      if (!previous.length || !validateChunks(chunks)) throw new Error('KNOWLEDGE_DOCUMENT_CHUNKS_MISSING')
      const records = chunks.map((text, chunkIndex) => ({ ...previous[0], id: randomUUID(), text, chunkIndex, totalChunks: chunks.length }))
      options?.assertActive?.()
      options?.beforeWriteCopy?.()
      beforeRetiring = retireUnwritableSpace(projectPath, vectorTables.filter(name => !known.has(name)))
      for (const [tableName, vectors] of known) {
        const table = state.tables[tableName]
        if (!table) continue
        table.rows = table.rows.filter(row => row.docId !== docId)
        for (const record of records) {
          if (vectors.has(record.text)) table.rows.push({ ...record, vector: vectors.get(record.text)! })
        }
        touchTable(table)
      }
      const canonical = ensureTable(state, TABLE_NAME)
      canonical.rows = canonical.rows.filter(row => row.docId !== docId)
      for (const record of records) canonical.rows.push({ ...record })
      touchTable(canonical)
      const docs = state.tables[DOCS_TABLE_NAME]
      if (docs) {
        let changed = false
        for (const row of docs.rows) {
          if (row.id === docId) { row.chunkCount = chunks.length; changed = true }
        }
        if (changed) touchTable(docs)
      }
      options?.assertActive?.()
      persistStateAndRegistry(projectPath, root, state, undefined, false)
      options?.assertActive?.()
      options?.beforeWriteCopy?.()
      if (options?.writeCopy !== false) {
        writeKnowledgeCopy(projectStorageRoot, docId, { ...copy, indexedHash: contentHash(copy.content), indexDirty: false })
      }
      queueKnowledgeTidy(projectPath, projectStorageRoot, () => getConnection(projectPath), writtenTables)
      return { success: true, chunkCount: chunks.length }
    } catch (error) {
      if (beforeState !== readRawFile(stateFileForStorageRoot(root))) restoreRawFile(stateFileForStorageRoot(root), beforeState)
      if (beforeRegistry !== readRawFile(registryPath(projectPath))) restoreRawFile(registryPath(projectPath), beforeRegistry)
      if (beforeRetiring) ignoreFailureSync('没能恢复停用前的登记，查资料先只按字词', () => writeRegistry(projectPath, beforeRetiring!))
      return { success: false, chunkCount: 0, error: knowledgeFailureCode(error) }
    }
  })
}

export async function documentChunksWithoutVectors(
  projectPath: string,
  docId: string,
  embeddingSpace: KnownEmbeddingSpace,
): Promise<{ space: EmbeddingSpace; ids: string[] } | undefined> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    const space = documentSpaceToFill(projectPath, docId, embeddingSpace)
    if (!space) return undefined
    assertNotFenced(projectPath)
    const { state } = loadProjectState(projectPath)
    const idsIn = (name: string) => (state.tables[name]?.rows ?? []).filter(row => row.docId === docId).map(row => row.id as string)
    const stored = new Set(idsIn(space.tableName))
    return { space, ids: idsIn(TABLE_NAME).filter(id => !stored.has(id)) }
  })
}

function documentSpaceToFill(projectPath: string, docId: string, embeddingSpace: KnownEmbeddingSpace): EmbeddingSpace | undefined {
  const registry = readRegistry(projectPath)
  const space = registry && activeSpace(registry)
  if (!space || space !== spaceForIdentity(registry, normalizedIdentity(embeddingSpace))) return undefined
  const copy = readKnowledgeCopy(getProjectDataRoot(projectPath), docId)
  return copy && !knowledgeCopyIndexed(copy) ? undefined : space
}

export async function documentChunksToFill(projectPath: string, docId: string, embeddingSpace: KnownEmbeddingSpace, ids: readonly string[]): Promise<ChunkText[]> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    if (!documentSpaceToFill(projectPath, docId, embeddingSpace)) return []
    assertNotFenced(projectPath)
    const { state } = loadProjectState(projectPath)
    return canonicalChunkTexts(state, ids)
  })
}

// ===== 删除与清空 =====

export async function removeDocument(projectPath: string, docId: string): Promise<boolean> {
  return removeDocuments(projectPath, [docId])
}

export async function removeDocuments(projectPath: string, ids: string[]): Promise<boolean> {
  if (!ids.length) return true
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => removeDocumentsInternal(projectPath, ids))
}

async function removeDocumentsInternal(projectPath: string, ids: string[]): Promise<boolean> {
  try {
    assertNotFenced(projectPath)
    const { root, state } = loadProjectState(projectPath)
    loadOrRegisterLegacyRegistry(projectPath, state, tableNamesOf(state))
    const registry = readRegistry(projectPath)
    const known = new Set([TABLE_NAME, DOCS_TABLE_NAME, ...(registry?.spaces.map(space => space.tableName) ?? [])])
    const targets = tableNamesOf(state).filter(name => known.has(name) || name.startsWith(EMBEDDING_TABLE_PREFIX))
    const idSet = new Set(ids)
    for (const tableName of targets) {
      const table = state.tables[tableName]
      if (!table) continue
      const before = table.rows.length
      table.rows = table.rows.filter(row => tableName === DOCS_TABLE_NAME ? !idSet.has(row.id as string) : !idSet.has(row.docId as string))
      if (table.rows.length !== before) touchTable(table)
      const remaining = table.rows.filter(row => tableName === DOCS_TABLE_NAME ? idSet.has(row.id as string) : idSet.has(row.docId as string)).length
      if (remaining > 0) throw new Error('KNOWLEDGE_DOCUMENT_ROWS_REMAIN')
    }
    persistStateAndRegistry(projectPath, root, state, undefined, false)
  } catch (error) {
    console.error('[AI Novel VectorStore] 删除失败:', error)
    return false
  }
  for (const id of ids) {
    try { fs.rmSync(knowledgeCopyPath(getProjectDataRoot(projectPath), id), { force: true }) }
    catch (error) { console.warn('[AI Novel VectorStore] 资料已删除，副本文件没删掉:', error) }
  }
  return true
}

export async function clearAll(projectPath: string): Promise<boolean> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => clearAllInternal(projectPath))
}

async function clearAllInternal(projectPath: string): Promise<boolean> {
  try {
    assertNotFenced(projectPath)
    const { root, state } = loadProjectState(projectPath)
    for (const tableName of tableNamesOf(state)) {
      if (tableName === TABLE_NAME || tableName === DOCS_TABLE_NAME || tableName.startsWith(EMBEDDING_TABLE_PREFIX)) {
        delete state.tables[tableName]
      }
    }
    writeVectorState(root, state)
    const filePath = registryPath(projectPath)
    if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true })
    const copies = copiesDirectory(getProjectDataRoot(projectPath))
    if (fs.existsSync(copies)) {
      const stat = fs.lstatSync(copies)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('KNOWLEDGE_COPY_UNSAFE_PATH')
      fs.rmSync(copies, { recursive: true })
    }
    return true
  } catch (error) {
    console.error('[AI Novel VectorStore] 清空知识库失败:', error)
    return false
  }
}

// ===== 检索 =====

function requestMatchesActiveSpace(space: EmbeddingSpace, { queryVector, embeddingSpace }: VectorQuery): boolean {
  if (!vectorIsUsable(queryVector, space.vectorDimension)) return false
  const fingerprint = embeddingSpace?.modelFingerprint?.trim()
  if (!fingerprint || fingerprint === LEGACY_MODEL_FINGERPRINT || fingerprint.startsWith(LEGACY_COMPAT_MODEL_PREFIX)) return false
  const requested = normalizedIdentity(embeddingSpace)
  return space.modelFingerprint === requested.modelFingerprint && space.distanceMetric === requested.distanceMetric
}

function withoutDocuments(documentIds: Iterable<unknown>): string {
  const ids = [...documentIds].map(id => `'${String(id).replace(/'/g, "''")}'`)
  return ids.length ? `\`docId\` NOT IN (${ids.join(', ')})` : ''
}

function excludedCorpusFilter(excludedCorpusKinds: readonly KnowledgeCorpusKind[]): string | undefined {
  const values = [...new Set(excludedCorpusKinds)]
  return values.length > 0
    ? `\`corpusKind\` NOT IN (${values.map(value => `'${value}'`).join(', ')})`
    : undefined
}

export async function search(
  projectPath: string,
  queryText: string,
  vector?: VectorQuery,
  topK: number = 5,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] = [],
): Promise<SearchResult[]> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => searchInternal(projectPath, queryText, vector, topK, excludedCorpusKinds))
}

async function searchInternal(
  projectPath: string,
  queryText: string,
  vector?: VectorQuery,
  topK: number = 5,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] = [],
): Promise<SearchResult[]> {
  try {
    const projectStorageRoot = getProjectDataRoot(projectPath)
    assertNotFenced(projectPath)
    const { state } = loadProjectState(projectPath)
    const tableNames = tableNamesOf(state)
    if (!tableNames.includes(TABLE_NAME)) return []
    const documents = state.tables[DOCS_TABLE_NAME]?.rows ?? []
    const shelves = new Map(documents.map(row => [row.id as string, shelfOf(row as DocumentRow)]))
    const hit = (row: { docId: string; fileName: string; text: string }, score: number): SearchResult =>
      ({ text: row.text, score, fileName: row.fileName, docId: row.docId, ...(shelves.get(row.docId) ?? { corpusKind: 'unknown' }) })

    let meaning: SearchResult[] = []
    if (vector && vectorIsUsable(vector.queryVector)) {
      try {
        const registry = loadOrRegisterLegacyRegistry(projectPath, state, tableNames)
        const active = activeSpace(registry)
        const currentNames = tableNamesOf(state)
        if (active && currentNames.includes(active.tableName) && requestMatchesActiveSpace(active, vector)) {
          const spaceTable = state.tables[active.tableName]
          const corpusFilter = excludedCorpusFilter(excludedCorpusKinds)
          const scope = corpusFilter
          if (spaceTable) {
            const results = await currentCopyHits(projectStorageRoot, documents, {
              topK, ranked: async (count, stale) => {
                const filters = [scope, withoutDocuments(stale)].filter(Boolean)
                const table = createMemoryTable(active.tableName, spaceTable.rows, active.vectorDimension)
                const query = table.vectorSearch(vector.queryVector).distanceType(active.distanceMetric || DEFAULT_DISTANCE_METRIC).limit(count)
                return (filters.length ? query.where(filters.join(' AND ')) : query).toArray() as Promise<StoredRow[]>
              },
              documentId: row => row.docId,
            })
            meaning = results.map(row => hit(row as unknown as { docId: string; fileName: string; text: string }, row._distance != null ? 1 / (1 + Number(row._distance)) : 0.5))
          }
        }
      } catch (error) {
        console.warn('[AI Novel VectorStore] 向量检索失败，只用全文检索结果:', error)
      }
    }

    const searchTerms = knowledgeTerms(textKnowledgeQuery(queryText))
    let words: SearchResult[] = []
    if (searchTerms.length) {
      try {
        const canonicalTable = createMemoryTable(TABLE_NAME, state.tables[TABLE_NAME]?.rows ?? [])
        const corpusFilter = excludedCorpusFilter(excludedCorpusKinds)
        const scope = corpusFilter ?? ''
        const [rankWords, totalRows] = await Promise.all([
          searchWords(canonicalTable as never, searchTerms, scope),
          canonicalTable.countRows(scope || undefined),
        ])
        words = (await currentCopyHits(projectStorageRoot, documents, {
          topK, ranked: rankWords({ totalRows }),
          documentId: ({ row }) => row.docId,
          distinct: hits => firstOfEach(hits, ({ row }) => JSON.stringify([row.fileName, row.text])),
        })).map(({ row }) => hit(row, 0.5))
      } catch (error) {
        console.warn('[AI Novel VectorStore] 纯文本检索失败:', error)
      }
    }
    return fuseRecall(meaning, words, row => JSON.stringify([row.fileName, row.text])).slice(0, topK)
  } catch (error) {
    console.error('[AI Novel VectorStore] 检索失败:', error)
    return []
  }
}

// ===== 文档列表 =====

interface DocumentRow { id: string; fileName: string; importedAt: string; chunkCount: number; filePath?: string; corpusKind?: KnowledgeCorpusKind; materialRole?: unknown }

function shelfOf(row: Pick<DocumentRow, 'corpusKind' | 'materialRole'>): Pick<DocumentInfo, 'corpusKind' | 'materialRole'> {
  return { corpusKind: row.corpusKind ?? 'unknown', ...(isKnowledgeMaterialRole(row.materialRole) ? { materialRole: row.materialRole } : {}) }
}

function documentFromRow(row: DocumentRow): DocumentInfo {
  return {
    id: row.id,
    fileName: row.fileName,
    importedAt: row.importedAt,
    chunkCount: row.chunkCount,
    filePath: row.filePath || '',
    ...shelfOf(row),
  }
}

export async function readDocuments(projectPath: string): Promise<DocumentInfo[]> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => readDocumentsInternal(projectPath))
}

export async function listDocuments(projectPath: string): Promise<DocumentInfo[]> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => listDocumentsInternal(projectPath))
}

async function readDocumentsInternal(projectPath: string): Promise<DocumentInfo[]> {
  assertNotFenced(projectPath)
  const { state } = loadProjectState(projectPath)
  if (!tableNamesOf(state).includes(DOCS_TABLE_NAME)) return []
  return (state.tables[DOCS_TABLE_NAME]?.rows ?? []).map(row => documentFromRow(row as DocumentRow))
}

async function listDocumentsInternal(projectPath: string): Promise<DocumentInfo[]> {
  try {
    return await readDocumentsInternal(projectPath)
  } catch {
    return []
  }
}

// ===== 文档完整性 =====

export interface DocumentIntegrity {
  docId: string
  corpusKind: KnowledgeCorpusKind
  chunkCount: number
  chunkSetHash: string
  canonicalComplete: boolean
  complete: boolean
  embeddingGenerations: Array<{
    generation: number | null
    tableName: string
    status: EmbeddingSpaceStatus | 'unregistered'
    chunkCount: number
    complete: boolean
    unavailable: boolean
  }>
}

export function hashCanonicalChunkSet(chunks: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(chunks), 'utf8').digest('hex')
}

export async function getDocumentsIntegrity(
  projectPath: string,
  docIds: readonly string[],
): Promise<Map<string, DocumentIntegrity | null>> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => {
    const uniqueIds = [...new Set(docIds)]
    const result = new Map<string, DocumentIntegrity | null>()
    if (uniqueIds.length === 0) return result
    assertNotFenced(projectPath)
    const { state } = loadProjectState(projectPath)
    const tableNames = tableNamesOf(state)
    const stored = storedRegistry(projectPath, state, tableNames)
    const registry = stored ?? inferLegacyRegistry(state, tableNames)
    const registeredByTable = new Map(registry.spaces.map(space => [space.tableName, space] as const))
    const physicalEmbeddingTables = new Set(tableNames.filter(tableName => tableName.startsWith(EMBEDDING_TABLE_PREFIX)))
    for (const space of registry.spaces) physicalEmbeddingTables.add(space.tableName)
    const sortedEmbeddingTables = [...physicalEmbeddingTables].sort()
    for (const docId of uniqueIds) {
      result.set(docId, documentIntegrityOf(state, docId, tableNames, registeredByTable, sortedEmbeddingTables, registry.activeGeneration))
    }
    return result
  })
}

function documentIntegrityOf(
  state: MobileVectorState,
  docId: string,
  tableNames: readonly string[],
  registeredByTable: Map<string, EmbeddingSpace>,
  sortedEmbeddingTables: readonly string[],
  activeGeneration: number | null,
): DocumentIntegrity | null {
  const chunkRows = (state.tables[TABLE_NAME]?.rows ?? [])
    .filter(row => row.docId === docId)
    .map(row => ({
      id: row.id as string,
      chunkIndex: row.chunkIndex as number,
      totalChunks: row.totalChunks as number,
      text: row.text as string,
      corpusKind: row.corpusKind as KnowledgeCorpusKind | undefined,
    }))
  const documentRows = (state.tables[DOCS_TABLE_NAME]?.rows ?? [])
    .filter(row => row.id === docId)
    .map(row => ({
      id: row.id as string,
      chunkCount: row.chunkCount as number,
      corpusKind: row.corpusKind as KnowledgeCorpusKind | undefined,
    }))
  const ordered = [...chunkRows].sort((left, right) => left.chunkIndex - right.chunkIndex)
  const document = documentRows[0]
  const corpusKind = document?.corpusKind ?? ordered[0]?.corpusKind ?? 'unknown'
  const canonicalComplete = documentRows.length === 1
    && ordered.length > 0
    && document?.chunkCount === ordered.length
    && new Set(ordered.map(row => row.id)).size === ordered.length
    && ordered.every((row, index) => (
      row.chunkIndex === index
      && row.totalChunks === ordered.length
      && (row.corpusKind ?? 'unknown') === corpusKind
      && typeof row.text === 'string'
    ))

  const canonicalByIndex = new Map(ordered.map(row => [row.chunkIndex, row] as const))
  const embeddingGenerations: DocumentIntegrity['embeddingGenerations'] = []
  for (const tableName of sortedEmbeddingTables) {
    const tableAvailable = tableNames.includes(tableName)
    const rows = tableAvailable
      ? (state.tables[tableName]?.rows ?? []).filter(row => row.docId === docId)
      : []
    const registered = registeredByTable.get(tableName)
    const tableUnavailable = !tableAvailable
    const activeTableFailed = registered !== undefined
      && (registered.status === 'active' || registered.generation === activeGeneration)
      && tableUnavailable
    const matchesCanonical = canonicalComplete
      && !!registered
      && new Set(rows.map(row => row.chunkIndex)).size === rows.length
      && rows.every(row => {
        const canonical = canonicalByIndex.get(row.chunkIndex as number)
        return canonical !== undefined
          && row.totalChunks === ordered.length
          && row.id === canonical.id
          && row.text === canonical.text
          && (row.corpusKind ?? 'unknown') === corpusKind
          && vectorIsUsable(row.vector, registered.vectorDimension)
      })
    embeddingGenerations.push({
      generation: registered?.generation ?? null,
      tableName,
      status: registered?.status ?? 'unregistered',
      chunkCount: rows.length,
      complete: !activeTableFailed && (rows.length === 0 || matchesCanonical),
      unavailable: tableUnavailable,
    })
  }
  if (
    documentRows.length === 0
    && chunkRows.length === 0
    && embeddingGenerations.every(generation => generation.chunkCount === 0)
  ) return null
  return {
    docId,
    corpusKind,
    chunkCount: ordered.length,
    chunkSetHash: hashCanonicalChunkSet(ordered.map(row => row.text)),
    canonicalComplete,
    complete: canonicalComplete && embeddingGenerations.every(generation => (
      generation.status === 'building' || generation.complete
    )),
    embeddingGenerations,
  }
}

export async function getDocumentIntegrity(
  projectPath: string,
  docId: string,
): Promise<DocumentIntegrity | null> {
  const map = await getDocumentsIntegrity(projectPath, [docId])
  return map.get(docId) ?? null
}

export async function areCanonicalDocumentsIntact(
  projectPath: string,
  docIds: readonly string[],
): Promise<Map<string, boolean>> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => {
    const uniqueIds = [...new Set(docIds)]
    const result = new Map<string, boolean>()
    if (uniqueIds.length === 0) return result
    assertNotFenced(projectPath)
    const { state } = loadProjectState(projectPath)
    const tableNames = tableNamesOf(state)
    if (!tableNames.includes(TABLE_NAME) || !tableNames.includes(DOCS_TABLE_NAME)) {
      for (const docId of uniqueIds) result.set(docId, false)
      return result
    }
    const chunkRowsAll = state.tables[TABLE_NAME]?.rows ?? []
    const documentRowsAll = state.tables[DOCS_TABLE_NAME]?.rows ?? []
    for (const docId of uniqueIds) {
      const documentRows = documentRowsAll.filter(row => row.id === docId)
      const rawChunks = chunkRowsAll.filter(row => row.docId === docId)
      const document = documentRows[0]
      const corpusKind = document?.corpusKind ?? rawChunks[0]?.corpusKind ?? 'unknown'
      const ordered = [...rawChunks].sort((left, right) => Number(left.chunkIndex) - Number(right.chunkIndex))
      const intact = documentRows.length === 1
        && ordered.length > 0
        && document?.chunkCount === ordered.length
        && new Set(ordered.map(row => row.id)).size === ordered.length
        && ordered.every((row, index) => (
          typeof row.id === 'string'
          && row.id.length > 0
          && row.chunkIndex === index
          && row.totalChunks === ordered.length
          && (row.corpusKind ?? 'unknown') === corpusKind
          && typeof row.text === 'string'
        ))
      result.set(docId, intact)
    }
    return result
  })
}

export async function getStats(projectPath: string): Promise<KBStats> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), () => getStatsInternal(projectPath))
}

async function getStatsInternal(projectPath: string): Promise<KBStats> {
  try {
    assertNotFenced(projectPath)
    const { state } = loadProjectState(projectPath)
    const tableNames = tableNamesOf(state)
    if (!tableNames.includes(TABLE_NAME)) {
      return { documentCount: 0, totalChunks: 0, vectorDimension: 0 }
    }
    const docs = tableNames.includes(DOCS_TABLE_NAME) ? (state.tables[DOCS_TABLE_NAME]?.rows.length ?? 0) : 0
    const registry = loadOrRegisterLegacyRegistry(projectPath, state, tableNames)
    const active = activeSpace(registry)
    return {
      documentCount: docs,
      totalChunks: state.tables[TABLE_NAME]?.rows.length ?? 0,
      vectorDimension: active?.vectorDimension ?? 0,
    }
  } catch {
    return { documentCount: 0, totalChunks: 0, vectorDimension: 0 }
  }
}

// ===== 便携快照 =====

const PORTABLE_KNOWLEDGE_VERSION = 1 as const
const PORTABLE_KNOWLEDGE_DATE = '1970-01-01T00:00:00.000Z'

function exactPortableKeys(value: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  }
}

function portableRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  return value as Record<string, unknown>
}

function portableText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  return value
}

function portableFileName(value: unknown): string {
  const fileName = portableText(value)
  if (fileName.length > 512 || path.posix.isAbsolute(fileName) || path.win32.isAbsolute(fileName)) {
    throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  }
  return fileName
}

function portableCorpusKind(value: unknown): KnowledgeCorpusKind {
  if (value !== 'reference' && value !== 'project-knowledge' && value !== 'unknown') {
    throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  }
  return value
}

function portableMaterialRole(value: unknown): { materialRole?: KnowledgeMaterialRole } {
  if (value === undefined || value === null) return {}
  if (!isKnowledgeMaterialRole(value)) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  return { materialRole: value }
}

export function parsePortableKnowledgeSnapshot(value: unknown): PortableKnowledgeSnapshot {
  const source = portableRecord(value)
  exactPortableKeys(source, ['version', 'documents'])
  if (source.version !== PORTABLE_KNOWLEDGE_VERSION || !Array.isArray(source.documents)) {
    throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  }
  const documentIds = new Set<string>()
  const documents = source.documents.map((item) => {
    const document = portableRecord(item)
    exactPortableKeys(document, ['docId', 'fileName', 'corpusKind', 'chunks',
      ...(document.materialRole === undefined ? [] : ['materialRole']),
      ...(document.copy === undefined ? [] : ['copy'])])
    const docId = portableText(document.docId)
    const fileName = portableFileName(document.fileName)
    const corpusKind = portableCorpusKind(document.corpusKind)
    if (documentIds.has(docId) || !Array.isArray(document.chunks) || document.chunks.length === 0) {
      throw new Error('PORTABLE_KNOWLEDGE_INVALID')
    }
    documentIds.add(docId)
    const chunks = document.chunks.map((entry, index) => {
      const chunk = portableRecord(entry)
      exactPortableKeys(chunk, ['chunkIndex', 'text'])
      if (chunk.chunkIndex !== index) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
      return { chunkIndex: index, text: portableText(chunk.text) }
    })
    let copy: KnowledgeCopy | undefined
    if (document.copy !== undefined) {
      const entry = portableRecord(document.copy)
      exactPortableKeys(entry, ['content', 'indexedHash', 'edited', 'indexDirty'])
      if (typeof entry.content !== 'string' || typeof entry.indexedHash !== 'string'
        || !/^[a-f0-9]{64}$/u.test(entry.indexedHash)
        || typeof entry.edited !== 'boolean' || typeof entry.indexDirty !== 'boolean'
        || (!entry.indexDirty && contentHash(entry.content) !== entry.indexedHash)) {
        throw new Error('PORTABLE_KNOWLEDGE_INVALID')
      }
      copy = { content: entry.content, indexedHash: entry.indexedHash, edited: entry.edited, indexDirty: entry.indexDirty }
    }
    return { docId, fileName, corpusKind, ...portableMaterialRole(document.materialRole), chunks, ...(copy ? { copy } : {}) }
  })
  documents.sort((left, right) => left.docId.localeCompare(right.docId))
  return { version: PORTABLE_KNOWLEDGE_VERSION, documents }
}

export function serializePortableKnowledgeSnapshot(snapshot: PortableKnowledgeSnapshot): Buffer {
  return Buffer.from(`${JSON.stringify(parsePortableKnowledgeSnapshot(snapshot))}\n`, 'utf8')
}

async function readPortableKnowledgeSnapshotInternal(projectStorageRoot: string): Promise<PortableKnowledgeSnapshot> {
  const dbPath = path.join(projectStorageRoot, 'lancedb')
  if (!fs.existsSync(dbPath)) return { version: PORTABLE_KNOWLEDGE_VERSION, documents: [] }
  const storageInfo = fs.lstatSync(projectStorageRoot)
  if (!storageInfo.isDirectory() || storageInfo.isSymbolicLink()) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  const state = readVectorState(projectStorageRoot)
  const tableNames = tableNamesOf(state)
  const hasDocuments = tableNames.includes(DOCS_TABLE_NAME)
  const hasChunks = tableNames.includes(TABLE_NAME)
  if (!hasDocuments && !hasChunks) return { version: PORTABLE_KNOWLEDGE_VERSION, documents: [] }
  if (!hasDocuments || !hasChunks) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  const documentRows = state.tables[DOCS_TABLE_NAME]?.rows ?? []
  const chunkRows = state.tables[TABLE_NAME]?.rows ?? []
  const grouped = new Map<string, Array<{ chunkIndex: number; text: string; fileName: string; corpusKind: KnowledgeCorpusKind; totalChunks: number }>>()
  for (const row of chunkRows as Array<Record<string, unknown>>) {
    const docId = portableText(row.docId)
    const chunkIndex = row.chunkIndex
    const totalChunks = row.totalChunks
    if (!Number.isSafeInteger(chunkIndex) || (chunkIndex as number) < 0
      || !Number.isSafeInteger(totalChunks) || (totalChunks as number) <= 0) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
    const values = grouped.get(docId) ?? []
    values.push({ chunkIndex: chunkIndex as number, totalChunks: totalChunks as number,
      text: portableText(row.text), fileName: portableFileName(row.fileName), corpusKind: portableCorpusKind(row.corpusKind) })
    grouped.set(docId, values)
  }
  const documents = (documentRows as Array<Record<string, unknown>>).map((row) => {
    const docId = portableText(row.id)
    const fileName = portableFileName(row.fileName)
    const corpusKind = portableCorpusKind(row.corpusKind)
    const chunkCount = row.chunkCount
    const rows = grouped.get(docId) ?? []
    if (!Number.isSafeInteger(chunkCount) || chunkCount !== rows.length || rows.length === 0) {
      throw new Error('PORTABLE_KNOWLEDGE_INVALID')
    }
    rows.sort((left, right) => left.chunkIndex - right.chunkIndex)
    if (rows.some((chunk, index) => chunk.chunkIndex !== index || chunk.totalChunks !== rows.length
      || chunk.fileName !== fileName || chunk.corpusKind !== corpusKind)) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
    grouped.delete(docId)
    let copy: KnowledgeCopy | undefined
    if (typeof row.filePath === 'string' && row.filePath.startsWith(KNOWLEDGE_COPY_MARKER)) {
      copy = readKnowledgeCopy(projectStorageRoot, docId) ?? undefined
      if (!copy) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
    }
    return { docId, fileName, corpusKind, ...portableMaterialRole(row.materialRole), chunks: rows.map(chunk => ({ chunkIndex: chunk.chunkIndex, text: chunk.text })), ...(copy ? { copy } : {}) }
  })
  if (grouped.size > 0) throw new Error('PORTABLE_KNOWLEDGE_INVALID')
  return parsePortableKnowledgeSnapshot({ version: PORTABLE_KNOWLEDGE_VERSION, documents })
}

export async function readPortableKnowledgeSnapshot(projectStorageRoot: string): Promise<PortableKnowledgeSnapshot> {
  return withKnowledgeSourceGate(projectStorageRoot, () => readPortableKnowledgeSnapshotInternal(projectStorageRoot))
}

export async function restorePortableKnowledgeSnapshot(
  projectStorageRoot: string,
  value: unknown,
): Promise<PortableKnowledgeSnapshot> {
  const snapshot = parsePortableKnowledgeSnapshot(value)
  return withKnowledgeSourceGate(projectStorageRoot, async () => {
    const dbPath = path.join(projectStorageRoot, 'lancedb')
    const registryFile = path.join(projectStorageRoot, EMBEDDING_REGISTRY_FILE)
    if (fs.existsSync(dbPath) || fs.existsSync(registryFile) || fs.existsSync(stateFileForStorageRoot(projectStorageRoot))) {
      throw new Error('PORTABLE_KNOWLEDGE_TARGET_EXISTS')
    }
    if (snapshot.documents.length === 0) return snapshot
    fs.mkdirSync(dbPath, { recursive: false })
    const documentRows: DocumentInfo[] = snapshot.documents.map(document => ({
      id: document.docId,
      fileName: document.fileName,
      importedAt: PORTABLE_KNOWLEDGE_DATE,
      chunkCount: document.chunks.length,
      filePath: document.copy ? `${KNOWLEDGE_COPY_MARKER}${document.docId}` : '',
      corpusKind: document.corpusKind,
      ...(document.materialRole ? { materialRole: document.materialRole } : {}),
    }))
    const chunkRows: ChunkRecord[] = snapshot.documents.flatMap(document => document.chunks.map(chunk => ({
      id: `portable:${createHash('sha256').update(`${document.docId}\0${chunk.chunkIndex}\0${chunk.text}`).digest('hex')}`,
      docId: document.docId,
      fileName: document.fileName,
      text: chunk.text,
      chunkIndex: chunk.chunkIndex,
      totalChunks: document.chunks.length,
      importedAt: PORTABLE_KNOWLEDGE_DATE,
      corpusKind: document.corpusKind,
    })))
    const state: MobileVectorState = {
      format: 1,
      tables: {
        [DOCS_TABLE_NAME]: { version: 1, rows: documentRows.map(row => ({ ...row })) },
        [TABLE_NAME]: { version: 1, rows: chunkRows.map(row => ({ ...row })) },
      },
    }
    writeVectorState(projectStorageRoot, state)
    for (const document of snapshot.documents) {
      if (document.copy) writeKnowledgeCopy(projectStorageRoot, document.docId, document.copy)
    }
    const rebuilt = await readPortableKnowledgeSnapshotInternal(projectStorageRoot)
    if (serializePortableKnowledgeSnapshot(rebuilt).compare(serializePortableKnowledgeSnapshot(snapshot)) !== 0) {
      throw new Error('PORTABLE_KNOWLEDGE_REBUILD_FAILED')
    }
    return rebuilt
  })
}

export async function verifyPortableKnowledgeSnapshot(projectStorageRoot: string, value: unknown): Promise<boolean> {
  const expected = serializePortableKnowledgeSnapshot(parsePortableKnowledgeSnapshot(value))
  return withKnowledgeSourceGate(projectStorageRoot, async () => (
    expected.compare(serializePortableKnowledgeSnapshot(await readPortableKnowledgeSnapshotInternal(projectStorageRoot))) === 0
  ))
}

export interface UnindexedChunks {
  count: number
  resumable?: true
}

export async function getChunksWithoutVectors(
  projectPath: string,
  embeddingSpace: KnownEmbeddingSpace,
): Promise<UnindexedChunks> {
  return withKnowledgeSourceGate(getProjectDataRoot(projectPath), async () => {
    assertNotFenced(projectPath)
    const { state } = loadProjectState(projectPath)
    const tableNames = tableNamesOf(state)
    if (!tableNames.includes(TABLE_NAME)) return { count: 0 }
    const registry = loadOrRegisterLegacyRegistry(projectPath, state, tableNames)
    const space = indexedSpaceForIdentity(registry, embeddingSpace)
    const vectorised = vectorisedIdsForSpace(state, space)
    const count = canonicalChunkIds(state).filter(id => !vectorised.has(id)).length
    return { count, ...(space?.status === 'building' && vectorised.size > 0 ? { resumable: true } : {}) }
  })
}
