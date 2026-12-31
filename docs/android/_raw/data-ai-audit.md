# 数据层、向量检索与 AI 模型接入审计

- 仓库：`/workspace/Pagekin`
- 分支：`feature/pagekin-android`
- 基线：`a9519dd`（2026-12-31）
- 范围：`electron/` 主进程数据层、向量库、LLM/Embedding/Rerank 接入与项目存储格式；只做只读分析。

结论先行：当前数据层是「每作品一个 SQLite + 一个 LanceDB 目录 + 若干 JSON/副本文件」，由单例 `projectDb` 与连接池 `connectionPool` 管理。SQLite 依赖 `better-sqlite3` 同步原生模块，向量依赖 `@lancedb/lancedb` 原生模块，二者在 Android WebView 均不可直接用；REST/SSE 一侧大部分是标准 `fetch` + `ReadableStream`，移植可行性相对高。

## 1. SQLite 使用方式

### 1.1 打开路径与文件形态

- 仓库中没有全局 SQLite 数据库；全局数据（配置、模型、最近项目）是 JSON 文件，见第 5 节。项目数据库只有一个：
  - 目录：`<projectRoot>/.ai-novel/`
  - 文件：`<projectRoot>/.ai-novel/project.db`
  - 常量：`src/shared/project-format.ts:1-2`（`CANONICAL_PROJECT_DIRECTORY`、`CANONICAL_PROJECT_DATABASE`）。
- 路径必须经 `electron/services/project-data-locator.ts` 校验：
  - `manifestState()` 读取 `.ai-novel/project.json`，要求普通文件、非符号链接、`nlink === 1`，并校验父目录链无符号链接；
  - 存在旧 `.vela` 时直接报 `PROJECT_MIGRATION_REQUIRED`；
  - 通过 `openCanonicalProjectData()` 将项目根目录、manifest 哈希记入内存 `admitted` Map，之后 `getProjectDataRoot()` / `getProjectDatabasePath()` 才能取到路径。
- `createProjectDatabase(projectPath, importSourceSecret?)`（`electron/database.ts:22-31`）：
  - `fs.openSync(file, 'wx', 0o600)` 预创建文件，再 `new Database(file, { fileMustExist: true })`；
  - `pragma('foreign_keys = ON')`；
  - 事务内执行 `initializeLegacyBaselineSchema()`，再跑 `migrateSchema(new SqliteSchemaAdapter(database), getDesktopMigrationRegistry(), CURRENT_DESKTOP_SCHEMA_VERSION)`；
  - 最后立即 `close()`，不保留连接。
- `initProjectDatabase(projectPath, upgraded?)`（`electron/database.ts:33-54`）：
  - 先 `closeProjectDatabase()` 关闭上一个项目，体现「单进程同一时刻只打开一个项目库」；
  - `openCanonicalProjectData()` 获取已验证身份；`new Database(databasePath, { fileMustExist: true })`；
  - 读取 `readSqliteContentIdentity()`（主库 + WAL 等后缀文件的 SHA-256），与预检身份比对，变化则报 `SOURCE_CHANGED_SINCE_PROBE`；
  - 设置 `journal_mode = WAL`、`foreign_keys = ON`；
  - `fenceProjectSession()` 清理遗留运行态：把 `import_runs` 中 `status='running'` 的 owner/lease 置空并递增 `execution_epoch`，把未开始且无错误的后处理步骤标记为 `POST_PROCESS_INTERRUPTED`；
  - `admitGenerationLedger()` 做生成账本准入；成功后赋给模块级 `projectDb` 与 `currentProjectPath`。
- 其他打开点多为只读/临时连接：
  - 预检与迁移：`electron/services/sqlite-project-migration.ts` 使用只读快照、staging 库；
  - worker：`electron/services/project-sqlite-worker.ts` 在 worker 内 `readonly: true` 打开做 open/peek，主线程随后再正式打开；
  - 归档/恢复/旧项目导入：`project-archive-service.ts`、`project-restore-service.ts`、`legacy-project-copy-import.ts` 各自用 `Database(..., { readonly: true, fileMustExist: true })` 或独立 staging 连接；
  - 导出/云端：`portable-export-worker.ts` 只读打开源库；`project-archive-controller.ts`、`cloud-backup-controller.ts` 只读读取项目名。

### 1.2 连接缓存与关闭策略

- 缓存很薄：模块级 `let projectDb: Database | null` + `currentProjectPath`；`getProjectDb()` 直接返回，无引用计数、无多项目池（`electron/database.ts:19-20, 92-98`）。
- 切换项目：`initProjectDatabase()` 先 `closeProjectDatabase()`。
- 关闭（`electron/database.ts:70-90`）：
  1. 若存在打开的库，同步通知 `onProjectDatabaseBeforeClose` 监听器；监听器必须同步返回，返回 Promise 即报 `PROJECT_DATABASE_BEFORE_CLOSE_MUST_BE_SYNCHRONOUS`；
  2. 置空 `projectDb` / `currentProjectPath`；
  3. `deactivateProjectData()` 从 `admitted` 移除项目授权；
  4. 调用 `database.close()`。
- 防重入：`notifyingBeforeClose` 标志，重入抛 `PROJECT_DATABASE_CLOSE_REENTRANT`。
- 迁移与结构指纹：`electron/migrations/runner.ts` 用 `user_version` + `sqlite_master` SHA-256 指纹双校验；每个迁移步骤在事务内执行，前后校验 `integrity_check`、`foreign_key_check`、指纹并写入 `user_version`。当前 `LATEST_SCHEMA_VERSION = 15`，迁移槽位 M00–M14（`electron/migrations/registry.ts`、`desktop-registry.ts`）。
- Schema 适配器：`electron/migrations/sqlite-schema-adapter.ts`，封装 `user_version`、`integrity_check`、`foreign_key_check`、`transaction`。

## 2. 数据库 Schema 清单

核心建表来源：`electron/migrations/baseline-schema.ts`、`baseline-blueprint-schema.ts`、`m01`–`m14`；另有三个在仓库其他位置补建的表（`character_roster_meta`/`character_roster_operations`、`text_metric_versions`）。以下按主题列出主要表；「来源」为迁移/建表文件。

### 2.1 项目与全局状态

| 表 | 用途 | 关键列 | 来源 |
|---|---|---|---|
| `project_core` | 作品主配置与架构四大件，单行 `id='main'` | `project_name`, `genre`, `writing_language`, `premise`, `worldbuilding`, `characters_arch`, `synopsis`, `plot_tree_snapshot`, `ai_sources`(M10), `story_secrets`(M14) | `baseline-schema.ts`; `m10-ai-sources.ts`; `m14-story-secrets.ts` |
| `continuity_projection_meta` | 连续性投影代数与失效起点 | `id='main'`, `generation`, `stale_from_chapter` | `baseline-schema.ts` |
| `consistency_exemptions` | 一致性问题豁免（全书或按章） | `stable_fact_key`, `chapter_number`, `reason`, `revoked` | `m08-continuity-foundation.ts` |
| `text_metric_versions` | 文本计量算法版本（用于重建字数缓存） | `metric`, `version`, `updated_at` | `electron/services/draft-unit-migration.ts` |
| `character_roster_meta` | 角色名单投影元数据 | `id='main'`, `revision`, `migration_state`, `projection_hash`, `fact_hash` | `electron/repositories/character-roster-schema.ts` |
| `character_roster_operations` | 角色名单提交幂等收据 | `operation_id`, `payload_hash`, `committed_revision`, `projection_hash` | 同上 |

### 2.2 卷章与蓝图

仓库中没有独立的「卷」「章」实体表：章节以 `chapter_number` 作为业务主键贯穿蓝图、草稿、审稿、导入等表；蓝图按章一行。卷信息出现在封面文案/配置中，未发现卷表。

| 表 | 用途 | 关键列 | 来源 |
|---|---|---|---|
| `blueprints` | 每章蓝图 | `chapter_number`(PK), `title`, `role`, `purpose`, `key_events`, `characters`(JSON), `suspense_hook`, `notes`, `start_state`, `end_state`, `must_avoid`, `pov_character`(M12) | `baseline-schema.ts`; `m12-blueprint-bridge.ts` |
| `blueprint_commit_operations` | 蓝图批量提交幂等收据 | `operation_id`, `payload_hash`, `mode`, `start_chapter`, `end_chapter`, `character_sync_input` | `baseline-blueprint-schema.ts` |
| `blueprint_character_sync_operations` | 蓝图提交后的角色同步任务 | `operation_id`, `blueprint_commit_operation_id`, `status`, `completion_receipt` | 同上 |
| `blueprint_continuity_suggestions` | 定稿后对蓝图的连续性修订建议 | `suggestion_id`, `finalization_id`, `chapter_number`, `base_blueprint_hash`, `patch_json`, `status` | `m08-continuity-foundation.ts` |

### 2.3 草稿、定稿与章节生命周期

| 表 | 用途 | 关键列 | 来源 |
|---|---|---|---|
| `contents` | 正文/报告文本池 | `id`, `body` | `baseline-schema.ts` |
| `drafts` | 草稿主线，`status` 区分 draft/revised/finalized/deleted 等 | `id`, `chapter_number`, `version`, `status`, `source`, `content_id`, `word_count`, `source_dependencies`, `deletion_id`, `deleted_from_status`, `deleted_at`(M07) | `baseline-schema.ts`; `m07-chapter-recycle.ts` |
| `recovery_candidates` | 生成失败但可恢复的候选正文 | `candidate_id`, `run_id`, `chapter_number`, `source_snapshot`, `visible_text`, `status` | `baseline-schema.ts` |
| `finalization_outbox` | 定稿后实体稿与知识库发布的任务清单 | `finalization_id`, `draft_id`, `chapter_number`, `content_hash`, `content_snapshot`, `target_file_name`, `knowledge_document_id`, `publication_status` | `baseline-schema.ts` |
| `chapter_deletion_operations` | 已定稿章节删除的跨存储清理收据 | `operation_id`, `draft_id`, `chapter_number`, `manuscript_status`, `knowledge_status` | `baseline-schema.ts` |
| `finalized_draft_import_operations` | 导入定稿章节的幂等操作记录 | `operation_id`, `payload_hash`, `receipt_json` | `baseline-schema.ts` |
| `summary_snapshots` | 每章角色状态/要点/连续性事实快照 | `draft_id`, `chapter_number`, `character_states`, `chapter_notes`, `continuity_facts`, `character_state_candidates` | `baseline-schema.ts` |

说明：M07 将 `drafts`、`finalization_outbox`、`summary_snapshots`、`narrative_thread_confirmations` 改名为 `*_all` 物理表，并创建同名视图过滤 `status='deleted'` 的软删除行（`electron/migrations/m07-chapter-recycle.ts`）。

### 2.4 人物与关系

| 表 | 用途 | 关键列 | 来源 |
|---|---|---|---|
| `characters` | 角色卡；M02 后主键改为 `character_id`，旧 `name` 保留为普通列 | `character_id`, `legacy_key`, `name`, `role`, `appearance`, `personality`, `background`, `motivation`, `relationships`, `cs_*` 当前状态列, `cs_provenance`, `static_provenance`, `identity_revision`, `context_inclusion`(M13) | `baseline-schema.ts`; `m02-character-identity.ts`; `m13-character-context-inclusion.ts` |
| `character_identity_origins` | 角色旧行原文与哈希（迁移溯源） | `character_id`, `source_key`, `original_row_json`, `original_hash` | `m02-character-identity.ts` |
| `character_aliases` | 角色名/别名有效期 | `character_id`, `name`, `source_key`, `valid_from`, `valid_through` | 同上 |
| `character_identity_proposals` | 旧文本中的角色身份候选 | `proposal_id`, `source_key`, `source_hash`, `raw_value`, `candidate_ids_json`, `resolved_character_id` | 同上 |
| `character_identity_approvals` | 身份合并/解析审批收据 | `operation_id`, `payload_hash`, `receipt_json` | 同上 |
| `character_relationships` | 结构化角色关系 | `relationship_id`, `source_character_id`, `target_character_id`, `relation`, `provenance_json`, `approval_id` | 同上 |
| `character_identity_meta` | 角色身份修订号与旧数据计数 | `id='main'`, `revision`, `legacy_count` | 同上 |
| `character_avatar_assets` | 角色头像资产登记 | `character_id`, `asset_revision`, `relative_path`, `content_hash`, `mime`, `byte_size` | `m05-character-assets.ts` |
| `character_avatar_unresolved` | 迁移/删除产生的孤儿或歧义头像 | `record_id`, `disposition`, `preserved_relative_path`, `content_hash`, `candidate_character_ids_json` | 同上 |
| `character_continuity_events` | 角色状态/关系随时间线变化的事件（仅追加） | `event_id`, `subject_id`, `target_id`, `aspect`, `value`, `effective_chapter`, `provenance_json`, `draft_id` | `m08-continuity-foundation.ts` |

### 2.5 伏笔 / 叙事线

| 表 | 用途 | 关键列 | 来源 |
|---|---|---|---|
| `narrative_thread_plans` | 叙事线计划 | `id`, `title`, `type`, `target_start_chapter`, `target_end_chapter`, `author_intent` | `baseline-schema.ts` |
| `narrative_thread_confirmations` | 叙事线推进/回收/放弃确认 | `id`, `plan_id`, `draft_id`, `event_type`, `evidence`, `reason` | 同上 |
| `narrative_thread_assignments` | 计划到章节的推进/回收分配 | `id`, `plan_id`, `chapter_number`, `kind`, `note` | `m08-continuity-foundation.ts` |

### 2.6 知识库 / 向量相关落库记录

SQLite 中不存文本块与向量；知识库正文/向量在 LanceDB 与 JSON 文件中（第 3 节）。SQLite 只存导入与幂等收据：

| 表 | 用途 | 关键列 | 来源 |
|---|---|---|---|
| `import_reference_documents` | 参考资料导入的文档幂等收据 | `document_id`, `idempotency_key_hash`, `content_hash`, `chunk_set_hash`, `expected_chunk_count`, `corpus_kind`, `state` | `baseline-schema.ts` |

### 2.7 审稿、修订与后处理

| 表 | 用途 | 关键列 | 来源 |
|---|---|---|---|
| `reviews` | 审稿记录（派生自 draft） | `id`, `base_draft_id`, `review_index`, `source_content`, `content_id` | `baseline-schema.ts` |
| `revisions` | 修稿记录（派生自 draft） | `id`, `base_draft_id`, `revision_index`, `revision_type`, `status`, `merged_to_draft_id`, `review_source_id`, `content_id` | 同上 |
| `review_cycles` | 审稿—修订—复核闭环，绑定生成根操作 | `cycle_id`, `root_action_id`, `review_id`, `revision_id`, `source_hash`, `finding_set_hash`, `revision_status`, `merged_hash`, `recheck_count` | `m03-review-cycle.ts` |
| `review_findings` | 审稿发现项与定位/状态 | `cycle_id`, `finding_id`, `source_id`, `span_start/end`, `category`, `kind`, `problem_text`, `status` | 同上 |
| `review_cycle_merges` | 合并定稿正文快照 | `cycle_id`, `body` | 同上（M06） |
| `post_process_runs` | 后处理任务批次 | `id`, `trigger_source_type`, `trigger_source_id`, `all_critical_passed` | `baseline-schema.ts` |
| `post_process_steps` | 后处理步骤状态 | `id`, `run_id`, `step_key`, `critical`, `ok`, `error_msg`, `attempt_count` | 同上 |

### 2.8 批注

| 表 | 用途 | 关键列 | 来源 |
|---|---|---|---|
| `annotation_history` | 编辑器内联批注与改写历史；`drafts_all` 软删时级联 | `id`, `draft_id`, `before_text`, `after_text`, `annotations_json` | `m09-annotation-history.ts` |

未发现独立的「当前批注」SQLite 表；当前草稿的批注由前端编辑状态/未保存缓冲维护，提交时写入 `annotation_history`（见 `electron/controllers/db-controller.ts:1191-1206`、`electron/services/unsaved-edits-store.ts`）。

### 2.9 导入运行

| 表 | 用途 | 关键列 | 来源 |
|---|---|---|---|
| `import_runs` | 导入任务主记录（参考/作者原稿），含阶段、租约与幂等指纹 | `id`, `purpose`, `root_run_id`, `effect_namespace`, `source_fingerprint`, `manifest_fingerprint`, `stage`, `status`, `execution_owner`, `execution_epoch`, `lease_expires_at` | `baseline-schema.ts` |
| `import_run_chapters` | 导入任务章节快照 | `run_id`, `chapter_number`, `title`, `content_fingerprint`, `content_snapshot` | 同上 |
| `import_run_sources` | 多来源导入的源文件汇总 | `run_id`, `source_id`, `source_index`, `display_json`, `status`, `chapter_count` | 同上 |
| `import_run_source_chapters` | 各源文件的章节快照 | `run_id`, `source_id`, `source_chapter_number`, `content_snapshot` | 同上 |
| `import_run_receipts` | 阶段批次效果收据 | `run_id`, `stage`, `batch_id`, `payload_hash`, `state` | 同上 |
| `import_run_knowledge_receipts` | 章节已写入知识库的收据 | `run_id`, `chapter_number`, `document_id`, `content_fingerprint`, `state` | 同上 |
| `import_effect_ledger` | 导入效果账本（收据/知识库收据/遗留检查点） | `run_id`, `stage`, `batch_id`, `effect_key`, `state`, `evidence_kind` | `m04-import-effect-ledger.ts` |
| `import_source_aliases` | 旧路径/文件别名到 source_id 的映射 | `alias_digest`, `alias_kind`, `source_id` | `baseline-schema.ts` |
| `import_source_chapter_map` | 源章节号到项目章节号映射 | `purpose`, `source_id`, `source_chapter_number`, `chapter_number` | 同上 |
| `import_legacy_identity_bridge` | 旧来源身份的加密桥接密文 | `id`, `ciphertext_hex`, `iv_hex`, `auth_tag_hex` | 同上 |
| `import_global_fact_operations` | 导入全局事实（项目核心+角色名单）的幂等收据 | `operation_id`, `payload_hash`, `receipt_json` | 同上 |

### 2.10 生成运行与 LLM 历史

| 表 | 用途 | 关键列 | 来源 |
|---|---|---|---|
| `generation_roots` | 一次用户动作的根预算/幂等 | `root_action_id`, `idempotency_key`, `action_json`, `budget_json`, `active_elapsed_ms`, `revision` | `m01-generation-runs.ts` |
| `generation_runs` | 根动作下的生成运行 | `run_id`, `root_action_id`, `binding_json`, `status`, `open_key` | 同上 |
| `generation_attempts` | 每次模型尝试与用量收据 | `attempt_id`, `reservation_id`, `run_id`, `attempt_json`, `usage_receipt_json`, `invocation_nonce` | 同上 |
| `generation_artifacts` | 生成产物（部分/完整） | `artifact_id`, `attempt_id`, `run_id`, `artifact_json`, `revision`, `status` | 同上 |
| `llm_calls` | LLM 调用统计与历史（模型、用途、token、耗时、成败） | `id`, `model_id`, `model_name`, `purpose`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `duration_ms`, `success`, `error_message` | `baseline-schema.ts` |

补充：`characters_m02`、`import_runs_stage_v3`、`consistency_exemptions_m08` 是迁移过程中的临时表名，迁移结束后改名/删除，不是稳定逻辑表。

## 3. 知识库与向量检索

### 3.1 文件与存储

- 入口：`electron/knowledge-base.ts`（业务编排、导入、恢复、重排）、`electron/vector-store.ts`（LanceDB 读写、检索、可移植快照）、`electron/lance-database.ts`（连接封装）。
- 目录：`<projectRoot>/.ai-novel/lancedb/`；表目录形如 `<tableName>.lance`。
- 注册文件：`<projectRoot>/.ai-novel/embedding-spaces.json`，记录 `activeGeneration`、`spaces[]`（`generation`, `tableName`, `modelFingerprint`, `vectorDimension`, `distanceMetric`, `status`, `createdAt`）。没有注册文件时可按旧表 `chunks` 推断 legacy 空间（`vector-store.ts:494-519`）。
- 知识副本：`<projectRoot>/.ai-novel/knowledge-copies/<sha256(docId)>.json`，保存原文全文、`indexedHash`、`edited`、`indexDirty`；用于「索引与可读原文分离」及用户编辑副本重新索引。
- 向量写入支持 `addChunks`、`replaceDocumentChunks`、`storeRebuiltVectors`、`restoreFinalChapterChunks`，采用表版本 `checkout`/`restore` 做失败回滚；不是数据库事务，依赖 LanceDB 表版本。

### 3.2 LanceDB 表结构与索引/距离

`electron/lance-database.ts`：

```ts
connect(directory, { storageOptions: { new_table_data_storage_version: '2.0' } })
export { Index } from '@lancedb/lancedb'
```

仓库中没有调用 `Index` 或 `createIndex/createFtsIndex`；表均未建立 ANN 向量索引或 LanceDB FTS 索引，检索是扫描/过滤。`Index` 仅为重导出。表优化只做 `table.optimize({ cleanupOlderThan })`（合并 fragment、清理旧版本），当 fragment 数达到 50 时触发（`services/knowledge-tidy.ts`）。

| 表 | 作用 | 字段（Arrow schema） |
|---|---|---|
| `chunks` | 权威文本块表（不随 embedding 空间变化） | `id` Utf8, `docId` Utf8, `fileName` Utf8, `chapterNumber` Int32(nullable), `chapterTitle` Utf8(nullable), `text` Utf8, `chunkIndex` Int32, `totalChunks` Int32, `importedAt` Utf8, `corpusKind` Utf8；后续可补 `materialRole` 列 |
| `documents` | 文档元数据 | `id`, `fileName`, `importedAt`, `chunkCount`, `filePath`, `corpusKind`, `materialRole?`（由 `writeDocumentInfo` 直接写入） |
| `chunks__space_<generation>` | 某一 embedding 空间的向量表 | 上述文本列 + `vector` FixedSizeList<Float32>(dimension)，不允许为空（`embeddingChunkSchema()`） |

- 距离度量：默认 `l2`（`DEFAULT_DISTANCE_METRIC`）；`embeddingSpaceFor()` 在 `knowledge-base.ts:97-105` 固定写 `distanceMetric: 'l2'`。读取侧支持 `l2` / `cosine` / `dot`：`generation-knowledge-source.ts:214` 调用 `table.vectorSearch(queryVector).distanceType(distanceMetric)`；`vector-store.ts` 的普通检索使用 `table.search(queryVector)`（未显式传 distanceType，由表默认距离决定）。相似度换算：`l2/cosine` 用 `1/(1+distance)`，`dot` 用 `sigmoid(distance)`（`generation-knowledge-source.ts:214-221`）。
- 模型空间隔离：`modelFingerprint = "${protocol}|${baseUrl}|${modelName||'default'}"`；换模型或维度不一致时不会复用旧向量表，需要显式重建（报 `EMBEDDING_SPACE_REINDEX_REQUIRED` 或 `EMBEDDING_SPACE_CHANGED`）。

### 3.3 Embedding 来源与维度

- 文件：`electron/embedding.ts`，支持两种协议：
  - OpenAI 兼容：`POST {baseUrl}/v1/embeddings` 或 `{baseUrl}/embeddings`（`buildOpenAIEmbeddingUrl`），请求 `{ model, input: string[] }`，头 `Authorization: Bearer <apiKey>`；默认模型 `text-embedding-3-small`。
  - Gemini：`POST .../models/{model}:batchEmbedContents`，头 `x-goog-api-key`，请求 `{ requests: [{ model: 'models/x', content: { parts: [{ text }] }, taskType: 'RETRIEVAL_DOCUMENT' }] }`；默认模型 `gemini-embedding-001`。
  - Ollama / LM Studio / 自定义等走 OpenAI 兼容协议；若 Ollama 配置了 `http://...:11434/api`，embedding 会提示改用 `/v1`（`EMBEDDING_OLLAMA_NATIVE_URL`）。
- 维度：代码不硬编码固定维度。响应中每个向量必须是非空、等长、有限数字数组；首个向量长度作为维度，并校验同批/跨批一致；维度随 `EmbeddingSpace.vectorDimension` 写入注册文件。发布冒烟专用通道支持 768/1536（仅特定环境变量 + token 时启用，不参与正常业务）。
- 分块与批处理（`src/shared/embedding-options.ts`）：默认 `chunkSize=500` 字符、`overlap=50`、`batchSize=50`；低显存预设 `300/30/4`。`chunkText()` 先按空行分段，超长段按句/字符切并保留 overlap。
- 写入失败降级：导入时若 embedding 请求失败或无 API key，仍写入文本块（`text-only` 模式）；`planIncrementalEmbedding` 决定是否只有文本。后续可用 `fillDocumentVectors` 补向量、`backfillVectors` 全量重建（最多 4 并发请求，500 块或 5 秒刷盘一次，失败退避重试，`embedding-rebuild.ts`）。

### 3.4 Rerank

- 文件：`electron/rerank.ts`；配置解析在 `src/shared/rerank-config.ts`。
- 请求：`POST {baseUrl}/rerank`（自动补 `/rerank`），`Content-Type: application/json`，可选 `Authorization: Bearer`，body `{ model, query, documents: string[], top_n }`，`redirect: 'error'`，默认 10 秒超时；校验响应 `results[]` 中的 `index` 与 `relevance_score` 完整性，按分数排序取 topN。
- 候选上限：`RERANK_CANDIDATE_COUNT = 40`；候选超过 40 或未配置 rerank 时退回原顺序并记录 `KnowledgeRankingFallback`，不阻断生成。
- 配置来源：`resolveRerankConfig()` 仅当模型 `purposes` 包含 `rerank` 才启用；默认不支持自动复用 embedding 模型（`AUTO_REUSE_EMBEDDING=false`）。

### 3.5 检索流程

普通检索 `vector-store.ts:searchInternal`：

1. 若传入可用 `queryVector` 且当前 active embedding 空间与 `modelFingerprint`/维度匹配，执行 LanceDB 向量检索，取 topK（带 `corpusKind` 过滤、排除 stale 副本）；分数 `1/(1+distance)`。
2. 关键词检索：对 `chunks` 调用 `services/knowledge-word-search.ts`，不是 LanceDB FTS 索引，而是通过 `query().where(...)` + `character_length`/`replace` 计算词频，结合 `src/shared/full-text-search.ts` 的 BM25 风格词评分；小表（≤2500 行）整表扫描，大表并行分列扫描。
3. 融合：`src/shared/knowledge-recall.ts` 的 `fuseRecall()`，倒数排名融合 RRF，`k=60`；对相同 `[fileName,text]` 去重，再截断 topK。
4. 生成知识快照的检索（`services/generation-knowledge-source.ts`）额外按 lane（author/history）、章节关联、每文档配额召回；如果启用 rerank，则先取最多 40 个候选（`recallKnowledgeCandidates`），用 `rankPassages()` 重排，再冻结并核对来源版本；检测检索期间表版本变化（`CHANGED_DURING_READ`）会退回原顺序或重新读取。
- 读取一致性：生成侧用 `readStable()` 固定表版本并 `checkout`，读取结束核对版本与 `embedding-spaces.json` 哈希；知识写入受 `withKnowledgeSourceGate` 的进程内串行门保护。

### 3.6 对外 API（便于后续替代实现）

`electron/knowledge-base.ts` 主要导出：

```ts
captureKnowledge(req: KnowledgeRequest): Promise<GenerationKnowledgeSnapshotV2>
searchKnowledge(query: string, projectPath: string, protocol: 'openai'|'gemini', model: EmbeddingModel, topK?: number, excludedCorpusKinds?: readonly KnowledgeCorpusKind[]): Promise<SearchResult[]>
searchKnowledgeFTS(query: string, projectPath: string, topK?: number, excludedCorpusKinds?: readonly KnowledgeCorpusKind[]): Promise<SearchResult[]>
listDocuments(projectPath: string): Promise<DocumentInfo[]>
listStaleDocuments(projectPath: string): Promise<string[]>
readDocumentCopy(docId: string, projectPath: string): Promise<KnowledgeCopyView>
saveDocumentCopy(docId: string, content: string, expectedContentHash: string, projectPath: string, model: EmbeddingModel): Promise<{ success: boolean; error?: string; copy?: KnowledgeCopyView; searchError?: string }>
fillDocumentVectors(docId: string, projectPath: string, protocol: 'openai'|'gemini', model: EmbeddingModel, guard?: KnowledgeImportGuard): Promise<void>
removeDocument(docId: string, projectPath: string): Promise<boolean>
clearPlanningMaterials(projectPath: string, confirmedIds: string[], assertActive: () => void): Promise<boolean>
clearKnowledgeBase(projectPath: string): Promise<boolean>
getKnowledgeStats(projectPath: string): Promise<{ documentCount: number; totalChunks: number; vectorDimension: number }>
importText(text: string, fileName: string, projectPath: string, protocol: 'openai'|'gemini', model: EmbeddingModel, materialRole: KnowledgeMaterialRole, options?: KnowledgeImportGuard & { supersedes?: (document: DocumentInfo) => boolean }): Promise<KnowledgeImportResult>
importPlanningMaterial(...): Promise<KnowledgeImportResult>
planningImportConflicts(materials, projectPath, linkedChapters): Promise<PlanningImportConflict[]>
importReferenceText(text, fileName, stableImportKey, chapterNumber, runId, executionAuthority, projectPath, protocol, model): Promise<ReferenceImportResult>
getVectorlessCount(projectPath: string, protocol: 'openai'|'gemini', model: EmbeddingModel): Promise<UnindexedChunks>
backfillVectors(projectPath: string, protocol: 'openai'|'gemini', model: EmbeddingModel, configured?: () => ConfiguredEmbedding): Promise<KnowledgeRebuildResult>
missingFinalChapters(projectPath, assertActive, draftId?): Promise<MissingFinalChapter[]>
readProtectedFinalCopy(projectPath, draftId, assertActive): Promise<string | null>
restoreFinalChapters(projectPath: string, draftIds: number[], model: EmbeddingModel, assertActive: () => void): Promise<{ success: boolean; restored: number; error?: string }>
```

`electron/vector-store.ts` 主要导出：

```ts
getConnection(projectPath: string): Promise<Connection>
closeConnection(projectPath: string): void
closeVectorStoreForMigration(projectPath: string): { closed: true; release: () => void }
knowledgeStoreSupportsCommits(projectPath: string): boolean
validateRegistry(value: unknown): EmbeddingSpaceRegistry
getEmbeddingSpaces(projectPath: string): Promise<EmbeddingSpaceRegistry>
planIncrementalEmbedding(projectPath: string, embeddingSpace: KnownEmbeddingSpace): Promise<IncrementalEmbeddingPlan>
usableVectors(texts: readonly string[], vectors: unknown, dimension?: number): number[][]
openEmbeddingRebuild(projectPath, embeddingSpace, vectorDimension): Promise<EmbeddingRebuildRound | undefined>
storeRebuiltVectors(projectPath, space, chunks): Promise<number>
addChunks(projectPath, docId, fileName, chunks, embedding?, filePath?, metadata?): Promise<{ success: boolean; chunkCount: number; removed?: string[]; error?: string }>
replaceDocumentChunks(projectPath, docId, chunks, copy): Promise<{ success: boolean; chunkCount: number; error?: string }>
documentChunksWithoutVectors(projectPath, docId, space): Promise<{ space: EmbeddingSpace; ids: string[] } | undefined>
documentChunksToFill(projectPath, docId, space, ids): Promise<ChunkText[]>
removeDocument / removeDocuments / clearAll(projectPath, ...): Promise<boolean>
search(projectPath, queryText, vector?, topK?, excludedCorpusKinds?): Promise<SearchResult[]>
readDocuments / listDocuments(projectPath): Promise<DocumentInfo[]>
getDocumentIntegrity(projectPath, docId): Promise<DocumentIntegrity>
getStats(projectPath): Promise<KBStats>
getChunksWithoutVectors(projectPath, space): Promise<UnindexedChunks>
readPortableKnowledgeSnapshot(projectStorageRoot): Promise<PortableKnowledgeSnapshot>
restorePortableKnowledgeSnapshot(projectStorageRoot, value): Promise<void>
verifyPortableKnowledgeSnapshot(projectStorageRoot, value): Promise<boolean>
readKnowledgeCopy / writeKnowledgeCopy / knowledgeCopyIndexed / staleCopyDocuments
```

## 4. 模型接入

### 4.1 目录与协议

`electron/llm/` 文件清单：

- `provider.interface.ts`：`ILLMProvider`（`requestUrl`, `generate`, `generateStream`）、`LLMGenerateOptions`、`LLMStreamOptions`、`InBandReasoningStream`（解析思维链标签）。
- `llm-factory.ts`：按 `model.protocol` 选 provider。
- `openai-provider.ts`：OpenAI Chat Completions 兼容协议。
- `openai-responses-provider.ts`：OpenAI Responses API。
- `gemini-provider.ts`：Gemini `generateContent` / `streamGenerateContent`。
- `anthropic-provider.ts`：Anthropic Messages API。
- `openai-compatible-endpoint.ts`、`gemini-endpoint.ts`、`model-fetch.ts`、`opencode-go.ts`：URL/请求封装与代理。
- `provider-context-length.ts`、`provider-http-failure.ts`、`connection-advice.ts`、`transport-diagnostics.ts`、`sse-html-guard.ts`、`visible-stream.ts`、`generation-parameter-policy.ts`：错误码、上下文/参数降级、诊断、流可见性过滤。
- `reasoning-probe.ts`、`auto-reasoning-probe.ts`：reasoning 能力探测与自动探测协调。
- 单测在 `electron/llm/__tests__/`。

协议枚举只有 4 个：`openai`、`openai-responses`、`gemini`、`anthropic`（`src/shared/model-protocols.ts`）。「provider」是预设/品牌层（`src/shared/provider-presets.ts`）：`openai`、`xai`、`siliconflow`、`novelai`、`deepseek`、`bigmodel`、`bigmodel-anthropic`、`gemini`、`opencode-go`、`ollama`、`lmstudio`、`custom`。Ollama、LM Studio、自定义及其他 OpenAI 兼容服务最终都走 `openai` 协议；没有独立的 Ollama 原生 provider 实现（Ollama 仅按 OpenAI 兼容 `/v1` 使用，embedding 会拒绝 `:11434/api`）。

### 4.2 流式与非流式

- 底层 HTTP 全部用全局 `fetch`（`modelFetch`），不是 `node:http` 手写请求：
  - `modelFetch` 调用 `fetch(url, { ...init, redirect: 'error', dispatcher: waitingUpTo(silenceMs) })`；
  - `waitingUpTo` 通过 `globalDispatcher()` 设置 undici `headersTimeout/bodyTimeout`；
  - `global-dispatcher.ts` 从 Node 全局 symbol 取 undici dispatcher；`network-proxy.ts` 用 `http.setGlobalProxyFromEnv` 安装代理，并对本机地址直连；
  - 请求前拒绝 URL 中内嵌的用户名/密码（`parseModelUrl`）。
- 流式响应：provider 调用 `res.body.getReader()` + `TextDecoder(..., { stream: true })` 自行解析 SSE 行（`data:`），不依赖 SDK：
  - OpenAI Chat：`stream: true`、`stream_options: { include_usage: true }`，解析 `choices[].delta.content`、`reasoning_content`/`reasoning`、`usage`；见 `openai-provider.ts:196-410`。
  - OpenAI Responses：`stream: true`，解析 `response.output_text.delta`、`response.reasoning_*` 等事件；见 `openai-responses-provider.ts:200-390`。
  - Gemini：`streamGenerateContent?alt=sse`，解析 `candidates[].content.parts[]`（`thought` 标记 reasoning）；见 `gemini-provider.ts:151-315`。
  - Anthropic：`/v1/messages` 流式，解析 `content_block_delta` 的 `text_delta` / `thinking_delta`；见 `anthropic-provider.ts:178-460`。
- 流式统一具备：AbortSignal 取消、首字节/静默超时、SSE HTML 错误页防护、`VisibleStreamFilter` 过滤可见文本、`InBandReasoningStream` 提取内联思维链、流内错误码映射、usage/思考 token 采集；对上层回调 `onChunk/onReasoning/onDone/onError`。
- 非流式：`generate()`，各 provider 传 `stream: false` 或不传流式标记，读取 JSON 后统一返回 `LLMResponse`（`content`、`finishReason`、`usage`、`thinking`、可选 `advice`/`insufficientBalance`）。
- 生成入口：`electron/services/main-generation-owner.ts:148` 调 `provider.generateStream(...)`；连接测试/封面生成等走 `generate()`（`controllers/llm-controller.ts:639`、`services/book-cover-service.ts:294`）。

### 4.3 工具调用

- 当前 `ILLMProvider` 入参只有 `messages: Array<{ role: string; content: string }>`，请求体没有 `tools`、`tool_choice`、`functions` 字段；四个 provider 也没有解析 `tool_calls` / `function_call` / Responses 的 function call 输出。结论：**模型层未实现原生工具调用协议**。
- 仓库存在 MCP 管理（`electron/mcp/mcp-manager.ts`）与 agent 上下文（`services/agent-generation.ts`、`agent-generation-context.ts`），但工具定义以文本/上下文形式注入提示，不是 provider 原生 tool calling；若需要原生工具调用，须在协议层新增。

### 4.4 思考 / reasoning 探测

- `reasoning-probe.ts`：`probeModelReasoning(model, ...)`、`probeOpenAIReasoning(model, ...)`、`probeDeadlineMs`、`compareReasoningTokens`、`standardLowCandidate`。对候选请求体（`reasoning_effort`、`thinking_budget`、`enable_thinking`、Gemini `thinkingConfig` 等）发探测请求，根据返回的 reasoning token 数/字段判断支持与有效性。
- `auto-reasoning-probe.ts`：`createAutoReasoningProbeCoordinator()`，按模型指纹缓存探测结果、并发探测去重、负缓存/隔离；IPC 入口 `llm:probe-reasoning`、`llm:auto-probe-reasoning`（`controllers/llm-controller.ts`）。探测结果写入 `ModelProfile.reasoningMapping` / `reasoningMappingProvenance` / `reasoningAutoProbe`。
- 运行时 reasoning 参数生成：`generation-parameter-policy.ts` 的 `resolveGenerationParameters()` 结合已验证 mapping 生成 `ProviderReasoningDirective`；provider 按 adapter 映射到字段（`openai-reasoning-effort`、`openai-thinking-budget`、`siliconflow-v4-thinking`、`deepseek-v4-thinking`、`gemini-thinking-budget`、`gemini-thinking-level`）。
- 模型若把思考内容内联在正文，`InBandReasoningStream` 与各 provider 的 `stripThinking` 统一剥离并回调 `onReasoning`；usage 中的 `reasoning_tokens`/`thoughtsTokenCount` 单独统计。

### 4.5 Embedding、Rerank、模型发现

- Embedding：`electron/embedding.ts`，仅 `openai` / `gemini` 两种协议（`ModelProtocolTraits.embedding` 决定；Anthropic 无 embedding）。调用 `modelFetch`，默认静默超时 30 分钟；逐批请求并严格校验数量、index、向量维度。知识库入口在 `controllers/kb-controller.ts` 读取 `models.json` 中 `purposes` 含 `embedding` 的模型。
- Rerank：`electron/rerank.ts`，独立于 LLM provider，直接全局 `fetch`（未走 `modelFetch` 的静默超时/URL 凭据校验）；导出 `rerankUrl`、`requestOrder`、`rankPassages`、`rerankRecallCount`。
- 模型发现：`electron/services/model-discovery-service.ts`，按协议拼 `/models`（OpenAI/OpenAI Responses/Anthropic）或 Gemini/Ollama 原生端点，返回模型列表与上下文窗口等能力；结果用于设置页。

## 5. 配置存储与密钥安全

- 全局数据根（非项目目录）：
  - 默认 `app.getPath('appData')/ai-novel-writer`，可被 `STORAGE_ENVIRONMENT.canonicalTarget` 覆盖；`app.getPath('userData')` 被显式设置为该目录下的 `ai-novel-writer`（`electron/main.ts:81-83`，`services/app-data-locator.ts`）。
  - 当前采用代际目录：实际生效路径为 `.../generations/<uuid>`（`global-data-migration.ts`），由 `installGlobalDataLocator()` 写入 `VELA_HOME`。
- 文件：
  - `config.json`：`GlobalConfig`，含主题、默认模型 id、`defaultEmbeddingModelId`、自动打开、编辑器字体、`proxy` 等；
  - `models.json`：`ModelProfile[]`，字段含 `id/name/provider/protocol/modelName/apiKey/baseUrl/temperature/maxTokens/purposes/embeddingOptions/reasoningMapping/...`；`purposes` 取 `generation|refinement|summary|embedding|rerank`；
  - `recent-projects.json`、`mcp_config.json`、`prompts/`、`skills/`、`skins/`。
- 保存方式：`utils/config-utils.ts:writeJsonFile()` 写同目录临时文件（`0o600`）、`fsync`、再原子 `rename`；没有加密包装。
- **模型 API Key 现状：明文保存在 `models.json` 的 `apiKey` 字段中**。读写均在 `controllers/llm-controller.ts:99-119`；`global-data-migration.ts` 冲突检查也直接比较 `model.apiKey`。仓库未用 `safeStorage` 加密模型 API Key。
- 唯一使用 `safeStorage` 的是云备份（WebDAV）凭据：`controllers/cloud-backup-controller.ts:267` 向 `services/cloud-credential-store.ts` 注入 `SafeStorage`，密文写入全局数据目录 `cloud-backup-credentials.json`（`encryptedSecretBase64`）；系统不可用时可能退化为会话内存保存。
- `electron/security/` 目录并不是密钥加密模块：
  - `file-capability.ts`：Windows 文件能力（`SecureFileCapability`）父子路径构造；
  - `windows-safe-file-system.ts/.cs`、`darwin-safe-file-system.m`：Windows/macOS 安全文件系统身份校验、路径防符号链接与 TOCTOU 辅助；
  - 安全存储相关但不在该目录：`services/import-source-identity-secret.ts` 在 `userData/import-source-identity.secret` 保存 32 字节随机密钥（`0o600`，用于旧导入来源身份桥接的 AES 加密，密钥本身不加密）；`import_legacy_identity_bridge` 表存 AES-GCM 密文、IV、auth tag。
- Android 移植注意：`models.json` 明文密钥不符合移动端密钥库习惯，应改为 Android Keystore / EncryptedSharedPreferences 或统一的安全存储抽象；`safeStorage` 在 Android WebView 不存在，需要替换。

## 6. 项目数据目录结构

一个作品根目录（`projectRoot`）由 `project-data-locator.ts`、`project-access.ts`、`project-format-migration.ts` 管理，规范布局如下：

```
<projectRoot>/
├─ <章节名>.txt                     # 定稿实体稿投影（manuscript-publisher.ts 写到根目录）
└─ .ai-novel/                       # 规范隐藏存储目录（CANONICAL_PROJECT_DIRECTORY）
   ├─ project.json                  # 项目清单：schemaVersion/kind/projectId/createdAt/storageFormat/storageVersion
   ├─ project.db                    # SQLite 主库
   ├─ project.db-wal / -shm / -journal
   ├─ lancedb/                      # LanceDB 目录（chunks/documents/chunks__space_*.lance）
   ├─ embedding-spaces.json         # 向量空间注册表
   ├─ knowledge-copies/             # 知识文档副本 JSON
   ├─ avatars/<hash(characterId)>/<revision>-<contentHash>.<ext>  # 角色头像
   ├─ cover/                        # 封面：cover.json + 图片文件（book-cover-service.ts）
   ├─ prompts/                      # 项目级提示词
   ├─ skills/                       # 项目级 skill
   ├─ writing-skills.json
   ├─ partial_arch.json / partial_arch/   # 遗留架构草稿资产
   ├─ chapter_creation_log.json     # 章节创建日志（兼容资产）
   ├─ temp/                         # 临时文件与硬链接探测
   ├─ cache/ logs/ trash/           # 缓存、日志、回收站
   └─ vectors.json(.migrated/.migration-journal.json)  # 旧向量存储遗留文件；存在时知识库报 LEGACY_VECTOR_MIGRATION_BLOCKED
```

- `project.json` 由 `src/shared/project-format.ts:parseCanonicalProjectManifest()` 校验；`project-data-locator.ts:manifestState()` 校验目录链、文件类型、`nlink`、可选迁移日志 `.ai-novel-migration/journal.json`。
- 旧格式：根目录 `.vela/vela.db` 等为旧存储；`project-format-migration.ts` 做 `.vela` → `.ai-novel` 迁移（隔离、校验、原子切换与日志）。存在 `.vela` 且尚未迁移时 `manifestState()` 报 `PROJECT_MIGRATION_REQUIRED`。
- 其他资产：定稿 `.txt` 文件名由 `manuscript-publisher.ts` 生成（`第N章 标题.txt`，冲突时加 `(<finalizationId前12位>)` 后缀）；项目名称存 `project_core`；封面在 `.ai-novel/cover/cover.json` 及图片；角色头像在 `.ai-novel/avatars/` 并登记在 `character_avatar_assets`。导入的外部原稿不复制到项目根，而存入导入快照表/知识库。
- 项目归属管理：`services/project-access.ts` 负责会话租约/根路径与清单校验；`project-data-locator.ts` 负责数据根授权；`project-format-migration.ts` 负责旧目录升级。

## 7. 原生 / 平台相关模块

| 模块 | 版本/形态 | 使用位置与用途 | Android/WebView 可用性 |
|---|---|---|---|
| `better-sqlite3` | `^13.0.3`，原生 C++ addon（同步 API） | `electron/database.ts`、`migrations/*`、几乎全部 `repositories/*`、`services/sqlite-project-migration.ts`、`project-archive/restore` worker 等 SQLite 访问 | **不可用**。需 Node 原生模块加载能力，WebView 无 Node/ABI 加载。替代：Android 原生 SQLite/Room（JNI/插件桥接）或 WASM SQLite（需评估同步语义与性能）。 |
| `@lancedb/lancedb` | `0.22.3`，Rust/Node 原生绑定 | `electron/lance-database.ts`、`vector-store.ts`、`knowledge-base.ts`、`services/generation-knowledge-source.ts`、`knowledge-tidy.ts`、`services/vector-migration-snapshot.ts` | **不可用**。package 的 `optionalDependencies` 仅列 darwin-arm64/darwin-x64/win32-x64，无 Android 构建。替代：本地向量索引方案（SQLite-vec 等）或远端服务。 |
| `apache-arrow` | `^18.1.0`，JS/TS（含 WASM 组件） | `vector-store.ts`（构造 Arrow Schema/读取列）、`knowledge-word-search.ts`、`vector-migration-snapshot.ts` | 纯 JS 部分理论可在 WebView 运行，但当前主要服务 LanceDB 表接口；脱离 LanceDB 后可移除或仅在替代实现中保留。 |
| `yauzl` | `^2.10.0`，纯 JS ZIP 读取器（Node Buffer/stream） | `services/portable-project-archive.ts`（`.ainovel` 归档）、`docx-extraction-service.ts`、`epub-extraction-service.ts` | WebView 无 Node `Buffer`/`stream` 默认实现，不能直接运行；可换 `fflate`/`zip.js`/原生解压或 polyfill。 |
| `esbuild` | `^0.28.1`，devDependency | 仅构建/测试脚本：`scripts/build-usage-stats-worker.mjs`、`scripts/build-release-vector-smoke-runner.mjs`、`scripts/eval/*`、部分测试；运行时 electron 代码不引用 | 开发机可用，**不进 App 运行时**，与 Android 无关。 |
| `node:worker_threads` | Node 内置 | `services/project-sqlite-host.ts` + `project-sqlite-worker.ts`（open/peek 项目库）；`portable-export-host.ts` + `portable-export-worker.ts`（可移植导出）；使用 `SharedArrayBuffer` + `MessagePort` | **WebView 不可用**。需改 Web Worker（纯 JS 方案）或 Android 后台线程/WorkManager；现有 worker 还负责 `electron` 桩替换与跨线程导出任务。 |
| `node:fs` / `node:path` / `node:crypto` / `node:http` | Node 内置 | 广泛用于项目目录、哈希校验、代理、原子文件写入；`global-dispatcher` 依赖 undici 全局 dispatcher | WebView 均不可用，必须经 Capacitor/原生桥或改为浏览器文件 API + 原生存储。 |

补充：Vite 构建把 `better-sqlite3`、`@lancedb/lancedb`、`yauzl` 标为 external（`vite.config.ts:29`），说明它们只存在于 Electron 主进程 bundle/运行时，不会被渲染进程打包。`apache-arrow` 与 `esbuild` 未列 external。

## 8. 备份、恢复、导入导出实现位置

| 能力 | 实现位置 | 要点 |
|---|---|---|
| 项目归档导出（`.ainovel`） | `electron/services/project-archive-service.ts`（`exportPortableProject`、`sanitizePortableDatabase`、`assertPortableExportPaths`） | 导出前对 SQLite 做脱敏/裁剪（字段策略 `portable-project-field-policy.json`、`portable-project-format.ts`），清除 `llm_calls`、`import_legacy_identity_bridge`、`text_metric_versions` 等机器态表；`VACUUM` + WAL checkpoint；写历史投影。通过 `portable-export-host.ts` 交给 worker（`portable-export-worker.ts`）执行，产出 zip 容器（`portable-project-archive.ts`，使用 `yauzl` 读取/自写 ZIP）。 |
| 项目归档恢复 | `electron/services/project-restore-service.ts`（`restorePortableProject`） | 解包到 staging，校验 manifest/schema/归档哈希，生成新项目 id，写入 `.ai-novel` 与 `project.json`；处理 `portable-runtime-freeze.json`、`portable-transfer-authority.json`；拒绝覆盖已有目标；有安装日志/预留标记防中断。 |
| 可移植知识库快照 | `vector-store.ts`（`readPortableKnowledgeSnapshot`、`restorePortableKnowledgeSnapshot`、`verifyPortableKnowledgeSnapshot`、`serialize/parsePortableKnowledgeSnapshot`）与 `portable-project-assets.ts` | 知识库以 `portable-knowledge-source.json` 随归档迁移；恢复时重建 LanceDB 表与文本块（向量可重建），不直接搬 LanceDB 文件。 |
| 云端备份/恢复（WebDAV） | `electron/services/webdav-backup-service.ts`（`WebDavBackupService`：checkConnection/appendGeneration/listGenerations/downloadGeneration）+ `controllers/cloud-backup-controller.ts` + `services/cloud-project-binding-store.ts` + `services/cloud-credential-store.ts` | 基于导出归档做代际（generation）上传/下载；凭据用 `safeStorage` 加密；项目绑定记录在全局数据目录；有超时/大小限制与冲突错误码。 |
| 项目导入（作者原稿/参考资料） | `controllers/import-controller.ts`（IPC 入口）、`services/import-inspection-store.ts`、`docx-extraction-service.ts`、`epub-extraction-service.ts`、`manuscript-sections.ts`、`repositories/import-run-repository.ts`、`services/import-generation.ts` | 解析 TXT/MD/DOCX/EPUB，生成章节清单与预览；确认后写 `import_runs`/章节快照/知识库文档；分阶段账本与收据保证幂等/可恢复。 |
| 旧项目格式迁移 | `electron/services/project-format-migration.ts`（`.vela` → `.ai-novel`）、`services/legacy-project-copy-import.ts`（`project:import-legacy-copy`）、`controllers/project-controller.ts:409` | 旧目录迁移为规范格式；旧 library 项目可复制导入；只读旧源、staging 构建、校验后切换。 |
| 生成阶段账本/审计 | `repositories/generation-run-repository.ts`、`services/generation-run-service.ts`、`repositories/generation-ledger-admission.ts` | `generation_roots/runs/attempts/artifacts` 持久化预算、幂等与用量；项目打开时做 ledger 准入。 |
| 联网代理 | `electron/network-proxy.ts`、`electron/global-dispatcher.ts` | 全局 undici dispatcher 注入代理；对本地地址直连；代理失败归类；Android 需替换为平台网络栈或 OkHttp/WebView 代理。 |

## 9. Android 移植风险清单（基于以上事实）

1. 数据访问层整体依赖同步 `better-sqlite3` 与 Node 文件系统；各仓储方法默认直接调用 `getProjectDb()`，无异步接口。移植需先定义异步 Repository 接口，或通过原生桥把 SQLite 操作放到 Android 侧并在 JS 层返回 Promise。
2. Schema 迁移强依赖 `sqlite_master` 指纹、`user_version`、事务、触发器与视图（M07 软删除视图、M08 只追加事件、M05 触发器）；替代 SQLite 实现必须保留这些语义，否则项目格式校验/归档会拒绝。
3. LanceDB 的 Arrow Schema、表版本 checkout/restore、向量空间 registry 与「文本副本 vs 向量表」双写回滚逻辑耦合较深；换向量方案至少应保留 `chunks`/`documents` 逻辑字段、`embedding-spaces` 的模型指纹/维度隔离语义，以及 `knowledge-base.ts` 的对外 API。
4. Embedding/Rerank/SSE 请求可保留标准 fetch 语义，但 `modelFetch` 的 undici dispatcher、`AbortSignal` 超时与代理能力在 WebView 中需重新实现；`models.json` 明文 API Key 与 `safeStorage` 仅用于云备份的现状，Android 上应统一改为 Keystore。
5. `yauzl`、`worker_threads`、Node `fs/crypto` 在 WebView 不可用；DOCX/EPUB 解析、`.ainovel` 归档和导出 worker 要换纯前端/原生实现或迁移到 Android 后台任务。`esbuild` 仅构建期工具，不影响运行时。
6. 仓库未实现原生 LLM 工具调用；如后续需要 MCP/工具调用，应在 `ILLMProvider` 协议层新增，而不是沿用当前以文本注入的 agent 上下文方式。
