# Android 移植技术选型对比

- 基线：Pagekin 1.6.1 / `a9519dd`
- 目标：在不重写业务逻辑、不丢功能的前提下，交付可独立安装的 Android APK
- 相关文档：[`01-audit-report.md`](01-audit-report.md)、[`03-architecture.md`](03-architecture.md)

## 1. 总体路线

| 维度 | 方案 A：Capacitor + WebView 内原主进程代码（**采用**） | 方案 B：WebView + 用 TS 重写 348 个通道 | 方案 C：nodejs-mobile 内嵌 Node 跑原主进程 | 方案 D：Tauri 2 Android（Rust 后端重写） |
| --- | --- | --- | --- | --- |
| 渲染层复用 | 100% | 100% | 100% | 0（需重写 UI） |
| 主进程复用 | 原代码零改写，底部依赖换 shim | 0 | 高，但 Node 18 版本线老旧 | 0 |
| 数据语义 | 原 SQL 与迁移代码原样执行 | 需重写仓储与迁移 | 需要 Android NDK 重新编译 `better-sqlite3`、LanceDB（无 Android 构建） | 需重写 |
| 工作量 | 中：兼容层集中 | 极高 | 高（NDK 工具链、原生依赖） | 极高 |
| 可验证性 | 可用 Chromium 逐功能回归 | 同上 | 需真机 | 需真机 |
| 结论 | 采用 | 否 | 否 | 否 |

**决策依据**：Pagekin 的业务逻辑几乎全部在主进程 TypeScript 中，且只依赖「同步 SQLite + 同步 fs + fetch」三件事。在 WebView 内提供这三者的等价实现后，348 个通道和全部业务代码直接复用，渲染层仅做移动端适配，风险和成本最低。

## 2. SQLite：`better-sqlite3` → `sql.js`（SQLite WebAssembly）

| 候选 | 兼容性 | 性能 | 数据落盘 | 结论 |
| --- | --- | --- | --- | --- |
| **sql.js 1.17（采用）** | 同步 `Database`/`Statement`，与 better-sqlite3 接口一一映射 | 内存数据库 + 导出字节写 VFS，2 万字体感流畅（见测试报告） | 200ms 防抖导出到 VFS → IndexedDB | 采用 |
| `@capacitor-community/sqlite` | 异步 API，与 `prepare().get()` 同步调用不兼容，需要改写 42 个仓储与全部迁移 | 原生 SQLite，性能最好 | 原文件 | 否 |
| nodejs-mobile + better-sqlite3 | 需要 NDK 重编译并维护 arm64 产物 | 原生 | 原文件 | 否 |
| 纯 JS 数据库（如 `pglite`） | 语法/事务/触发器不完全等价 | 未知 | 需另做 | 否 |

**实现要点**（`mobile/runtime/sqlite.ts`）：

- 兼容 `prepare/get/all/run/iterate/pluck/raw/safeIntegers/bind/columns`、`exec`、`pragma`、`transaction`（含嵌套 SAVEPOINT 与 `.immediate/.exclusive/.deferred`）、`function`、`backup`、`serialize`、`close`。
- 打开 `:memory:` 时不持久化（修复了内存库被写入 VFS 后复用的错误）。
- 写操作后 200ms 防抖导出整库写回 VFS；页面隐藏/卸载时 `persistNow()` 强制落盘。
- 失败时打印 SQL（截断）+ 错误，便于定位。

**已知限制**：sql.js 默认无 WAL；本项目代码会执行 `PRAGMA journal_mode = WAL`，shim 返回 `memory` 而不报错。桌面数据库若带 WAL 文件拷贝到 Android 需要先 checkpoint（见数据迁移文档）。

## 3. 向量库：`@lancedb/lancedb` → 纯 JS 向量存储

| 候选 | 结论 | 理由 |
| --- | --- | --- |
| **纯 TS 实现（采用）**：`mobile/runtime/vector-store.ts` + `lance-database.ts` | 采用 | 保留原导出接口、`embedding-spaces` 注册表、`knowledge-copies` 标记、`fuseRecall` 融合、BM25 关键词检索（复用原 `knowledge-word-search`）；向量存为 `.ai-novel/mobile-vectors.json`，暴力计算 cosine/l2/dot |
| `@lancedb/lancedb` Web/WASM | 否 | 包体大、API 不同、无桌面同构构建可用证据 |
| 其他 WASM 向量库（hnswlib-wasm 等） | 否 | 需要重写表结构/过滤语义，且同样引入大体积 WASM |
| 保留原生模块 | 否 | 原模块无 Android 预编译产物 |

**取舍**：Android 端没有 LanceDB，检索退化为暴力扫描，默认只保留「当前项目」规模的检索可用性；`optimize` 为空操作、checkout/restore 只保留版本号。接口层面渲染层与 LLM 调用方零改动。数据规模变大后的性能风险写入 [`08-known-issues.md`](08-known-issues.md)。

## 4. 文件系统：`node:fs` → 虚拟文件系统（VFS）

| 候选 | 结论 | 理由 |
| --- | --- | --- |
| **内存 VFS + IndexedDB 持久化（采用）** | 采用 | 同步 API 全量支持（`readFileSync/writeFileSync/statSync/readdirSync/renameSync/openSync/readSync/writeSync/realpathSync.native/createReadStream/...`），可按路径直接对应原代码，不用改写 249 个文件里的文件操作 |
| Capacitor Filesystem 插件 | 否（辅助） | 异步 API，无法满足大量同步调用；且需要在原代码里逐处改调用方式 |
| Android SAF（`ACTION_OPEN_DOCUMENT_TREE`） | 后续 | 用于导入/导出（尚未实现），见已知问题 |

**实现要点**（`mobile/runtime/vfs.ts`、`fs.ts`）：POSIX 规范化、符号链接、Stats/Dirent 结构、FD、流式读写、`realpathSync.native`；120ms 防抖写 IndexedDB（库 `pagekin-vfs` / store `nodes`）。`process.platform` 设为 `linux` 以走上游已经存在的 Linux 纯 fs 分支（`windows-safe-file-system.ts` 的 `usingLinuxFiles`），同时 `os.homedir()` 返回 `/home/pagekin`、`tmpdir()` 返回 `/tmp`。

## 5. 网络：WebView `fetch` → 原生 HTTP 桥

| 候选 | 结论 | 理由 |
| --- | --- | --- |
| **原生 Java `HttpURLConnection` 桥 + JS `ReadableStream`（采用）** | 采用 | 绕过 WebView 的 CORS；支持 SSE 流（分块 base64 回调）；支持 abort；无需引入 OkHttp 依赖 |
| 直接 WebView `fetch` | 否 | 所有第三方 LLM/embedding 端点都会被 CORS 拦；且无法伪造 `User-Agent` |
| OkHttp | 可选升级 | 能力更强（HTTP/2、连接池），但需要额外依赖；当前 `HttpURLConnection` 已满足 GET/POST/SSE/取消 |

**实现要点**（`android/.../NativeHttpBridge.java`、`mobile/runtime/native-http.ts`）：`@JavascriptInterface request(id,url,method,headersJson,body,stream)`，后台线程发请求，事件 `headers/chunk/end/error` 通过 `window.__pagekinHttp.onEvent(base64 JSON)` 回传；JS 侧替换跨域 `window.fetch`（同源请求仍走 WebView），`Response` + `ReadableStream` 对上层透明；30s 连接 / 600s 读超时；abort 会通知原生层断开并让 Promise 以 `AbortError` 结束。

## 6. 进程/Worker：`worker_threads` → 进程内执行

| 候选 | 结论 | 理由 |
| --- | --- | --- |
| **进程内执行（采用）** | 采用 | `mobile/runtime/project-sqlite-host.ts` 直接调用原 worker 入口对应的函数（`openProjectSqlite`、`tidyReviewProofs`、`ledgerNeedsAdmission`、`readPeekSnapshot`），语义一致 |
| Web Worker + 打包 worker 脚本 | 否 | 需要把 worker 内 TS 依赖重新打包成独立入口，工作量大且当前同步接口难以穿透 |

## 7. 原生小程序与配置

| 项目 | 选型 | 说明 |
| --- | --- | --- |
| Android 壳 | Capacitor 7.6.11（`@capacitor/android`） | `https://localhost` 方案、WebView 容器 |
| 构建 | AGP 8.7.2、Gradle 8.11.1、JDK 21、compileSdk/targetSdk 35、minSdk 23 | 环境要求见构建说明 |
| 安全存储 | 本地 key + SHA-256 计数器流（`pk1:` 前缀） | 替代 `safeStorage`，未接 Android Keystore（已知问题） |
| 目录选择 | 底部面板 `dir-picker.ts` | 替代 `dialog.showOpenDialog` |
| 移动壳层 | `mobile/runtime/ui-shell.ts` + `mobile/css` | 抽屉、`#pk-save-btn`、返回键、`visualViewport` 键盘检测 |
| 测试 | Playwright（390×844、isMobile、hasTouch） | 无 Android 设备/模拟器环境（无 KVM）；见测试报告 |

## 8. 明确不采用的替代方案

- 用 Kotlin 原生页面重做 UI：与「保留全部功能」冲突，渲染层 30 万行的状态机无法短期重写。
- 保留 Electron 渲染层的桌面快捷键依赖：移动端有 hover/键盘缺失问题，需要额外按钮（如 `#pk-save-btn`）。
- 把 Ollama 描述成「手机本地跑模型」：Ollama 在本项目中是 HTTP 服务，Android 端只是作为客户端访问，文档与 UI 文案保持原义。
