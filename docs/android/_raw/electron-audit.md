# Pagekin Electron 主进程源码审计（Android 移植前置）

- 仓库：`/workspace/Pagekin`，分支 `feature/pagekin-android`
- 范围：`electron/` 目录（不含 `__tests__` 的行为分析；测试文件仅作参考）
- 规模：非测试 `.ts` 共 249 个、约 69,494 行；其中 services 107 + usage-stats 5、repositories 42、controllers 29、llm 19、migrations 20。
- 说明：本文只记录源码可见事实；未出现的功能（如 Tray）明确标注为“不存在”。

## 1. 主进程入口与启动流程（electron/main.ts）

`electron/main.ts`（317 行）是唯一 Electron 主进程入口，关键步骤如下：

1. **运行环境准备**：Windows 追加 `disable-gpu-sandbox`、设置 `app.setAppUserModelId(APP_ID)`；解析 `APP_ROOT`、`MAIN_DIST`、`RENDERER_DIST`、`VITE_PUBLIC`（main.ts:54-69）。
2. **userData 定位**：读取命令行 `--user-data-dir`（必须绝对路径），否则 `app.setPath('userData', resolveDefaultUserData(app.getPath('appData')))`，默认 `appData/ai-novel-writer`（main.ts:78-84）。
3. **单实例**：`configureSingleInstanceRuntime` 调 `app.requestSingleInstanceLock()`；二次启动聚焦已有窗口（main.ts:95-101）。
4. **发布冒烟模式**：支持 `--ai-novel-release-smoke=...` 的 vector smoke 与 official-homepage smoke，强制隔离目录 + 一次性 token，90 秒超时，跑完写证据 JSON 并 `app.exit(0)`（main.ts:86-126, 213-236）。
5. **`app.whenReady()` 主流程**（main.ts:209-287）：
   - 非 dev 安装应用菜单 `installApplicationMenu()`；
   - 安装 IPC 慢调用日志 `installIpcSlowCallLog(ipcMain)`，并用 `guardIpcRegistration` + `rejectUnlistedIpc(app.isPackaged)` 强制通道注册校验；
   - 注册 `startup-controller`（startup 状态、外观 ack 等），早于全局数据就绪，供阻塞界面使用；
   - `prepareGlobalRuntime()`：`runGlobalDataMigration` 迁移/校验全局数据 -> `activateGlobalData` -> `ensureVelaHome()` -> `normalizeGlobalPrompts`；失败则设置 `startupBlockedCode` 并以 `frame: true` 窗口展示阻塞页（main.ts:253-257, 301-317）；
   - `applySavedNetworkProxy()` 应用已保存代理；
   - `registerIPCHandlers()` 注册全部业务 Controller，返回 `cancelAllAutoProbes` 并挂到 `before-quit`；
   - `registerMCPHandlers()` 注册 MCP 相关 9 个通道；
   - `createWindow()` 创建主窗口；
   - `startUpdateRuntime(...)` 启动更新运行时（Windows 用 electron-updater，macOS 仅提醒，Linux 手动下载/打开发布页）。
6. **窗口创建与页面加载**（main.ts:135-172）：`BrowserWindow` 1440×900、最小 1024×640，`nodeIntegration: false`、`contextIsolation: true`、`preload: preload.mjs`；关闭菜单栏；设置 `setWindowOpenHandler` 仅允许官方主页外链走 `shell.openExternal`，`will-navigate` 阻止渲染进程任意跳转；dev 加载 `VITE_DEV_SERVER_URL`，生产 `loadFile(dist/index.html)`；非阻塞启动时安装未保存关闭守卫 `installWindowCloseGuard`。
7. **生命周期事件**：`window-all-closed` 非 macOS 退出；`activate` 在启动完成后无窗口时重建；`before-quit` 取消自动推理探测（main.ts:194-207, 260）。
8. **协议注册**：**没有**调用 `protocol.registerSchemesAsPrivileged` / `protocol.handle` 注册自定义协议；生产通过 `file://` 加载 `index.html`，启动控制器记录渲染 URL 作为 sender 校验基准（main.ts:243）。
9. **托盘**：**不存在** `Tray` / 托盘创建代码（全仓 `grep Tray` 无结果）；只有关闭守卫与窗口控制。
10. 启动异常兜底：`whenReady` 失败时置 `startupBlockedCode = 'GLOBAL_DATA_BLOCKED'` 并仍尝试创建窗口（main.ts:288-299）。

相关顶层模块：`application-menu.ts`（应用菜单，仅非 dev）、`global-dispatcher.ts`（全局 HTTP dispatcher 替换）、`i18n.ts`（主进程文案/语言，读全局配置）、`network-proxy.ts`（保存的代理配置与本地直连规则）、`security/`（文件安全能力）。

## 2. 进程边界（preload / 渲染调用 / IPC 机制）

### 2.1 preload.ts
- 通过 `contextBridge.exposeInMainWorld('aiNovelAPI', ...)` 暴露（preload.ts:6-50）：
  - `invoke(channel, ...args)` -> `ipcRenderer.invoke`；黑名单 `skills:inspect-dropped-path` 禁止渲染直接调用；
  - `on(channel, cb)` -> 返回取消订阅函数；`once(channel, cb)`；
  - `send(channel, ...args)` -> `ipcRenderer.send`；
  - `setZoomLevel / setZoomFactor / getZoomLevel` -> `webFrame`；
  - `inspectDroppedWritingSkill(file)` -> `webUtils.getPathForFile(file)` 取本地路径后调用内部通道 `skills:inspect-dropped-path`。
- 类型契约在 `src/shared/desktop-api.ts`（`AiNovelAPI`）。

### 2.2 渲染进程调用（src/services/ipc-client.ts）
- 统一封装 `ipc.invoke(channel, ...args)`、`invokeWithProjectSession`、`on/once/send`、缩放 API、`inspectDroppedWritingSkill` 等；`isElectron` 判断 `window.aiNovelAPI` 是否存在。
- 强类型通道来自 `src/shared/ipc-channels.ts`（1608 行，声明 Invoke/Event 通道与参数/返回类型）。
- **项目会话注入**：以 `PROJECT_SCOPED_PREFIXES`（`generation:`、`character-proposal:`、`db:`、`kb:`、`chapter:`、`fs:` 等）及精确通道名单判断项目作用域，调用时自动把 `getActiveProjectSessionContext()`（`{ projectId, projectPath, leaseId }`）作为最后一个参数追加；例外前缀 `fs:grant-`、`dialog:select-`、`prompt:`、`skills:` 不追加（ipc-client.ts:31-98）。
- 返回值经 `receivedIpcResult` 解包/校验统一失败结构。
- 调用面：`src/` 中 115 个文件引用该 ipc-client；测试外几乎不直接访问 `window.aiNovelAPI`。

### 2.3 IPC 注册机制（electron/ipc/handle.ts）
- `handle(channel, handler)` 是唯一允许的注册入口：包一层 `sanitized`，捕获异常并转为白名单错误（`publicIpcError`），返回值经 `publicIpcResult` 清洗失败字段，防止把内部错误/堆栈透给渲染层（handle.ts:37-60）。
- `guardIpcRegistration(ipc, onUnlisted)` 重写 `ipcMain.handle/handleOnce`：只有经 `handle()` 内部注册才放行，绕过者进入 `onUnlisted`（handle.ts:64-75）。
- `rejectUnlistedIpc(packaged)`：未打包直接抛错；打包版记录错误并仍以 `sanitized` 注册（handle.ts:77-84）。
- 控制器注册入口 `electron/ipc-handlers.ts`：`assertGlobalDataReady()` 后按顺序注册 26 个控制器（含依赖注入：cloudProjectBindings、character-avatar service 解析、book-cover 的模型/预览根目录、llm 的 in-flight 检查），最后返回 `cancelAllAutoProbes`（ipc-handlers.ts:34-97）。
- MCP 通道在 `registerMCPHandlers()` 单独注册 9 个（mcp:load-config/connect/disconnect/disconnect-all/list-tools/list-resources/call-tool/get-servers-status/get-config-path，mcp-ipc-bridge.ts）。

## 3. 控制器清单（electron/controllers，26 个 + 3 个辅助文件）

| 控制器文件 | 职责（一句话） | 注册通道前缀 | 通道数 |
| --- | --- | --- | ---: |
| `app-data-controller.ts` | 全局提示词读取/保存/删除与写作 Skill 的安装、检查、卸载 | `prompt:`、`skills:` | 13 |
| `book-cover-controller.ts` | 项目封面读取、选图、保存、重置、AI 生成与预览 | `book-cover:` | 6 |
| `chapter-lifecycle-controller.ts` | 定稿章节删除/回收站/恢复/重开/改标题、替换内容清理与影响预览；另注册 `db:blueprint-set-title` | `chapter:`、`db:blueprint-set-title` | 13 |
| `character-avatar-controller.ts` | 角色头像选择、提交裁剪结果、批量读取、删除 | `character-avatar:` | 4 |
| `cloud-backup-controller.ts` | WebDAV 云备份连接、凭据、项目绑定、备份、列表、恢复、取消 | `cloud-backup:` | 8 |
| `config-controller.ts` | 读取/局部更新全局配置 | `config:` | 2 |
| `db-controller.ts` | 绝大多数项目数据库读写通道（草稿、蓝图、角色、连续性、导入运行、定稿、审阅、伏笔等），统一做项目会话校验与写失败包装 | `db:` | 115 |
| `external-file-grant-controller.ts` | 导出目录选择并签发临时文件授权；基于 grant 的读写/建目录 | `dialog:select-export-directory`、`fs:grant-*` | 4 |
| `finalization-controller.ts` | 定稿提交与失败重试 | `finalization:` | 2 |
| `fs-controller.ts` | 项目内文件读/写/列目录/建目录/存在性/JSON 读写与旧提示词下线 | `fs:` | 8 |
| `generation-controller.ts` | 生成运行编排：正文、图谱、定稿、角色提案、导入生成、审阅修订、编辑器行内生成、旧角色表迁移、事件推送 | `generation:`、`character-proposal:`、`character-identity:`、`finalized-character:`、`finalization-generation:`、`graph-generation:`、`legacy-roster:`、`review-revision:`、`import-generation:`、`editor-inline:` | 74 |
| `import-controller.ts` | 选择小说/样式样本文件，解析 DOCX/EPUB/TXT 并生成导入材料 | `dialog:select-novel-files`、`dialog:select-style-sample-file` | 2 |
| `kb-controller.ts` | 知识库导入、检索、文档副本、向量回填/重建/整理、统计与清理；知识文件选择 | `kb:`、`dialog:select-knowledge-files` | 23 |
| `llm-controller.ts` | 模型配置 CRUD、阶段/默认模型、连接测试、推理探测、取消探测、模型发现 | `llm:` | 17 |
| `model-provider-resource-controller.ts` | 打开模型提供商资源/帮助页面 | `model-provider-resource:` | 1 |
| `official-homepage-controller.ts` | 打开官方主页（含冒烟测试注册） | `official-homepage:` | 1 |
| `project-archive-controller.ts` | 项目归档导出/恢复的目录/文件选择与执行 | `dialog:select-project-archive*`、`project:archive-*` | 5 |
| `project-controller.ts` | 项目创建/打开/保存/删除/更新配置、最近项目、快照概览、旧项目复制导入、文件夹选择 | `project:`、`dialog:select-*` | 14 |
| `stage-notification-controller.ts` | 向渲染层转发阶段通知 | `window:notify-stage` | 1 |
| `startup-controller.ts` | 启动状态（阻塞码/迁移提示）、外观 ack、文件助手引导（由 main.ts 单独注册） | `startup:` | 3 |
| `unsaved-edits-controller.ts` | 未保存编辑草稿的读写、暂存、释放 | `unsaved-edits:` | 4 |
| `update-controller.ts` | 更新状态、检查、下载、打开发布页、延后提醒、退出安装（由 update runtime 注册） | `update:` | 6 |
| `usage-stats-controller.ts` | 使用统计开关、状态读取、打点（含未启用降级分支） | `usage-stats:` | 3 |
| `user-survey-controller.ts` | 打开用户问卷外链 | `user-survey:` | 1 |
| `window-controller.ts` | 最小化/最大化/关闭、关闭前会话保持与未保存确认、关闭守卫安装 | `window:` | 5 |
| `writing-stats-controller.ts` | 读取写作统计并监听写入变化 | `writing-stats:` | 1 |
| **合计** | 26 个控制器 | — | **336** |

- 另有 3 个非控制器辅助模块：`external-file-read-failure.ts`、`import-run-failure.ts`、`project-path.ts`。
- 外加 MCP 9 个通道，主进程通过 `handle()` 共注册 **345** 个 invoke 通道。
- 事件推送（`webContents.send`）包括 `update:state`（main.ts）、`generation:*` 流式事件、`window:close-requested` 等，不在上述 invoke 计数内。

## 4. 服务层清单（electron/services，112 个文件）

图例：`fs`=node:fs 同步/异步文件读写，`path`=node:path，`crypto`=node:crypto，`sqlite`=better-sqlite3，`lancedb`=@lancedb/lancedb，`electron`=Electron 原生 API，`worker`=worker_threads，`cp`=child_process，`net`=node:http/net，`std`=其他 Node 标准库（stream/zlib/module/os/timers/async_hooks 等）。

| 文件 | 职责 | Node/桌面专属依赖 |
| --- | --- | --- |
| `agent-generation-context.ts` | 校验 Agent 生成输入并构造上下文 | — |
| `agent-generation.ts` | Agent 生成流程封装（上下文、落库与状态） | sqlite、std |
| `app-data-locator.ts` | 全局数据根路径解析、激活与就绪断言 | path |
| `avatar-image.ts` | 用 nativeImage 解码/压缩头像 JPEG | electron |
| `book-cover-service.ts` | 封面配置与图片读写、压缩、AI 生成 | fs、path、crypto、electron |
| `chapter-deletion-service.ts` | 定稿章节删除、回收与清理流程 | crypto |
| `chapter-reopen-service.ts` | 重开已定稿章节 | — |
| `chapter-retitle-service.ts` | 修改章节标题 | — |
| `character-asset-service.ts` | 角色头像资产落盘（`avatars/`）与元数据登记 | fs、path、crypto、sqlite |
| `character-proposal-service.ts` | 角色提案暂存、读取、审批与取消 | sqlite、std |
| `character-roster-author.ts` | 作者修改后的角色表校验与提交 | sqlite、crypto、std |
| `cloud-credential-store.ts` | WebDAV 云备份凭据加密存储 | fs、path、crypto |
| `cloud-project-binding-store.ts` | 项目与云备份账号绑定关系存储 | path（JSON 文件） |
| `current-character-projection.ts` | 从数据库投影当前角色状态 | sqlite |
| `docx-extraction-service.ts` | 用 yauzl 解析 DOCX 文本并限制解压规模 | std（stream） |
| `draft-outline-stream.ts` | 提纲流式输出的可见长度限制辅助 | — |
| `draft-unit-migration.ts` | 草稿单元计数历史数据迁移 | sqlite |
| `editor-inline-generation.ts` | 编辑器行内生成的输入校验与上下文读取 | std |
| `electron-updater-adapter.ts` | 懒加载 electron-updater 并适配更新后端接口 | electron（node:module 加载） |
| `embedding-response-error.ts` | 嵌入请求/响应校验错误类型 | — |
| `epub-extraction-service.ts` | 解析 EPUB 章节/元数据并限制解压规模 | path、std（stream） |
| `error-stack-frames.ts` | 从错误栈提取帧信息 | — |
| `external-file-grant-service.ts` | 为对话框选中路径签发短期、按 WebContents 绑定的读写授权 | fs、path、crypto |
| `finalization-generation-source.ts` | 捕获定稿生成上下文与基线 | sqlite、std |
| `finalization-generation.ts` | 定稿生成（模型调用、契约校验、提交） | sqlite、std |
| `finalization-service.ts` | 定稿业务服务封装 | crypto |
| `finalized-character-generation-proof.ts` | 校验定稿角色生成证据 | sqlite、std |
| `finalized-character-generation.ts` | 定稿角色状态生成流程 | sqlite、crypto、std |
| `finalized-character-proposal-groups.ts` | 定稿角色提案字段清洗与分组 | sqlite、std |
| `generation-character-proposal-proof.ts` | 证明角色提案与生成批次一致 | sqlite、std |
| `generation-draft-effects.ts` | 生成结果对草稿/蓝图的副作用与意图校验 | sqlite、std |
| `generation-knowledge-capture.ts` | 生成时捕获知识片段入口 | — |
| `generation-knowledge-source.ts` | 生成前知识召回、冻结与来源校验（读 LanceDB/vectors.json） | lancedb、fs、path、crypto、std |
| `generation-run-service.ts` | 生成运行服务创建、用量结算与事件类型 | std |
| `generation-source-binding.ts` | 生成源绑定：项目核心、提示词、skill、模型回执的哈希冻结与校验 | sqlite、fs、path、crypto、std |
| `github-release-update-backend.ts` | GitHub Release 更新检查后端（HTTP 获取发布信息） | 全局 fetch |
| `global-data-migration.ts` | 旧 `~/.vela` 到规范全局目录的迁移/校验/回执与日志 | fs、path、crypto、std |
| `graph-generation-source.ts` | 图谱生成上下文捕获与校验 | sqlite、std |
| `graph-generation.ts` | 图谱生成结果派生与事件读取 | sqlite、std |
| `import-generation-source.ts` | 导入生成槽位上下文与校验 | sqlite |
| `import-generation.ts` | 导入章节生成流程与槽位 nonce | sqlite、std |
| `import-inspection-store.ts` | 导入检查结果的临时存储与 TTL | crypto |
| `import-source-identity-secret.ts` | 在 userData 下生成/读取导入来源标识密钥文件（0600） | electron、fs、path、crypto |
| `ipc-slow-call-log.ts` | 包装 ipcMain 记录慢调用与事件循环延迟 | electron |
| `knowledge-base-failure.ts` | 知识库错误码映射 | — |
| `knowledge-base-loader.ts` | 懒加载知识库原生模块，失败降级为不可用结果 | — |
| `knowledge-base-migration-error.ts` | 旧向量迁移阻塞错误 | — |
| `knowledge-fill.ts` | 串行执行知识库补全任务 | — |
| `knowledge-rebuild.ts` | 向量重建任务、进度与停止 | std（timers） |
| `knowledge-source-gate.ts` | 用 AsyncLocalStorage 控制知识库写入/来源冻结的互斥门 | std（async_hooks） |
| `knowledge-tidy.ts` | 整理 LanceDB 表、排队与停止 | lancedb、path |
| `knowledge-word-search.ts` | 基于 LanceDB 的词项检索 | lancedb |
| `legacy-project-copy-import.ts` | 旧版项目文件夹复制导入并升级到规范结构 | sqlite、fs、path、crypto、std |
| `legacy-roster-generation-context.ts` | 旧角色表生成上下文 | sqlite、std |
| `legacy-roster-generation-proof.ts` | 旧角色表生成证据读取 | sqlite |
| `legacy-roster-generation.ts` | 旧角色表生成流程 | sqlite、std |
| `legacy-roster-source.ts` | 旧角色表来源读取与采用 | sqlite、std |
| `main-generation-owner.ts` | 主生成核心所有者：运行生命周期、模型调用、流式事件与回执（2196 行） | sqlite、crypto、std |
| `main-generation-plan.ts` | 主生成策略、范围规划与预算 | std |
| `manuscript-publisher.ts` | 将定稿章节发布为项目根目录下的 TXT 手稿（含 Windows 文件名/重试处理） | fs、path、crypto |
| `manuscript-sections.ts` | 手稿分节与合并 | crypto |
| `model-discovery-service.ts` | 模型列表发现与校验 | 全局 fetch |
| `model-execution-lease.ts` | 模型执行租约与回执 | crypto |
| `official-homepage-navigation.ts` | 官方主页 URL 白名单与窗口打开/导航拦截 | — |
| `physical-path.ts` | realpath 物理路径解析（防符号链接） | fs、path |
| `portable-current-authority.ts` | 便携归档当前权威状态读取 | sqlite、fs、path |
| `portable-export-host.ts` | 用 worker 线程执行便携项目导出并管理停止 | electron、worker、fs、path、std |
| `portable-export-job.ts` | 导出任务声明/停止/错误序列化 | sqlite、worker、path、std |
| `portable-export-worker.ts` | 导出 worker 入口（转发 job） | worker |
| `portable-project-archive.ts` | 便携项目归档 ZIP 写入与解压（含安全限制） | fs、path、crypto、std |
| `portable-project-assets.ts` | 便携归档中的 assets/skills/cover 收集与校验 | fs、path、crypto |
| `portable-project-format.ts` | 便携项目格式版本、字段策略与脱敏规则 | sqlite |
| `portable-runtime-freeze.ts` | 便携导出时的运行时数据冻结快照 | fs、path |
| `portable-transfer-authority.ts` | 便携导入/导出传输授权凭据 | sqlite、crypto |
| `project-access.ts` | 项目清单/根目录校验、会话租约与当前项目上下文 | fs、path、crypto、os |
| `project-archive-service.ts` | 项目归档导出/恢复、数据库脱敏与恢复流程（1489 行） | sqlite、fs、path、crypto |
| `project-data-locator.ts` | 规范项目数据根解析与校验（`.ai-novel`、manifest 哈希） | fs、path、crypto |
| `project-format-migration.ts` | 旧项目格式（`.vela`/旧 DB/assets）迁移到规范格式 | fs、path、crypto、std |
| `project-peek.ts` | 用临时 SQLite 副本/worker 生成最近项目概览快照 | sqlite、fs、path、crypto、os |
| `project-restore-service.ts` | 便携项目恢复到目标目录的校验与落盘 | sqlite、fs、path、crypto |
| `project-sqlite-host.ts` | 启动 worker 线程执行 SQLite 打开/peek 作业 | electron、worker、path、std |
| `project-sqlite-worker.ts` | SQLite worker 线程入口（打开、校验、peek） | sqlite、worker、std |
| `project-storage-preflight.ts` | 项目路径长度/可存储性预检（Windows 路径上限、Lance/头像路径） | path |
| `prompt-file-normalization.ts` | 全局/项目旧提示词备份与规范化 | fs、path |
| `release-official-homepage-smoke.ts` | 打包版官方主页冒烟流程与一次性 token 校验 | — |
| `release-vector-smoke.ts` | 打包版向量库冒烟测试（启动内置项目、导入、检索） | fs、path、crypto、os |
| `replaced-final-cleanup.ts` | 删除被替换的旧知识/手稿文件 | fs、path、crypto |
| `review-proof-tidy.ts` | 审阅证据封存与整理 | sqlite、crypto、std |
| `review-revision-context.ts` | 审阅修订上下文捕获与操作定义 | sqlite、std |
| `review-revision-generation.ts` | 审阅修订生成流程 | sqlite、crypto、std |
| `revision-skipped-notes.ts` | 读取修订跳过说明 | sqlite、crypto |
| `safe-zip-reader.ts` | 安全的 ZIP 中央目录/条目读取与解压上限 | std（zlib） |
| `session-end-hold.ts` | Linux 下用 `gnome-session-inhibit` 子进程阻止会话结束 | cp |
| `single-instance-runtime.ts` | 单实例锁与二次启动窗口聚焦抽象 | — |
| `sqlite-project-migration.ts` | SQLite 项目探测、备份、快照与内容身份 | sqlite、fs、path、crypto、os、std |
| `transferred-character-continuity.ts` | 导入转移角色连续性采用 | sqlite |
| `unsaved-edits-store.ts` | 全局 data 下未保存编辑的声明/释放（JSON） | electron、fs、path、crypto |
| `update-preferences-store.ts` | 更新偏好读写（存全局 config.json） | — |
| `update-runtime.ts` | 判断各平台是否启用更新运行时（含 Windows 配置检测） | fs、path |
| `update-service.ts` | 更新状态机、检查/下载/安装/提醒偏好（572 行） | — |
| `update-startup.ts` | 启动时装配更新后端/服务/控制器并触发自动检查 | — |
| `vector-migration-snapshot.ts` | 向量库导入导出迁移与校验快照 | fs、path、crypto、std |
| `webdav-backup-service.ts` | WebDAV 备份/恢复、加密上传下载（693 行） | fs、path、crypto |
| `worker-electron-stub.ts` | 为 worker 生成 electron 空实现模块，避免 worker 加载原生 electron | std（node:module） |
| `writing-skill-package.ts` | 写作 Skill 包解析、哈希、目录复制/重命名/删除 | fs、path、crypto |
| `writing-skill-store-service.ts` | 全局/项目 Skill 目录管理、本地/GitHub Skill 安装与校验 | electron、fs、path、crypto |
| `writing-stats-ledger.ts` | 写作字数账本读写（全局 writing-stats.json） | fs |
| `usage-stats/events.ts` | 使用统计事件观察与失败分类 | electron |
| `usage-stats/samples.ts` | 统计样本：选择状态、设置、作品/角色表样本（SQLite 读取） | sqlite、fs、path |
| `usage-stats/service.ts` | 统计队列、状态文件与 HTTP 上报（setTimeout + fetch + AbortController） | fs、path、crypto |
| `usage-stats/setup.ts` | 统计上报 endpoint 与环境开关 | — |
| `usage-stats/state.ts` | 统计状态机、周报与聚合状态迁移 | — |

**说明**：`usage-stats` 没有独立 worker；它在主进程内用定时器 + `fetch` 上报并写 `usage-stats.json`。真正使用 `worker_threads` 的只有 `portable-export-host/worker`、`project-sqlite-host/worker` 及其 job/peek 调用方。

## 5. 数据层（database.ts 与 repositories）

### 5.1 `electron/database.ts`
- 用 `createRequire` 加载 **better-sqlite3**（原生同步 SQLite 绑定），全进程只维护一个当前项目库：`projectDb` + `currentProjectPath`（database.ts:10-16）。
- `createProjectDatabase(projectPath, importSourceSecret?)`：创建 `.ai-novel/project.db`（`wx`、0600），开启外键，执行 legacy baseline 初始化并运行桌面迁移链（database.ts:19-30）。
- `initProjectDatabase(projectPath, upgraded?)`：先验证规范数据（manifest/哈希/SQLite 内容身份），以 `fileMustExist` 打开，设置 `journal_mode=WAL`、`foreign_keys=ON`，`fenceProjectSession` 中断上次运行中的导入/后处理，`admitGenerationLedger` 校验生成账本（database.ts:32-58）。
- 提供 `getProjectDb()`、`getCurrentProjectPath()`、`closeProjectDatabase()`（同步 before-close 监听，拒绝异步监听）、`onProjectDatabaseBeforeClose`、`fenceProjectSession`、`admitWholeLedgerOfOpenProject`。
- **全局库不是 SQLite**：全局配置/模型/最近项目/提示词/skills/MCP 配置等均为全局目录下的 JSON 与文件夹（见 `app-data-locator.ts`、`global-data-migration.ts`）。

### 5.2 `electron/repositories`（42 个文件）
- 作用：封装项目 SQLite 的全部表读写与事务，不负责打开连接；被 controller 经 service 调用，内部依赖 `better-sqlite3` 语句与 `node:crypto` 哈希/ID 生成。
- 结构分组（按文件职责）：
  - 项目核心与清理：`project-core-repository`、`project-clear-repository`、`import-global-facts-repository`。
  - 蓝图与情节：`blueprint-repository`、`blueprint-suggestion-repository`、`plot-tree-repository`、`narrative-thread-repository`。
  - 草稿/定稿/版本：`draft-repository`、`draft-source-guard`、`draft-version`、`finalization-repository`、`finalized-draft-import-repository`。
  - 角色与连续性：`character-repository`、`character-roster-repository`、`character-roster-schema`、`character-continuity-repository`、`character-proposal-state-repository`、`character-asset-repository`、`character-key-items-replay`、`finalized-character-state-helpers`、`finalized-character-state-refresh`、`finalized-relation-candidates`、`derived-continuity-trust`。
  - 生成与导入账本：`generation-run-repository`、`generation-run-index`、`generation-ledger-admission`、`import-run-repository`（3118 行）、`import-run-module-options`、`import-run-reference-archives`、`import-run-restart`、`import-source-identity-repository`、`llm-repository`。
  - 审阅/修订/摘要/恢复：`review-repository`、`review-cycle-repository`、`revision-repository`、`summary-repository`、`recovery-candidate-repository`、`replacement-impact-repository`、`post-process-repository`、`consistency-exemption-repository`、`content-repository`、`chapter-deletion-repository`。
- 其中 26 个 repository 文件直接引用 better-sqlite3；`character-roster-schema.ts`、`draft-version.ts` 等为小工具/结构定义。

### 5.3 目录位置规则
- **全局数据根**：`resolveDefaultUserData` = `appData/ai-novel-writer`；可用 `--user-data-dir` 覆盖；默认 `appData/ai-novel-writer` 与目标冲突时改 `ai-novel-writer-data`（app-data-locator.ts:10-26）。激活后 `VELA_HOME` 指向该根：
  - `config.json`、`models.json`、`recent-projects.json`、`mcp_config.json`；
  - `prompts/`、`skills/`、`skins/`；
  - 保留对象 `logs/`、`metadata/`、`update/`；
  - 运行时另有 `usage-stats.json`、`writing-stats.json`、`unsaved-edits/<projectId>.json`、`cloud-backup-credentials.json`、`cloud-backup-bindings.json`；
  - userData 下另有 `import-source-identity.secret`（32 字节）。
  - 旧全局根 `~/.vela` 仅作为迁移来源读取，写访问被拒绝（`assertGlobalPathAccess`）。
- **项目（作品）根目录**：用户选择的文件夹，包含规范目录 `.ai-novel/`：
  - `.ai-novel/project.json`：`{ schemaVersion:1, kind:'ai-novel-project', projectId, createdAt, storageFormat:'ai-novel', storageVersion:1 }`；
  - `.ai-novel/project.db`（+ WAL/SHM）：项目 SQLite；
  - `.ai-novel/lancedb/` 与 `embedding-spaces.json`：向量知识库及嵌入空间注册表；旧版可存在 `vectors.json*`；
  - `.ai-novel/knowledge-copies/`：知识文档副本；
  - `.ai-novel/avatars/`、`.ai-novel/cover/`、`.ai-novel/prompts/`、`.ai-novel/skills/`、`.ai-novel/writing-skills.json`、`.ai-novel/temp/`（以及迁移遗留的 `partial_arch` 等）；
  - 项目迁移过程中临时存在 `.ai-novel-migration/journal.json`，旧格式根为 `.vela/`；
  - 手稿导出由 `manuscript-publisher.ts` 写到项目根目录下的 `第N章 标题.txt`（或导出时指定目标目录）。

## 6. 迁移机制（electron/migrations）

- **项目库 Schema 迁移链**（`migrations/registry.ts`、`runner.ts`、`desktop-registry.ts`）：
  - 固定迁移泳道 `MIGRATION_LANE`：M00→M01→...→M14 共 **15 步**，`LATEST_SCHEMA_VERSION = 15`、`CURRENT_DESKTOP_SCHEMA_VERSION = 15`。
  - 对应实现文件 14 个（`m00-baseline`、`m01-generation-runs`、`m02-character-identity`、`m03-review-cycle` 含 M03/M06、`m04-import-effect-ledger`、`m05-character-assets`、`m07-chapter-recycle`、`m08-continuity-foundation`、`m09-annotation-history`、`m10-ai-sources`、`m11-review-proof-v2`、`m12-blueprint-bridge`、`m13-character-context-inclusion`、`m14-story-secrets`）；M06 未单独建文件。
  - 机制：`migrateSchema` 先 `probeSchema`（版本、integrity/FK、schema 指纹、已识别 schema 白名单），逐级在事务中执行 `migrate` + `verify`，校验指纹/版本后写 `user_version`；任何不识别或损坏抛 `SchemaMigrationError`。
  - `getDesktopMigrationRegistry()` 用两个内存 better-sqlite3 库重放基线与每一步迁移，计算每级 schema 指纹作为 `recognizedSchemas`；依赖 better-sqlite3 原生绑定。
  - 基线：`baseline-schema.ts`（旧基线表）与 `baseline-blueprint-schema.ts`（蓝图补充表）在建库/迁移 M00 前初始化。
- **旧项目格式迁移**（不属于 schema 版本链）：`migrations` 之外由 `services/project-format-migration.ts` 将 `.vela`/`vela.db`/旧 assets 转为 `.ai-novel` 规范格式，`project-data-locator.ts` 拒绝未迁移项目。
- **全局数据迁移**：`services/global-data-migration.ts` 在启动时把旧全局数据复制到规范根，带 journal/receipt/generation 校验与回滚保护。
- **便携项目格式**：`portable-project-format.ts` 定义格式版本与可读源 schema 版本（SQLite 读写），用于归档导出/恢复兼容。

## 7. 原生/桌面专属能力清单

| 能力 | 代码位置 | 事实说明 |
| --- | --- | --- |
| 窗口控制 | `controllers/window-controller.ts`、`main.ts` | BrowserWindow 最小化/最大化/关闭、关闭守卫（未保存确认）、渲染诊断日志 `logs/renderer-diagnostics.jsonl` |
| 应用菜单/快捷键入口 | `application-menu.ts` | Electron `Menu`，仅非 dev 安装 |
| 单实例 | `services/single-instance-runtime.ts`、`main.ts` | `requestSingleInstanceLock` + `second-instance` 聚焦 |
| 自动更新 | `main.ts`、`services/electron-updater-adapter.ts`、`github-release-update-backend.ts`、`update-*.ts`、`controllers/update-controller.ts` | Windows 用 `electron-updater` 下载安装；macOS 仅提醒；Linux 打开发布页；启动时自动检查，`update:state` 广播 |
| 系统托盘 | 无 | 全仓无 Tray 相关实现 |
| 对话框 | `utils/remembered-dialog.ts` 及各 controller | Electron `dialog.showOpenDialog/showSaveDialog`，记住上次目录（存全局 config）；用于项目/导入/导出/技能/封面/头像/知识库 |
| 原生图像处理 | `services/avatar-image.ts`、`book-cover-service.ts` | Electron `nativeImage` 解码/压缩头像与封面 |
| 外部文件授权 | `controllers/external-file-grant-controller.ts`、`services/external-file-grant-service.ts` | 对话框选路径后签发短期 grant（绑定 webContents、操作集合、TTL/次数），再经受限文件系统读写 |
| 安全文件系统 | `security/windows-safe-file-system.ts`（+ `.cs` Windows helper、`darwin-safe-file-system.m` macOS helper）、`security/file-capability.ts` | 用 native helper 校验根目录身份（volume serial/file index）、禁止符号链接/硬链接、原子写；非原生路径也走 Node fs |
| 自研文件系统预检 | `services/physical-path.ts`、`project-storage-preflight.ts` | realpath、Windows 260 字符路径上限、Lance/头像长路径检查 |
| MCP | `mcp/mcp-manager.ts`、`mcp/mcp-ipc-bridge.ts` | `child_process.spawn` 启动 stdio MCP 服务或连接 SSE，配置文件 `mcp_config.json`，9 个 IPC 通道 |
| Skills 本地目录 | `services/writing-skill-store-service.ts`、`writing-skill-package.ts`、`controllers/app-data-controller.ts` | 全局 `skills/`、项目 `.ai-novel/skills/`、`prompts/` 目录；拖入文件经 `webUtils.getPathForFile` 取本地路径；从 GitHub/本地安装、校验哈希、目录原子替换 |
| 项目便携归档/导入 | `portable-project-archive.ts`、`project-archive-service.ts`、`project-restore-service.ts`、便携 worker 三件套 | ZIP 读写（zlib/yauzl）、临时文件、worker 线程导出、SQLite 副本脱敏 |
| 片段/整本导入解析 | `docx-extraction-service.ts`、`epub-extraction-service.ts`、`safe-zip-reader.ts`、`controllers/import-controller.ts` | 本地文件解析 DOCX/EPUB/TXT，文件选择走 dialog |
| 会话保持 | `services/session-end-hold.ts` | Linux 启动 `gnome-session-inhibit` 子进程阻止注销 |
| 系统代理 | `network-proxy.ts`、`global-dispatcher.ts` | 读全局配置，用 node:http/net 检测本地主机并替换全局 HTTP dispatcher |
| 知识库原生栈 | `lance-database.ts`、`vector-store.ts`、`knowledge-base.ts`、`knowledge-tidy/word-search.ts`、`embedding.ts`、`rerank.ts` | `@lancedb/lancedb` + `apache-arrow` 原生/重量依赖；嵌入/重排/模型请求走全局 fetch（含 SSE 流解析） |
| 使用统计 | `controllers/usage-stats-controller.ts`、`services/usage-stats/*` | 本地 JSON 状态 + 定时 `fetch` 上报，无 worker |
| 写作统计 | `services/writing-stats-ledger.ts`、`controllers/writing-stats-controller.ts` | 主进程同步写 `writing-stats.json`，变化时 `webContents.send` |
| 外链与导航 | `main.ts`、`official-homepage-navigation.ts`、`controllers/official-homepage-controller.ts` | `shell.openExternal` 打开官方主页/发布页；窗口打开与导航白名单 |
| 发布冒烟 | `services/release-vector-smoke.ts`、`release-official-homepage-smoke.ts` | 仅打包版运行，构造内置项目、跑向量/主页检查，写 stdout 证据 |

## 8. Node API 依赖统计与 Android WebView 移植难度

### 8.1 统计（非测试代码）
- 文件/导入计数：`node:fs` 50 个文件（含 `fs/promises`）、`node:path` 62 个、`node:crypto` 74 个、`better-sqlite3` 84 个文件/93 处引入、`@lancedb/lancedb` 5 个文件、`electron` 36 个文件、`node:worker_threads` 5 个文件、`child_process` 3 个文件（含 MCP 非前缀导入）、`node:http/net` 仅 `network-proxy.ts`。
- 目录分布：fs 依赖集中在 services（33 个文件，约 2.06 万行）、controllers（6）、utils（4）、database/vector-store/knowledge-base/security/migrations。
- SQLite 依赖面：database.ts 1、migrations 15、repositories 26、services 39、controllers 3（直接引用），另有大量 service 通过 repository 间接依赖。
- 网络：除 `network-proxy.ts` 的 http/net 外，LLM/嵌入/重排/更新/统计/Skill 安装均用全局 `fetch`（Node 22 内置），SSE 流解析在主进程 `llm/*`（19 文件）。

### 8.2 搬到 Android WebView 的难度评估
1. **整体判断：难度高，不能把主进程代码原样搬进 WebView**。当前代码是“主进程持有全部业务与可信 I/O、渲染进程只做展示与表单”的架构；Android WebView 没有 Node 运行时，也没有 Electron 的 `ipcMain/contextBridge`，约 6.9 万行主进程代码中：数据库/文件/向量三块几乎全部需要重写或换运行时。
2. **SQLite（最高）**：better-sqlite3 是同步原生 C++ 绑定，Android 无法直接加载；84 个文件、26 个 repository、15 步迁移链、事务/保存点/fence/指纹校验深度依赖同步 API。可选路径：(a) 换 Android 原生 SQLite（Room/SQLDelight）并重写整个 repository 与迁移执行器；(b) 用 WASM SQLite（sql.js/wa-sqlite）在 WebView/Worker 中运行，需补持久化、性能与多线程；(c) 引入 nodejs-mobile 之类 Node 运行时复用 TS 代码。该项单独就是最大工作量与风险源。
3. **文件系统与安全模型（最高）**：50 个文件直接 `node:fs`，包含大量同步读写、`lstat`/符号链接/硬链接/`nlink` 校验、`realpath`、原子写、权限 0600、目录 fsync、Windows 260 字符限制、native helper（C#/Objective-C）与 `.ai-novel` 固定目录布局。Android 是分区存储 + SAF/URI 模型，不能任意按绝对路径访问；external-file-grant 的授权语义需改为 SAF persistable URI，项目目录与全局目录的边界也需重新设计。这不是 API 替换而是安全模型重做。
4. **LanceDB / 向量与全文检索（高）**：`@lancedb/lancedb` + `apache-arrow` 是原生/重型依赖，仓库仅 5 个文件但覆盖知识库核心（索引、FTS、向量空间、重建/整理、生成前召回与冻结校验）。Android 上缺少现成同构方案，需要替换为 SQLite FTS5 + 向量扩展/本地向量库，或在服务端做检索；涉及 embedding 空间身份与哈希校验逻辑，重写后需数据兼容迁移。
5. **Worker/子进程（高）**：`worker_threads` 用于 SQLite 打开/peek 与便携导出隔离；Android WebView 无 Node worker，只能改用 Web Worker（且无法直接跑 SQLite/fs）或原生线程。MCP 受 `spawn` 限制，Android 上基本无法按原样支持 stdio 子进程，只能改远程 SSE/HTTP 或放弃。`session-end-hold` 的 Linux 子进程在 Android 无意义。
6. **Electron 原生 API（中高）**：36 个文件依赖窗口/菜单/对话框/`shell.openExternal`/`nativeImage`/`webFrame`/`webUtils`/`ipcMain`/`app.getPath`。Android 需要用原生壳（Capacitor/自定义 WebView + JS Bridge）替换：窗口/后退键、文件选择器（SAF）、分享/外链 Intent、图片压缩、路径管理。`preload` 的 `contextBridge` 可对应为注入 JS 接口，但 `invoke/on` 需桥接为 Promise 回调。
7. **crypto（中）**：74 个文件用 `node:crypto`，多数是 SHA-256/随机 ID 做内容指纹、完整性校验与密钥文件。WebCrypto 的 SHA-256 是异步的，而现有代码大量同步调用；可引入纯 JS 同步 SHA-256（体积/性能可接受）或改造调用链，工作量中等但面广。
8. **HTTP/SSE 与代理（中高）**：LLM/嵌入/重排直连任意用户配置的 provider，依赖主进程 fetch 绕过 CORS，并支持 SSE 流与系统代理/本地直连规则。WebView 内 `fetch` 受 CORS 与混合内容限制，需要原生网络桥（OkHttp/原生 SSE）替代；`network-proxy` 的 Node http/net 检测与 dispatcher 无法直接移植。
9. **可保留部分**：纯 TS 的领域逻辑/校验/错误码/i18n/状态机（如 `src/shared/*`、多数 `llm/*` 的协议构造与解析、`services/*-source` 中不触 I/O 的校验）可在 Kotlin/JS 侧复用或直接复用；但迁移前必须先把 I/O、SQLite、文件、worker、electron 依赖从这些模块中剥离。
10. **建议的迁移分层结论**：若目标是“Android WebView 壳 + 复用现有 TS”，需优先验证 Node-on-Android 运行时方案（可大幅降低 SQLite/fs/crypto/worker 重写量）与 WebView 桥接可行性；若采用原生 Kotlin 数据层 + WebView UI，则 SQLite/repository/迁移链、文件安全/SAF、向量检索、原生网络四块需按新架构重写，工作量与风险显著高于 UI 层移植。
