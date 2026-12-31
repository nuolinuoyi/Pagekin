# Pagekin Android 移植审计报告（阶段 1 交付）

- 基线：`a9519dd`（Pagekin 1.6.1），工作分支 `feature/pagekin-android`
- 方式：只读源码分析，未修改业务代码
- 原始审计（子代理产出，保留原文）：[`_raw/electron-audit.md`](_raw/electron-audit.md)、[`_raw/renderer-audit.md`](_raw/renderer-audit.md)、[`_raw/data-ai-audit.md`](_raw/data-ai-audit.md)

## 1. 范围与规模

| 部分 | 位置 | 规模 | 审计文件 |
| --- | --- | --- | --- |
| Electron 主进程 | `electron/`（不含测试） | 249 个 `.ts`，约 6.9 万行；107 services、42 repositories、29 controllers、19 llm、20 migrations | `_raw/electron-audit.md` |
| 渲染层 | `src/` | 约 1194 个文件、约 30.3 万行 | `_raw/renderer-audit.md` |
| 数据层与 AI 接入 | `electron/services`、`electron/migrations`、`electron/llm` | 见下 | `_raw/data-ai-audit.md` |

## 2. 关键事实

### 2.1 进程与接口

- 主进程入口 `electron/main.ts`：单实例锁 → 全局数据迁移与激活 → 应用网络代理 → `registerIPCHandlers()`（全部业务 Controller）→ `registerMCPHandlers()` → 创建窗口 → 启动更新运行时。
- 渲染层只通过 preload 暴露的 `window.aiNovelAPI` 与主进程通信：`invoke(channel, ...args)` / `on` / `send`，通道名集中在 `src/shared/ipc-channels.ts`。Android 端实测注册 **348** 个通道（`window.__pagekinDebug.channels().length`）。
- 主进程代码只依赖 `electron` 的十个模块（`app/ipcMain/BrowserWindow/dialog/shell/safeStorage/nativeImage/Notification/Menu/webContents`）与 Node 的 `fs/path/crypto/os/util/module/url/events/zlib/stream/worker_threads/child_process/net/http/timers`。

### 2.2 数据层

- 每个作品目录 `<projectRoot>/.ai-novel/`：`project.json`（manifest）、`project.db`（SQLite，`user_version = 15`，迁移 M00–M14）、`lancedb/`、`embedding-spaces.json`、`knowledge-copies/`、`prompts/` 等。
- 全局数据在 `userData` 的 `ai-novel-writer` / `ai-novel-writer-data` 下：`config.json`、`models.json`（**API Key 明文**）、`recent-projects.json`、`mcp_config.json` 等。
- SQLite 全部走 `better-sqlite3` 同步 API：`prepare/get/all/run/iterate/pluck/raw/safeIntegers/transaction`、`exec`、`pragma`、`function`、`backup`、`serialize`、`close`。迁移在事务里执行，M00 由 `baseline-schema.ts` 建表，`m07` 把 `drafts` 变成表 `drafts_all` + 视图 `drafts`。
- 向量检索全部走 `@lancedb/lancedb`（原生模块）+ `apache-arrow`，由 `electron/vector-store.ts` 与 `electron/lance-database.ts` 封装，包括文档表、分块表、`embedding-spaces` 注册表、重建与检索融合。

### 2.3 AI 接入

- 支持 OpenAI 兼容、OpenAI Responses、Gemini、Anthropic、Ollama（局域网/本地服务）、LM Studio、自定义 Base URL 等协议；统一走 `fetch` + `ReadableStream` 处理 SSE 流。
- 模型配置、能力探测（上下文窗口/推理/结构化输出/用量）、分工模型（`llm:stage-models` 一类）、检索（embedding）模型、重排（rerank）模型都在 `models.json` 和 `config.json` 中。
- 关键约束：默认/分工/检索/重排模型互相独立；Ollama 是 HTTP 远程服务，不是手机本地跑模型。

### 2.4 渲染层

- React 19 + Zustand 5 + Tailwind 4 + Radix UI + CodeMirror 6（`@uiw/react-codemirror` 4.25.9）。
- 主要界面：书房（`StageLibrary`）、创作流程（设定 → 架构 → 蓝图 → 正文）、作品资料（剧情与伏笔 / 知识库 / 版本历史）、设置、若干对话框（新建作品、添加模型、导入小说、备份等）。
- 桌面专属交互：`window` 控制按钮、快捷键（Ctrl+S、Ctrl+F、Ctrl+K）、hover 提示、`dialog.showOpenDialog` 原生文件选择器。

## 3. 安卓化的主要风险

| 风险 | 证据 | 影响 | 应对方向 |
| --- | --- | --- | --- |
| `better-sqlite3` 原生模块不可用于 Android WebView | `database.ts`、`sqlite-project-migration.ts` 等 | 所有作品数据读写 | 用 sql.js 模拟同步 API（保持 `.prepare().get()` 等签名） |
| `@lancedb/lancedb`、`apache-arrow` 原生/WASM 体积与平台限制 | `vector-store.ts`、`lance-database.ts` | 知识库检索、Embedding 空间 | 保留接口，后端改为纯 JS 向量存储（JSON 持久化 + 暴力检索） |
| `node:fs` 同步 API 在 WebView 不存在 | 全局 | 所有文件读写、项目定位 | 内存 VFS + IndexedDB 持久化 + 原生能力补丁 |
| `window.fetch` 在 WebView 受 CORS 限制 | 所有 LLM/embedding/rerank 请求 | AI 请求、流式 | 原生 Java HTTP 桥 + `ReadableStream` 封装，绕过 CORS 并支持 SSE |
| `worker_threads` | `project-sqlite-host.ts` 等 | 打开项目、审稿整理、快照 | 改为进程内执行（同一算法） |
| `yauzl`（zip 解包） | 导入/备份相关服务 | 导入旧项目 zip | 尚未替换（已知问题） |
| 原生文件对话框 | 新建作品选目录、导入/备份 | 目录选择 | 移动底面板代替 + 后续接 SAF |
| 桌面窗口行为（最小化/最大化/关闭/托盘/菜单/更新器） | `electron/main.ts`、`window:*` 通道 | 窗口控制、更新 | 覆盖为移动语义（空实现/忽略） |
| `safeStorage`（系统钥匙串） | `llm` 相关 | API Key 保护 | 本地密钥 + SHA-256 计数器 XOR 流（非 Keystore，需后续升级） |
| 触屏/软键盘/安全区/返回键 | `src` 全局 | 移动端可用性 | CSS 断点 + 抽屉 + 返回键回调 |

## 4. 结论

主进程约 18 万行业务逻辑集中在「同步 SQLite + 同步 fs + 全局 fetch」三件事上，渲染层几乎不需要改动即可复用；因此选择「Capacitor 壳 + WebView 内运行原主进程代码（兼容层替换底层依赖）」在复用率、数据兼容与 AI 能力保留上风险最低。具体架构见 [`03-architecture.md`](03-architecture.md)，选型对比见 [`02-tech-selection.md`](02-tech-selection.md)。
