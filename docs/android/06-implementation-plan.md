# 实施计划与阶段进展

- 工作分支：`feature/pagekin-android`（仅此分支有改动；`master` 未修改、未合并）
- 基线：`a9519dd`（Pagekin 1.6.1）；2027-01-01 合并上游 master `ecee544`（1.6.1 最新）
- 更新状态：阶段 5（测试与修复）进行中

## 阶段 1：源码审计（完成）

| 项目 | 产出 |
| --- | --- |
| Electron 主进程审计 | [`_raw/electron-audit.md`](_raw/electron-audit.md)（248 行） |
| 渲染层审计 | [`_raw/renderer-audit.md`](_raw/renderer-audit.md)（294 行） |
| 数据层与 AI 接入审计 | [`_raw/data-ai-audit.md`](_raw/data-ai-audit.md)（422 行） |
| 汇总 | [`01-audit-report.md`](01-audit-report.md) |

## 阶段 2：安卓架构设计（完成）

| 交付物 | 位置 |
| --- | --- |
| 架构文档 | [`03-architecture.md`](03-architecture.md) |
| 技术选型对比 | [`02-tech-selection.md`](02-tech-selection.md) |
| 功能映射表（持续更新） | [`05-feature-map.md`](05-feature-map.md) |
| 数据迁移设计 | [`04-data-migration.md`](04-data-migration.md) |

## 阶段 3：基础工程与 UI/UX 改造（基本完成）

- 新建 `mobile/`（Electron 替代运行时：VFS、fs、sql.js、electron shim、node 内置模块 shim、boot、原生 HTTP 客户端、目录选择器、移动壳层）。
- 新建 `android/`（Capacitor 7 工程、Manifest、MainActivity、NativeHttpBridge、图标与启动图）。
- 新建 `vite.android.config.ts`（独立构建配置：`root: mobile`、`outDir: dist-android`、按裸模块名外置并 alias 到 runtime shim）。
- `mobile/mobile.css`：安全区、抽屉、`.stage-sheet-slot` 全宽、对话框 max-width、CodeMirror 字号、软键盘同步。
- 已实现移动壳层交互：左下角目录按钮、抽屉点击导航后自动收起、返回键逐级关闭、`#pk-save-btn` 触屏保存。

## 阶段 4：业务功能迁移（进行中）

- 已跑通：书房 → 新建作品（底部目录面板）→ 设定页 → 正文 → CodeMirror 编辑（中文输入）→ 触屏保存 → 刷新重载（VFS/IndexedDB 持久化）→ 重新打开作品恢复正文。
- 已跑通：设置 → AI 模型 → 添加模型表单（协议、Base URL、API Key、模型名）→ 保存到 `models.json`。
- 未完成：SAF 导入/导出、zip（yauzl）、代理、MCP、完整审稿/蓝图/知识库/向量检索端到端验证（详见功能映射表与已知问题）。

## 阶段 5：测试与修复（进行中）

已修复的阻断缺陷（按发现顺序）：

1. `fs.openSync` 标志判断错误导致 `EEXIST journal.json.<uuid>.tmp` → 重写标志解析。
2. `path.win32.join` 未定义 → 补 `posix`/`win32` 自引用。
3. `fs.realpathSync.native` 缺失 → 用 `Object.assign` 挂 `native`。
4. `SECURE_FS_UNSUPPORTED_PLATFORM` → 将 `process.platform` 设为 `linux`，走上游既有 Linux 分支。
5. `WORKER_THREADS_NOT_SUPPORTED_ON_ANDROID` → 新增 `project-sqlite-host.ts` 进程内执行。
6. 目录选择面板被底层对话框的 pointerdown 关掉 → 捕获阶段 `stopPropagation` + z-index 修正。
7. 抽屉导航后不自动收起挡住内容 → `installSpineAutoClose()`。
8. `WebContentsShim.send` 误用裸 `mDestroyed` → 改为 `this.mDestroyed`。
9. `better-sqlite3` 的 `transaction().immediate` 缺失 → 事务函数补 `immediate/exclusive/deferred`。
10. `fs/promises` 命名空间缺 `opendir` → 导致 `listLinuxDirectory` 抛错（被兜底成 `SECURE_FS_OPEN_FAILED`）→ 补导出。
11. `fsp.opendir` 返回的条目不可用于 `for await` 的场景 → 已确认 `DirHandleLike` 可异步迭代。
12. `:memory:` 数据库被写入 VFS 并在下一次打开时复用 → 内存库不再持久化。
13. 原生桥 abort 时 Promise 悬挂 → 补 `AbortError` 拒绝/流错误。
14. 底部“保存 / 下一步”按钮被系统手势导航区吃掉（点了触发返回）→ `adjustMarginsForEdgeToEdge: "auto"` + `.stage-shell` 底部内边距。
15. 左下角悬浮 ☰ 遮住底部操作栏 → 移到左上角，顶栏预留左边距。
16. 手机无 Ctrl+S、设定页无法自动保存 → 每 3 秒自动保存（编辑器派发 Ctrl+S，其它页面点“保存”按钮），切后台也会保存；IME 组合输入与弹窗打开时跳过。
17. 「AI 微调」/「AI 生成小说配置」报「没有保存，期间设定、蓝图或前文改过」→ `util.isDeepStrictEqual` 原先用 `JSON.stringify` 比较（键顺序敏感），与 Node 语义不一致；重写为完整深严格比较（忽略键顺序）。
18. 「AI 微调」预览的「采用修改」按钮在折叠线以下点不到 → 窄屏所有 `.pi-popover` 改为底部抽屉（贴底、遮罩、不超出可见区）；操作栏吸底常驻；锚点计算在窄屏改用 `visualViewport` 并跳过抽屉定位；`--pk-vv-*` 变量让对话框/抽屉/提示条跟随键盘收缩；返回键优先关闭气泡/菜单（向顶层浮层派发 Esc）；对话框、侧栏面板、菜单、提示条补安全区与 44px 触控高度。
19. 「AI 审稿」的审稿报告面板在手机上把正文挤成窄条、面板右侧被裁掉 → 正文页 `.stage-ch-sheet-slot` 在窄屏改为全屏浮层（`:empty` 不拦截点击），批注面板同样铺满；审稿报告全宽可读、底栏可见。
20. 顶栏拥挤（作品名被截成「镜…」）、正文/设定/架构页留白过大、浮动保存按钮压住审稿报告 → 顶栏隐藏重复品牌标、搜索收成图标、运行胶囊只留图标；页面标题降一档、去掉正文页桌面留白；浮层打开时隐藏保存按钮并把提示条上移；架构页操作按钮可换行；新增 390 与 360 两档布局巡检脚本。
21. 文件选择器只能看到 `/storage/projects`，无法访问手机上的其他路径，无法导入手机里的文档、也无法把导出文件写到手机目录 → 新增原生文件桥 `NativeFsBridge`（`PagekinFs`，需 `MANAGE_EXTERNAL_STORAGE`/旧版存储权限）+ `device-fs.ts`/`device-out.ts`；选择面板支持文件选择/多选、文件名输入（保存）、授权提示；导出目录挂载为 `/storage/device-out/<名字>` 并在 VFS 写入时同步落盘真实存储；新增 `device-files.mjs` 冒烟。
22. 选择器默认还是应用目录、导入的文档会在应用内 `/storage/imports/` 留副本（删掉资料后副本还在）→ 选择器默认手机存储并去掉「应用目录」入口；覆盖 `dialog:select-knowledge-files` 与 `fs:grant-read-file`，手机文件直接用 `PagekinFs` 读出、不再复制；启动时清理 `/storage/imports`。
23. 包体 64.9 MB（字体 92 MB）与设置里的字体选项 → 全部字体子集化（GB2312 汉字 + 标点 + 拉丁 + 假名）并转 woff2，`public/fonts` 92 MB → 8.2 MB，APK → 15.6 MB；删除设置里的「界面字体 / 写作字体」两项（固定默认字体）。
24. 手机知识库页左右两栏挤压（原文每行只剩 4 个字）→ 620px 以下改为单栏：先看资料列表 + 查找，点开资料后原文区整屏显示，带「返回资料列表」；命令面板隐藏键盘快捷键提示。
25. 手机选择器「选择项目保存位置」能点不能滑 → Radix Dialog 的滚动锁拦了弹窗外的 `touchmove`，遮罩的 `touchstart` 又截断了冒泡；`dir-picker.ts` 在遮罩捕获阶段自行处理拖拽滚动 + 松手惯性，并在 `device-files.mjs` 加触摸上滑回归。
26. 「生成故事架构」第 2 步（角色名单）报「模型返回了无法直接使用的格式 / 生成的 角色名单无效」→ 内建「角色图谱」提示词模板（`builtin-prompt-templates.ts` 中文版、`prompt-language.ts` 英文版）还留着旧的两段式前约定（「顶层必须包含 schemaVersion:1 与 entries:[...]」），而运行时清单合同要求 `{"slots":[...]}` 且禁止多余顶层键；模型按模板输出合法但形如 `{schemaVersion, entries}` 的 JSON，被 `decodeCharacterIdentityManifest` 拒绝。已删除模板里的旧结构约定，改为「结构以随步骤追加的不可变合同为准」；同步更新 `prompt-local-qwen-contract.test.ts` 断言并新增模板不得再出现 `schemaVersion`/`entries` 的信封回归；排查其余模板（蓝图 / 审稿 / 角色状态更新 / 全局配置）与运行时合同一致，无同类冲突。
27. 手机蓝图页「太拥挤」：装饰大字 `iii` + 大标题 + 5 个按钮换三排占去 259px，下面章节列表只分到 40% 高度（200px）与卡片各半截滚动 → 620px 以下重排：顶部压成一行（隐藏装饰字，小标题与「逐章规划」同行）、操作栏单排（写第 N 章 + AI 生成蓝图 + 更多，「AI 检查」「批量创作」收进「更多」菜单，隐藏说明文案）；正文改单栏——先看章节列表（整屏高度），点开一章后卡片整屏铺开、隐藏头部与列表，卡片顶栏带「← 列表」；「按指令微调本章」收进卡片更多菜单；输入框改为通栏、加大点按高度，修复 `.stage-bp-ctl` 负边距造成的 10px 横向溢出；`layout-fit.mjs` 增加 7 项蓝图布局断言。
28. 跟上游 1.6.1：上游 `master` 从 `a9519dd` 走到 `ecee544`（201 个提交、333 个文件，含导入/定稿/知识库/批量定稿/模型探测/架构与蓝图对话框按轮选模型等）→ 把 `upstream/master` merge 进 `feature/pagekin-android`（不改 master、不 rebase 已推提交）；唯一文本冲突在 `StageKnowledge.tsx` 的 import 行（双方各加图标与 `failureText`，合并即可），`package.json` 自动合并保留 android 脚本；上游 `auto-reasoning-probe.ts` 新用 `node:crypto` 的 `scryptSync`，在 `mobile/runtime/node-shims.ts` 用 `@noble/hashes/scrypt` 补上（默认 N=16384/r=8/p=1/maxmem=32MB，与 Node 默认一致）并在 `mobile/runtime/crypto.ts` 导出，否则安卓构建报 `MISSING_EXPORT scryptSync`。合并后 `tsc`、9 组手机冒烟 96 项、相关 vitest 92 项全部通过，APK 重新 clean 打包。
29. 手机「导入 Skill」选手机上的 zip 或含 SKILL.md 的文件夹报「无法读取所选的文件或文件夹 / 文件夹需含 SKILL.md」→ 两个根因：(1) `mobile/runtime/node-shims.ts` 的 `zlibShim` 是直通桩（`inflateRawSync` 原样返回、`crc32` 恒为 0），`safe-zip-reader` 的 CRC/长度校验必然失败 → 用 `fflate` 实现真实 inflate/deflate/gzip/crc32（`inflateRawSync` 支持 `maxOutputLength` 上限）；(2) 选手机文件夹时返回的是 `device-out` 导出挂载路径，VFS 只做写穿透、读不到真实目录内容 → `vfs.ts` 对 `/storage/device-out/<id>` 增加读穿透：`exists/stat/lstat/readFile/readdir/realpath` 在 VFS 缺失时回退 `PagekinFs`。`device-files.mjs` 增加 4 项验证（Skill zip 读取+安装、Skill 文件夹读取+安装）。
30. 新建写作 Skill 保存后卡片报「不能用：附带文件已损坏」，以及项目便携存档（`.ainovel`）导出/恢复失败、EPUB/DOCX zip 仍不可读 → (1) `mobile/runtime/fs.ts` 的 `openSync` 只接受字符串 flags，上游用数字标志（`O_RDONLY|O_NOFOLLOW|O_NONBLOCK`）时 `flags.includes` 抛 TypeError，被 `readInstalledWritingSkillBundleSnapshotSync` 捕获当成交付文件损坏；补 `O_NONBLOCK/O_DIRECTORY/O_NOFOLLOW/O_CLOEXEC` 常量并在 `openSync` 用 `flagsToText` 转换；同时支持 `{bigint:true}` 的 BigInt Stats（`statSync/lstatSync/fstatSync/promises/FileHandle.stat`）、真硬链接 `vfsLink`（含 `device-out` 写穿透）、回调式 `fs.read`、`FileHandle.write(buffer, offset, length, position)`；(2) `mobile/runtime/yauzl.ts` 用 `fflate` 重写：解析 EOCD/中央目录（含 ZIP64、extra fields）、`fromBuffer` / `fromRandomAccessReader`、懒加载 entry 事件、`openReadStream` 解压（stored/deflate）并提供 `on('data')` 与 `for await`；`node-shims.ts` 的 `Readable` 补 `Readable.from` 与 `Symbol.asyncIterator`；(3) `portable-export-host` 在 Android 不可用（`worker_threads` 不可用、`SharedArrayBuffer` 未定义），新增 `mobile/runtime/portable-export-host.ts` 用回环端口在进程内跑 `runPortableExportJob`，`vite.android.config.ts` 的模块覆盖匹配 `../services/xxx` 并映射该模块；(4) 新增 `mobile/smoke/archive.mjs`（7 项）：新建 Skill 不再损坏、导出本地存档成功并落盘、从本地存档恢复副本成功并生成新目录。

未解决的阻塞：无（当前测试脚本全部通过；但受环境限制，无真机/模拟器验证）。

> 环境备注：本沙箱 `pnpm run` 在锁文件未同步时会触发自动 `pnpm install`（把手工装入的依赖移到 `node_modules/.ignored`），因此 Android 构建/测试脚本请用 `npx` / `node` 直接调用（见构建说明）；依赖已恢复，后续未再使用 `pnpm run`。

## 阶段 6：验收与交付（已产出，待真机复核）

已交付：

- 调试 APK：`android/app/build/outputs/apk/debug/app-debug.apk`，**15,686,604 字节**，SHA-256 `bf7df1abb02112a45180f5835ffbc847bb96e62074768c6f63ece03b9ff07059`（构建命令见 [`09-build-guide.md`](09-build-guide.md)；APK 为构建产物，未提交进仓库）。
- 文档：`00-README.md`（索引）、`01` 审计、`02` 选型、`03` 架构、`04` 数据迁移、`05` 功能映射、`06` 本文件、`07` 测试报告、`08` 已知问题、`09` 构建说明。
- 测试证据：`docs/android/evidence/`（38 张截图）+ `07-test-report.md` 中的断言结果。

待完成 / 需人工确认：

- 真机安装与冒烟（解锁 A-1 等已知问题验证）。
- 是否接受当前已知缺口（SAF 导入导出、代理、MCP、向量检索未验证、Key 明文）；如不接受，按 `08-known-issues.md` 的「后续方向」排期。
- 合并前在有网络的环境更新 `pnpm-lock.yaml`（E-1）。
- Release 签名与商店发布配置（当前只有 Debug 包）。
