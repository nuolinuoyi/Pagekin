# Pagekin Android 技术架构

- 版本：1.0（对应 Pagekin 1.6.1 / 基线提交 `a9519dd`）
- 工作分支：`feature/pagekin-android`
- 适用范围：`mobile/`、`android/`、`vite.android.config.ts` 及新增的 `docs/android/` 文档

## 1. 目标与约束

目标：在不丢失 Pagekin 原有业务能力的前提下，把 Electron 桌面应用改造成可独立安装运行的 Android APK，保留本地优先（作品与数据库都在本机）与完整 AI 模型接入能力。

约束（来自项目总指令）：

1. 原有功能原则上全部保留，不允许假页面、演示数据、空实现；
2. 数据模型与查询语义保留，必须能迁移桌面端作品；
3. 必须适配手机触屏、软键盘、安全区、返回键；
4. 必须真实构建出可安装的 APK，并给出真实测试证据。

## 2. 原项目运行形态（审计结论）

Pagekin 是 Electron 44 + React 19 + TypeScript 的桌面应用：

- **渲染进程**（`src/`，约 30 万行）：React 19 + Zustand 5 + CodeMirror 6，全部业务页面、状态、工作流都在这里。渲染层只通过 `window.aiNovelAPI`（`electron/preload.ts` 的 contextBridge）访问主进程，接口为 `invoke(channel, ...args)` / `on` / `send`。
- **主进程**（`electron/`，约 18 万行）：26 个 controller、112 个 service，注册约 336 个 IPC 通道（Android 端实测 348 个）；所有 SQLite 访问走 better-sqlite3（同步 API），所有文件访问走 `node:fs` 同步 API，向量检索走 LanceDB 原生模块。
- **数据存储**：每个作品一个目录 `<projectRoot>/.ai-novel/`，内含 `project.db`（SQLite，user_version=15，M00–M14 迁移）、`lancedb/`、`embedding-spaces.json`、`knowledge-copies/`、头像/封面/提示词/技能等；全局配置（`config.json`、`models.json`、`recent-projects.json`）在应用数据目录。

主进程代码与 Electron/Node 强耦合，但接口面很窄：`electron` 包只用 `app/ipcMain/BrowserWindow/dialog/shell/safeStorage/nativeImage/Notification/Menu`；Node 内置只用 `fs/path/crypto/os/util/module/url/events/zlib/stream/worker_threads/child_process/net/http/timers`。

## 3. 方案对比与选型

| 方案 | 原有代码复用率 | 原生能力 | 数据库兼容 | 文件系统 | 编辑器性能 | 离线 | 维护成本 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 方案 A：Capacitor + WebView 内运行「原主进程代码」（本方案） | 极高：渲染层 100% 复用，主进程通过兼容层复用 300+ 通道 | Capacitor 壳 + 自写 Java 桥（原生 HTTP、返回键） | sql.js（WASM）+ better-sqlite3 同名同签名兼容层 | 虚拟文件系统（内存 + IndexedDB 持久化）+ 原生文件桥 | CodeMirror 6 原样复用 | 全部本地 | 中：兼容层集中，业务代码零改动 | **采用** |
| 方案 B：Capacitor + 在 WebView 里重写一套 TS 后端实现 311 个通道 | 低：主进程 18 万行基本重写 | 同 A | 需重写全部仓储与控制器语义 | 需重写 | 高 | 高 | 极高：等于重做一个后端，且无法保证与原业务一致 | 不采用 |
| 方案 C：Android 内嵌 Node.js（nodejs-mobile 等）运行原主进程 | 高 | 中 | better-sqlite3 需要 Android NDK 重编译，官方无 arm64 Android 预编译包 | Node fs 天然可用 | 高 | 高 | 高：nodejs-mobile 版本陈旧（Node 18 线），better-sqlite3/LanceDB 原生模块需自建 NDK 工具链，LanceDB 无 Android 构建 | 不采用 |
| 方案 D：Tauri 2 Android | 低：Tauri 用 Rust 后端 + WKWebView/WebView，主进程是 Rust | 好 | 需重写 Rust 侧全部业务 | 需重写 | 好 | 好 | 极高：主进程需要 Rust 重写 | 不采用 |

关键判断：**Pagekin 的业务逻辑几乎全部写在 TypeScript 主进程里，且只依赖「同步 SQLite + 同步 fs + 全局 fetch」三件事**。只要在 WebView 里提供这三件事的等价实现，原主进程代码就能以极小改动继续运行，从而一次性拿到全部 348 个通道，而不是逐个重写。因此选择方案 A，具体：

- **Capacitor 7** 提供 Android 壳：Activity 承载 WebView、`https://localhost` 自定义 scheme 提供静态资源、`capacitor.config.json` 注入配置。
- **sql.js（SQLite WebAssembly）** 提供同步 SQLite：sql.js 的 `Database`/`Statement` 本身就是同步 API，与 better-sqlite3 语义最接近；包一层 `BetterSqliteDatabase` 即可。
- **虚拟文件系统**：把 `node:fs` 的同步 API 实现在内存 `Map` 上，写入时异步镜像到 IndexedDB（WebView 私有存储），启动时全量载入；这样 `fs.*Sync` 的调用点零改动。
- **原生 HTTP 桥**：WebView 的 `fetch` 受 CORS 限制，第三方模型接口大多不允许浏览器来源；用 `@JavascriptInterface` 暴露 Java `HttpURLConnection` 流式读取，JS 侧用 `ReadableStream` 拼回 `Response`，对业务代码透明。

## 4. Android 端运行时架构

```
┌──────────────────────────── Android APK ────────────────────────────┐
│ MainActivity (BridgeActivity, Capacitor 7)                          │
│  ├─ WebView (https://localhost)                                     │
│  │   ├─ window.aiNovelAPI  ← mobile/runtime/boot.ts 注入            │
│  │   │    └─ invoke(channel) → electron-shim.ipcMain 注册表          │
│  │   ├─ 原 Electron 主进程代码（electron/**，经 vite 别名替换）        │
│  │   │    ├─ controllers / services / repositories / migrations     │
│  │   │    ├─ electron        → mobile/runtime/electron-shim.ts      │
│  │   │    ├─ better-sqlite3  → mobile/runtime/sqlite.ts (sql.js)    │
│  │   │    ├─ node:fs         → mobile/runtime/fs.ts + vfs.ts        │
│  │   │    ├─ node:path/crypto/os/util/module/url/... → 同名 shim    │
│  │   │    ├─ vector-store    → mobile/runtime/vector-store.ts       │
│  │   │    └─ project-sqlite-host → 进程内实现（替代 worker_threads）  │
│  │   ├─ 原渲染层（src/**，React 19 + Zustand + CodeMirror 6）         │
│  │   └─ mobile.css / ui-shell.ts（抽屉侧栏、安全区、软键盘、返回键）     │
│  ├─ PagekinHttp (NativeHttpBridge)  → OkHttp 等价的 HttpURLConnection │
│  └─ onBackPressed → window.__pagekinHandleBack()                     │
└─────────────────────────────────────────────────────────────────────┘
```

### 4.1 目录结构

| 路径 | 作用 |
| --- | --- |
| `mobile/index.html` | Android 端页面入口（由根 `index.html` 派生，增加 `viewport-fit=cover` 与软键盘相关 meta） |
| `mobile/main.tsx` | 入口：先启动主进程兼容层，再加载 `src/main.tsx`，最后安装 UI 壳层 |
| `mobile/mobile.css` | 触屏/窄屏/安全区/软键盘样式覆盖 |
| `mobile/runtime/globals.ts` | 在任何主进程模块之前安装 `process`、`Buffer`、`global`、`setImmediate` 等全局对象 |
| `mobile/runtime/vfs.ts` | 内存虚拟文件系统 + IndexedDB 持久化 |
| `mobile/runtime/fs.ts` / `fs-promises.ts` | `node:fs` 同步与 Promise API |
| `mobile/runtime/sqlite.ts` | better-sqlite3 兼容层（sql.js 驱动，含事务/保存点、预处理语句、WAL 省略、落盘防抖） |
| `mobile/runtime/electron-shim.ts` | `electron` 模块：`ipcMain` 注册表、`app`、`BrowserWindow`、`dialog`、`shell`、`safeStorage` 等 |
| `mobile/runtime/startup-channel.ts` | 启动握手通道 `startup:get-state` / `startup:appearance-ack` |
| `mobile/runtime/overrides.ts` | 桌面专属通道覆盖：`window:*`、`update:*`、系统对话框→移动端选择面板（目录/文件/保存） |
| `mobile/runtime/device-fs.ts` / `device-out.ts` | 手机共享存储桥（`window.PagekinFs` 封装）与导出挂载映射（`/storage/device-out/<名字>` → 真实目录，VFS 写入时同步落盘） |
| `mobile/runtime/dir-picker.ts` | 目录选择底部面板（替代 Electron 原生对话框） |
| `mobile/runtime/ui-shell.ts` | 抽屉按钮、返回键处理、软键盘高度同步 |
| `mobile/runtime/native-http.ts` | 原生 HTTP 桥的 JS 侧，替换跨域 fetch |
| `mobile/runtime/vector-store.ts` | 向量存储/检索替代实现（原 LanceDB 接口） |
| `mobile/runtime/project-sqlite-host.ts` | 原 worker 任务的进程内实现 |
| `mobile/runtime/*.ts`（其余） | `node:path/crypto/os/util/module/url/...` 兼容实现 |
| `vite.android.config.ts` | Android 构建配置：别名、模块覆盖插件、产物输出 `dist-android/` |
| `android/` | Capacitor Android 工程（Gradle 8.11.1、AGP 8.7.2、compileSdk 35、minSdk 23） |

> 兼容性要点：`node:util` 的 `isDeepStrictEqual` 按 Node 语义实现（忽略对象键顺序、比较原型、支持 Date/RegExp/TypedArray/Map/Set/Error 与循环引用）。不能用 `JSON.stringify` 比较——主进程生成来源校验（`assertSourcesCurrent`）依赖键顺序无关的深比较，否则所有 AI 生成都会误报 `GENERATION_SOURCE_CHANGED`。

### 4.2 启动时序

1. `mobile/main.tsx` 导入 `mobile.css`、`globals.ts`（安装 Node 全局对象）。
2. `bootMobileMain()`：
   1. 安装原生 HTTP 桥（设备上有 `window.PagekinHttp` 时）；
   2. `initVfs()`（IndexedDB 载入 → 内存文件树）、`initSqliteEngine()`（加载 `sql-wasm.wasm`）；
   3. 建基础目录 `/home/pagekin/.config/ai-novel-writer`、`/tmp`、`/storage/projects`；
   4. 调用原 `runGlobalDataMigration` / `activateGlobalData` / `ensureVelaHome`（与 `electron/main.ts` 的 `prepareGlobalRuntime` 等价），拿到 `globalGeneration`；
   5. `registerIPCHandlers()`（原样调用 `electron/ipc-handlers.ts`）与 `registerMCPHandlers()`；
   6. 注册 `startup:*` 通道与 `window:*`/`update:*` 覆盖；
   7. 日志输出注册通道数（实测 348）。
3. 加载 `src/main.tsx` → `RendererStartup` 通过 `startup:get-state` 拿到 `ready` → 挂载 `App` → 书房页面。
4. `installUiShell()` 注入目录按钮、返回键处理、`visualViewport` 监听。

### 4.3 关键兼容设计

**sql.js 与 better-sqlite3 的语义对齐**

- `db.prepare(sql).get/all/run/iterate`、`pluck()/raw()/bind()/safeIntegers()`、`db.exec`、`db.pragma`、`db.transaction`（嵌套用 SAVEPOINT）、`db.function`、`db.backup` 全部实现。
- 每次写语句后 200ms 防抖导出数据库字节到虚拟文件 `project.db`；`visibilitychange`/`pagehide` 与切换项目（`close()`）时立即落盘。
- `journal_mode` 返回 `memory`（sql.js 不支持 WAL），迁移代码对它只做设置不做判断，已在打开项目流程中验证。
- 只读连接（`readonly: true`）与并发读取为内存副本，不存在文件锁问题；写入串行在主线程。

**虚拟文件系统**

- 路径语义：POSIX，反斜杠自动转斜杠（兼容原代码里用 `path.win32` 拼出来的相对路径）；
- 符号链接：`symlinkSync/readlinkSync/lstatSync/realpathSync` 语义保留（`nlink`、`isSymbolicLink` 在 `Stats` 上可用，满足 `project-data-locator` 的清单校验）；
- 权限位仅记录不生效（Android 应用沙箱不需要）；
- 持久化：`IndexedDB(pagekin-vfs)` 的 `nodes` 存储，按路径增量写入；启动时全量载入内存。
- 崩溃一致性：`project.db` 的落盘由 `close()`/防抖/`pagehide` 触发；异常退出最多丢失最后一个防抖窗口内的写入（200ms），下次启动可以从 SQLite 自身恢复一致性。

**Electron shim**

- `ipcMain.handle` 存入 `Map<channel, fn>`；`aiNovelAPI.invoke` 直接在其中查找并调用，事件对象 `{sender, senderFrame}` 与 Electron 一致，`sender.id = 1` 满足 external-file-grant 的 webContents 维度授权。
- `webContents.send` → 渲染层 `aiNovelAPI.on` 的回调，事件链路与原应用一致（生成进度、推理流、工作流完成通知等都走这里）。
- `app.getPath` 映射到虚拟文件系统：`appData=/home/pagekin/.config`、`userData=/home/pagekin/.config/ai-novel-writer`、`temp=/tmp`。
- `process.platform` 设为 `linux`：`electron/security/windows-safe-file-system.ts` 只在 `win32/darwin` 使用原生助手程序，`linux` 分支使用纯 fs 实现，正好可以在虚拟文件系统上工作；同时避开 `SECURE_FS_UNSUPPORTED_PLATFORM`。应用通过 `window.__PAGEKIN_ANDROID__` 区分真实平台。
- `safeStorage`：桌面端只用于云备份（WebDAV）凭据。Android 端用「安装级随机密钥（localStorage）+ SHA-256 计数器模式异或流」做可逆混淆，保证落盘不是明文；这不是强加密，已在已知问题中标注，后续应改用 Android Keystore。

**worker_threads 替代**

原主进程在打开作品前用 `project-sqlite-worker` 做 schema 校验与概览（`project-sqlite-host.ts` + `project-peek.ts`）。Android 端通过 Vite 插件把 `project-sqlite-host` 重定向到 `mobile/runtime/project-sqlite-host.ts`，在同一线程内按原 worker 的逻辑执行（同样的 `openProjectSqlite`、`ledgerNeedsAdmission`、`readPeekSnapshot`），没有改动原业务代码。

**LanceDB 替代**

`electron/vector-store.ts` 是唯一直接依赖 LanceDB 的模块，对外导出约 40 个函数。Android 端用 Vite 插件把它重定向到 `mobile/runtime/vector-store.ts`：保留全部导出与行为契约，底层改为 `<project>/.ai-novel/mobile-vectors.json` 保存文档/文本块/各 embedding 空间的向量，检索用暴力距离计算 + 原有关键词检索 + RRF 融合。详见该文件头注释与功能映射表。

**AI 模型通信**

- 原主进程的 `modelFetch` 走全局 `fetch`，Android WebView 里同源请求不受限（静态资源），跨域请求被 CORS 拦截；
- `mobile/runtime/native-http.ts` 把 `window.fetch` 中所有跨域 http(s) 请求转给 `PagekinHttp`（Java `HttpURLConnection`，工作线程执行，逐块回调），JS 侧用 `ReadableStream` 构造 `Response`，流式 SSE 照常工作；
- 非流式、Embedding、Rerank 同样走这条通道；超时、取消（`AbortSignal` → `native.abort`）、错误信息都透传。
- Ollama 走 OpenAI 兼容协议访问用户填写的 `http://<局域网IP>:11434/v1`，属于「连接局域网 Ollama 服务」，不是在本机运行模型（见已知问题）。

## 5. 移动端 UI/UX 改造

原则：保留产品核心工作流与视觉识别（paper-ink 主题），只改容器与触控层，不改业务组件。

| 桌面端问题 | Android 端处理 |
| --- | --- |
| 276px 固定侧栏挤压内容 | `mobile.css` 在 ≤900px 把 `.stage-spine` 变成抽屉（fixed + 平移），注入左上角 `☰` 按钮与遮罩；关闭抽屉后内容区 100% 宽度 |
| 右侧 RunSheet 固定 380px | ≤900px 时 `position:absolute; inset:0` 全宽覆盖，不再是固定宽栏 |
| 顶栏 46px、含窗口最小化/关闭按钮与 `Ctrl+K` 提示 | 隐藏 `.stage-window-controls`、隐藏快捷键提示、隐藏面包屑，搜索框自适应 |
| CodeMirror 40px 内边距、800px 居中 | 单元格左右内边距 16px，字号 16px（避免 iOS/Android 自动缩放） |
| 弹窗 480px 固定宽度 | `[role=dialog]` 最大宽度 `calc(100vw - 16px)`、最大高度 88dvh |
| 无安全区适配 | `--pk-safe-top/bottom` = `env(safe-area-inset-*)`，状态栏/手势条留白 |
| 软键盘遮挡输入 | `android:windowSoftInputMode="adjustResize"`；`visualViewport` 监听写入 `--pk-keyboard-inset` 并收缩 `.stage-shell` 高度 |
| 返回键直接退出 | `MainActivity.onBackPressed` → `window.__pagekinHandleBack()`：依次关闭选择面板 → 抽屉 → 打开的对话框/浮层，都没有才退出 |
| 目录选择依赖 Electron 原生对话框 | `dialog.showOpenDialog` shim → `dir-picker.ts` 底部面板（支持上一级、进入子目录、新建文件夹、新建文件名）；**默认就是手机存储**（不再提供「应用目录」入口，仅在无原生桥时回退 VFS）；选手机文件直接返回真实路径（知识库导入走 `overrides.ts` 的 `dialog:select-knowledge-files` + `fs:grant-read-file` 设备授权，不再复制副本到 VFS），选手机目录挂载为 `/storage/device-out/<名字>` 并在 VFS 写入时穿透到真实存储；`dialog:select-folder` 的授权逻辑继续生效 |
| 自动更新 | `update:*` 通道返回 `idle` + 明确错误码（由 APK 安装更新），界面不报错 |
| 底部按钮压到系统手势区 | `capacitor.config.json` 设 `android.adjustMarginsForEdgeToEdge: "auto"`，Android 15 强制 edge-to-edge 时由 Capacitor 按系统栏 Insets 给 WebView 加外边距；`.stage-shell` 另加 `padding-bottom: var(--pk-safe-bottom)` 兜底（Android WebView 的 `env(safe-area-inset-*)` 通常为 0，不能只靠 CSS） |
| 手机无 `Ctrl+S`、内容容易丢 | `ui-shell.ts` 每 3 秒检查 `.stage-saved[data-dirty]` 等“未保存”标记：编辑器派发 Ctrl+S，其它页面点“保存”按钮；IME 组合输入、打开对话框时跳过；切后台（`visibilitychange`）再试一次 |
| 左下角悬浮 ☰ 会压住底部操作栏 | ☰ 移到左上角（`top: calc(var(--pk-safe-top) + 4px); left: 8px`），`html.pk-has-spine .stage-topbar` 预留 52px 左边距，避免盖住作品名 |
| 气泡/弹层高度超出剩余空间，确认按钮滚到折叠线以下点不到 | ≤900px 时 `.pi-popover`（AI 微调、写作、审稿选项等）统一改为底部抽屉：贴底、左右各留 8px、最大高度 `min(var(--pk-vv-height) - 16px, 76dvh)`、内容区滚动；`.stage-field-patch-actions` 用 `position: sticky` 吸底，确认按钮始终可见；`useAnchoredLayer` 窄屏改用 `visualViewport`（跳过抽屉定位、键盘/旋转不误关）；`ui-shell.ts` 同步 `--pk-vv-height/top/center` 与 `--pk-keyboard-inset`，抽屉/对话框/提示条都能避开键盘；打开时加暗色遮罩（`html.pk-popover-open body::before`），返回键/点击遮罩/Esc 均可关闭 |
| 对话框、侧栏面板、命令面板在小屏被裁切或按钮出屏 | `.pi-dialog` 按 `--pk-vv-height` 居中并限高，标题与按钮区不滚动、正文区内部滚动；`.stage-sheet-slot > .pi-sheet` 铺满内容区，底部操作条 `flex-wrap` + 44px 触控高度；`.stage-palette` 贴顶限高；`.pi-toast-stack` 全宽贴底（有保存按钮时上移，抽屉打开时移到顶部）；小号 `.pi-btn--sm` 高度提到 34px |
| 审稿报告（正文页右侧 380px 栏）在手机上把正文挤成窄条、面板右半被裁掉 | 审稿报告/批注挂在正文页自己的 `.stage-ch-sheet-slot`（不是外层 `.stage-sheet-slot`），≤900px 时把它改为 `position: absolute; inset: 0` 全屏浮层（空插槽 `:empty { display:none }` 不拦截正文点击），内部 `.pi-sheet` 与 `.paper-ink.cm-annotations` 宽 100% 铺满；底栏补安全区、按钮 44px |
| 审稿报告/运行面板底部被浮动「保存」按钮压住 | `ui-shell.ts` 的保存按钮同步逻辑增加 `hasOverlay()`：`.stage-sheet-slot .pi-sheet`、`.stage-ch-sheet-slot > *`、对话框、气泡、菜单、命令面板任一打开时隐藏；侧页打开时给 `html` 加 `pk-sheet-open`，提示条移到顶栏下方 |
| 顶栏在 390 宽下塞不下（作品名被截成「镜…」） | ≤900px 隐藏顶栏重复的品牌标；搜索收成 34px 图标（`.stage-topbar-center { width: 34px; flex: none }`）；运行状态胶囊只保留圆环/图标（`font-size: 0`）；隐藏菜单中的 `Ctrl+…` 快捷键提示与正文页快捷键提示；`html.pagekin-android.pk-has-spine .stage-topbar` 保持 52px 左边距 |
| 正文/设定/架构页沿用桌面大留白，手机上一屏信息过少 | 正文 `.stage-ch-scroll` 左右 8px、`.stage-ch-page` 内边距 20/16px，标题 38→26px；设定页内边距 20/16、标题 36→26px、数字 44→36px；`.arch-title` 26px，`.arch-header-actions` 换行并等分按钮（360 宽不再溢出）；正文页末尾为保存按钮预留 96px |

## 6. 离线与缓存

- 静态资源：全部打包进 APK（`android/app/src/main/assets/public`），WebView 本地加载，无网络也能启动；
- 作品数据：虚拟文件系统 + IndexedDB，可离线读写、离线编辑、离线导入导出；
- 向量检索：纯本地 JS 计算，不依赖网络；
- 在线能力（AI 写作/审稿/Embedding）只在发请求时需要网络，模型服务不可用时已保存的作品仍可打开和编辑（业务层原本就是这样：失败只影响当前生成运行）；
- 内置 WebView HTTP 缓存对本地资源无效；页面代码为同一 bundle，不存在需要 Service Worker 缓存的跨页面资源。

## 7. 与桌面端的差异（如实列出）

1. 系统托盘、窗口最小化/最大化、自动更新、系统通知（应用内 toast 保留）为桌面专属，Android 端不提供；`update:*` 通道给出明确的禁用状态。
2. 文件系统是应用私有 VFS + 原生 HTTP 桥；文件导入/导出通过叠加的 `PagekinFs` 原生文件桥访问 `/storage/emulated/0`（`MANAGE_EXTERNAL_STORAGE`，旧系统走运行时存储权限）：导入直接读手机文件（不落应用内副本）、导出目录挂载并写穿透；未接入 Android SAF 选择器，zip（yauzl）仍为桩（见已知问题）。字体为子集化 woff2（常用 GB2312 汉字 + 标点 + 拉丁 + 假名），生僻字回退系统字体。
3. 原生模块 better-sqlite3 / LanceDB 被 sql.js、纯 JS 向量检索替换，数据库文件格式（SQLite）保持兼容，但桌面端 `.ai-novel/lancedb` 目录不直接使用（跨端迁移时知识库按快照重建）。
4. `models.json` 的 API Key 在桌面端是明文；Android 端存储在同一虚拟文件系统中（应用沙箱内），尚未接入 Android Keystore（见已知问题）。
