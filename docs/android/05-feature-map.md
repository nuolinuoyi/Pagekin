# 功能映射表（Android 端）

- 更新于阶段 5（测试与修复）结束前；每次阶段交付更新本表
- 状态取值：**已迁移·已验证**＝在 Android 构建产物上有自动化或人工证据；**已迁移·待真机验证**＝代码路径完整、在手机尺寸 Chromium 仿真下通过，但未在 Android 真机/模拟器执行；**部分**＝核心可用、存在缺口；**未迁移**＝Android 不可用或尚未实现

| # | 原有功能 | 实现位置（原） | 技术依赖 | Android 兼容性 | 改造方式 | 实现状态 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 应用启动 / 通道注册 / 启动状态 | `electron/main.ts`、`startup-controller` | Electron app、ipcMain | 可用 | `mobile/runtime/boot.ts` + `electron-shim.ts`；`startup:get-state` 等注册 | 已迁移·已验证 | `drive.mjs`：启动成功、通道 348 |
| 2 | 书房 / 书架 / 最近项目 | `StageLibrary.tsx`、`recent-projects.json` | fetch、fs | 可用 | 原渲染层 + VFS；全局数据 `ai-novel-writer-data/generations/<id>/` | 已迁移·已验证 | `drive.mjs`：书架显示作品、重载仍存在 |
| 3 | 新建作品（含目录选择） | `StageLibrary.tsx`、`project-controller` | `dialog.showOpenDialog` | 可用 | `dir-picker.ts` 底部面板；`fs.openSync('wx')` 等 VFS 等价实现 | 已迁移·已验证 | `drive.mjs`、`shell.mjs`：创建成功、面板返回键可关 |
| 4 | 打开作品 / 切换作品 / 恢复上次 | `project-controller`、`ProjectDataLocator` | `better-sqlite3`、`worker_threads`、安全文件系统 | 可用 | sql.js + VFS + `project-sqlite-host` 进程内执行 + `platform='linux'` | 已迁移·已验证 | `drive.mjs`：重载后重新打开作品并恢复正文 |
| 5 | 设定（核心大纲、类型、目标读者、AI 补全） | `src/components/stage/setup`、`novel-config` | LLM 请求 | 可用 | 原渲染层 + 原生 HTTP 桥（配置了模型后走 AI） | 已迁移·待真机验证 | 页面渲染、字段输入正常（`drive.mjs` 截图）；AI 生成未在无真实 Key 下走通 |
| 6 | 故事架构（角色、世界观） | `stage/architecture` | LLM 请求 | 可用 | 原渲染层 + 原生 HTTP 桥 | 已迁移·待真机验证 | 仅页面渲染抽样，无完整 AI 流程 |
| 7 | 章节蓝图 | `stage/blueprint` | LLM、SQLite | 可用 | 原代码 + shim | 已迁移·待真机验证 | 构建通过，未完整回归 |
| 8 | 正文写作（CodeMirror 6 编辑器） | `src/components/editor/CodeMirrorEditor.tsx`、`stage/chapter` | CodeMirror 6、`fs`、`SQLite` | 可用 | 原渲染层，`mobile.css` 调整字号/内边距/键盘 | 已迁移·已验证 | `drive.mjs`：起笔→输入中文→保存→重载恢复；`editor.mjs`：撤销/重做/全选替换/2 万字长文本 |
| 9 | 正文保存 / 自动保存 | `use-draft-actions`、`Ctrl+S` | 同步 IPC | 可用 | 复用原保存逻辑；触屏 `#pk-save-btn`（派发 Ctrl+S）；`ui-shell.ts` 每 3 秒自动触发保存（编辑器 Ctrl+S / 设定页点“保存”），切后台再试一次，IME 组合输入时跳过 | 已迁移·已验证 | `drive.mjs`：设定页与编辑器未点保存即自动变“已保存”；`editor.mjs`、`drive.mjs` 手动保存通过 |
| 10 | 版本 / 草稿版本切换 / 版本历史 | `VersionSwitcher`、`db:draft-*` | SQLite | 可用 | 原代码 + sql.js | 已迁移·待真机验证 | 通道已注册；《版本历史》页面未单独回归 |
| 11 | 审稿 / 修稿 / 定稿 | `stage/chapter`、`review-*` | LLM + SQLite | 可用 | 原代码 + 原生 HTTP | 已迁移·待真机验证 | 未在 mock 模型下完整跑审稿流程 |
| 12 | 剧情与伏笔 | `stage/plot` | SQLite | 可用 | 原代码 | 已迁移·待真机验证 | 构建通过，未回归 |
| 13 | 知识库（文档导入、知识副本、检索） | `stage/knowledge`、`kb-controller` | SQLite + LanceDB + embedding | 部分 | 原代码 + `vector-store.ts`/`lance-database.ts` 纯 JS 后端；`PagekinFs` 手机存储文件选择（直接读取，不落副本）；窄屏资料列表/原文单栏切换 | 部分 | `device-files.mjs`：从手机目录选文档导入知识库成功；**向量检索未做端到端运行验证**（见已知问题） |
| 14 | 检索模型 / 重排模型 / Embedding 空间 | `models.json`、`embedding-spaces.json`、`llm-controller` | LLM/Embedding HTTP | 可用 | 原代码 + 原生 HTTP；向量后端换 JSON | 部分 | 模型配置页支持（`model-config.mjs` 验证了默认模型保存）；检索模型/重排模型未做端到端请求验证 |
| 15 | AI 模型配置（OpenAI/Responses/Gemini/Anthropic/Ollama/自定义等） | `Settings` → `AI 模型`、`llm-controller` | HTTP、key 存储 | 可用 | 原渲染层 + 原生 HTTP 桥；`safeStorage` 用本地 shim | 已迁移·已验证 | `model-config.mjs`：mock LLM 服务器 → 添加模型 → 保存 → `models.json` 落盘 |
| 16 | AI 请求与流式（SSE） | `electron/llm`、`llm-controller` | `fetch`、`ReadableStream` | 可用 | `native-http.ts` + `NativeHttpBridge.java`（分块 base64 回调） | 已迁移·已验证（协议层） | `native-http.mjs`：普通响应、SSE 多块、错误、abort 全部通过（mock 原生桥） |
| 17 | 分工模型 / 默认模型 | `stage/settings`、`config.json` | 同 15 | 可用 | 原代码 | 已迁移·待真机验证 | 设置页分区可见（`shell.mjs`、`model-config.mjs` 截图），交互未逐项回归 |
| 18 | 提示词模板 / 写作 Skills | `stage/settings`、skills 目录 | fs | 可用 | VFS | 已迁移·待真机验证 | 设置分区可见，未回归 |
| 19 | 网络代理设置 | settings、`applySavedNetworkProxy` | 系统代理/Chromium | 不可用 | **未实现**：HttpURLConnection 走系统网络，不读取项目的 HTTP 代理配置 | 未迁移 | 已知问题 |
| 20 | 导入旧项目 / 导入小说（zip、桌面 `project.db`） | `import-controller`、`yauzl` | `yauzl`、原生文件对话框 | 部分 | 手机存储文件选择已可用（`PagekinFs`）；`mobile/runtime/yauzl.ts` 已用 fflate 重写（ZIP64/data descriptor/stored+deflate），EPUB/DOCX/项目归档的 zip 读取可用；整目录「桌面 → Android 数据迁移」入口仍缺（B-2） | 部分迁移 | 归档导出/恢复端到端通过；EPUB/DOCX 仅验证到 zip 层与隔离用例 |
| 21 | 项目备份 / 导出 | `backup`、`project-backup` | zip、文件对话框 | 可用 | 导出文本可写到手机目录（`device-out` 写穿透）；保存对话框改为目录+文件名选择；项目便携存档（`.ainovel`）导出与「恢复副本」均可用（进程内导出宿主，无 worker/SAB） | 已迁移·待真机验证 | `archive.mjs` 验证导出成功、存档落盘、恢复出新副本目录 |
| 22 | 数据迁移（桌面 → Android） | 无（原仅桌面） | 桌面文件导入 | 未实现 | 设计见 `04-data-migration.md`；单文件可由手机存储直接读取，但没有整目录导入/迁移入口 | 未迁移 | 已知问题 |
| 23 | 回收站 / 删除作品 | `stage` 相关 | SQLite、fs | 可用 | 原代码 | 已迁移·待真机验证 | 构建通过，未回归 |
| 24 | 外观 / 主题 / 字号 | settings、`cli/theme` | CSS 变量 | 可用 | 原代码 + 安全区适配 | 已迁移·待真机验证 | 页面渲染正常，缩放快捷键在移动端无键盘 |
| 25 | 窗口控制（最小化/最大化/关闭/沉浸） | `window:*` | BrowserWindow | 不适用 | `overrides.ts` 覆盖为 no-op，隐藏 `.stage-window-controls` | 已迁移（语义替换） | `shell.mjs` 未点击这些按钮（已隐藏） |
| 26 | 系统托盘 / 应用菜单 / 全局快捷键 | Electron Menu/globalShortcut | 桌面专属 | 不适用 | shim 为空实现 | 不适用 | 桌面专属功能 |
| 27 | 自动更新 / 检查更新 | `update:*`、electron-updater | 桌面安装包 | 不适用 | `overrides.ts` 返回 idle / 无更新 | 已迁移（语义替换） | 无 UI 报错（drive 全程 0 错误） |
| 28 | 移动端壳层：抽屉目录、返回键、软键盘、安全区 | 无（桌面侧栏） | CSS/JS | 可用 | `ui-shell.ts` + `mobile.css` + `MainActivity.onBackPressed` | 已迁移·已验证（仿真） | `shell.mjs`：抽屉/导航自动收起/返回键逐级关闭 11/11 |
| 29 | 编辑器触屏保存 | 无（Ctrl+S） | 键盘 | 可用 | `#pk-save-btn` 派发 Ctrl+S | 已迁移·已验证 | `drive.mjs`、`editor.mjs` |
| 30 | 通知 / 系统对话框 | Electron Notification/dialog | 桌面 | 部分 | shim 空实现/移动面板 | 部分 | 已知问题 |
| 31 | MCP 服务调用 | `registerMCPHandlers`、child_process | 子进程 | 不可用 | `child_process` shim 有限 | 未迁移 | 已知问题 |
| 32 | 统计 / 用量 | `usage-stats`、`llm_calls` | SQLite | 可用 | 原代码 + sql.js；`mDestroyed` 引用错误已修复 | 已迁移·待真机验证 | `drive.mjs` 保存后无报错（修复前有 `mDestroyed` 异常） |
| 33 | 本地文件读写（prompts、头像、封面） | `fs:*` 通道 | `node:fs` | 可用 | VFS | 已迁移·待真机验证 | `fs:list-dir` 等已通过（修复 `opendir` 后） |
| 34 | 桌面 `safeStorage` 加密 | `safeStorage.encryptString` | 系统钥匙串 | 部分 | 本地 key + XOR 流（`pk1:`） | 部分 | 已知问题（非 Keystore） |

## 说明

- 「已迁移·待真机验证」指：在原渲染层 + 原主进程逻辑上跑通（在 Chromium 手机仿真里出现了对应页面/通道），但本次环境没有 Android 真机/模拟器（无 KVM），**不能**声称真机已通过。
- 未迁移功能全部是桌面专属（托盘、窗口控制、更新器）或依赖尚未接通的原生能力（SAF 文件选择、代理、MCP），没有为了「看起来全绿」而造假实现。
