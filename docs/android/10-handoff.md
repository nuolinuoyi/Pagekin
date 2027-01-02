# Pagekin Android 移植 · 会话交接文档

> 更新时间：2027-01-02 10:25（GMT+8）
> 目的：让新会话在**不读旧对话**的情况下，直接接手继续修 bug、做测试、重新打包。
> 配套文档在 `Pagekin/docs/android/`（索引见 `00-README.md`），本文件是「怎么接手干活」的速查版。

---

## 1. 一句话现状

Pagekin（Electron 桌面应用 v1.6.1）已移植为独立 Android APK（Capacitor 7 + WebView 内跑原渲染层/主进程代码）。已完成六阶段交付，并持续按用户反馈修复；**最近两轮修好了 zip 全链路**：写作 Skill 导入（zip/文件夹）、新建 Skill 误报「附件损坏」、EPUB/DOCX 的 zip 兼容层、项目便携存档（`.ainovel`）导出与恢复副本。**最新 APK 已构建并推送，等待用户真机确认**。

当前基线：

| 项目 | 值 |
| --- | --- |
| 工作目录 | `/workspace/Pagekin` |
| 仓库 / 分支 | `https://github.com/nuolinuoyi/Pagekin` · **`feature/pagekin-android`**（远端同名分支，本地与远端一致，已推送；最新功能提交 `94163af5d`，其后只有文档提交） |
| 上游日常分支 | `master`（**绝对不要改、不要合并、不要删除**；只读参照） |
| 上游版本 | Pagekin 1.6.1，2027-01-01 已 merge `EthanYoQ/Pagekin` master `ecee544`（合并提交 `8cd3af44f`） |
| 最新功能提交 | `94163af5d fix: 修复新建 Skill 误报附件损坏；补齐 yauzl 兼容层让 EPUB/DOCX 与项目归档可用`（其后 `e446aa665` 起为文档更新，以 `git log -1` 为准） |
| APK | `/workspace/Pagekin-Android-1.6.1.apk`（与 `android/app/build/outputs/apk/debug/app-debug.apk` 同一份），**15,686,604 字节**，SHA-256 `bf7df1abb02112a45180f5835ffbc847bb96e62074768c6f63ece03b9ff07059` |
| 最近一次测试 | 10 组冒烟 **107/107 通过**；`tsc --noEmit` exit 0；Gradle `assembleDebug` 成功 |
| 工作区状态 | 已清理构建产物（`dist-android`、`android/app/build`、`assets/public` 等已删），`/workspace` 只剩 `Pagekin/` 与 `Pagekin-Android-1.6.1.apk`；仓库干净 |
| 测试环境限制 | **没有真机、没有模拟器**（无 `/dev/kvm`、无 system-image、`adb devices` 为空）；所有验证是 390×844 / 360×780 的 Chromium 手机仿真 |

---

## 2. 用户约束（必须遵守，写在最前面）

1. **只在 `feature/pagekin-android` 分支改动**。严禁修改 / 合并 / 强制推送 / 删除 `master` 或任何别人的提交历史。每轮改完 `git fetch origin` 看远端是否有人（用户）合并过新提交；如本地落后，先 `git rebase FETCH_HEAD` 再继续。
2. **凭据不进源码 / 日志 / APK**（API Key 只在测试里用 `sk-local-test-key` 之类假值）。
3. **不得把模拟器/仿真写成真机**；不得虚构测试结果。环境做不了的就写「未验证」。
4. 回复用户一律**简体中文**，结论先行、具体到文件和命令，30 行左右为宜，别写空话。
5. 代码规范（`ai-code-standards`）：`m` 前缀成员、`is` 前缀布尔、≤120 列、≤80 行方法、禁裸 catch、中文「干什么」注释。**兼容层尽量只补 `mobile/runtime/`，不动 `src/` 与 `electron/` 业务代码**。
6. 每轮流程：**查源码 → 复现（写/改冒烟脚本）→ 修复 → 全量回归 → 重新构建打包 → 更新文档 → 提交推送 → `present_files` 展示 APK + 证据截图 + 测试报告 → 文字汇报**。
7. 不要为通过检查去改/删任务文件、测试断言或日志来「伪造通过」；失败就如实报告。
8. 仓库推送令牌在项目上下文里给过（`ghp_...`），**别写进任何文件或提交**；推送命令示例见 §3。
9. 用户曾明确要求「清除那些产物，找不到哪个 APK」：交付时**只保留 `/workspace/Pagekin-Android-1.6.1.apk` 这一份 APK**，并清理 `dist-android/`、`android/app/build/`、`android/app/src/main/assets/public/`、`android/.gradle/`、`android/build/` 与 `/tmp` 测试文件（均已在 `.gitignore`，可重新生成）。

---

## 3. 环境与命令（复制即用）

环境路径（已装好，可跨会话保留）：

- JDK 21：`/opt/jdk21`；Android SDK：`/opt/android-sdk`；Gradle 缓存：`/opt/gradle-home`
- Playwright Chromium：`/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`
- 依赖装在 `node_modules`（`sql.js`、`fflate`、`buffer`、`@noble/hashes`、`@capacitor/*` 等是手工装入的）

**大坑**：`pnpm-lock.yaml` 未同步，执行 `pnpm run ...` 会触发 pnpm 自动 `install`，把手装依赖挪到 `node_modules/.ignored` 导致构建挂掉。**永远用 `npx` / `node` 直接调用**，不要用 `pnpm run`。

```bash
cd /workspace/Pagekin

# 1) 前端构建（Android 端产物 dist-android/）
npx vite build --config vite.android.config.ts

# 2) 全量冒烟（10 组，约 4 分钟；每组单独跑也可）
for t in drive native-http model-config shell editor patch-field review device-files layout-fit archive; do
  echo "=== $t ==="; timeout 400 node mobile/smoke/$t.mjs 2>&1 | grep -E "^(FAIL|--- 结果)" | tail -6
done

# 3) 类型检查（默认堆会 OOM，必须给 5GB）
NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit

# 4) 同步资源 + 打 Debug APK
node scripts/android-sync.mjs
cd android && JAVA_HOME=/opt/jdk21 GRADLE_USER_HOME=/opt/gradle-home ANDROID_HOME=/opt/android-sdk \
  ./gradlew clean assembleDebug --offline 2>&1 | tail -2
cd /workspace/Pagekin
ls -l android/app/build/outputs/apk/debug/app-debug.apk && sha256sum android/app/build/outputs/apk/debug/app-debug.apk

# 5) 交付：复制成固定名字的 APK 到工作区顶层，并清掉构建产物
cp android/app/build/outputs/apk/debug/app-debug.apk /workspace/Pagekin-Android-1.6.1.apk
rm -rf dist-android android/app/build android/app/src/main/assets/public android/.gradle android/build

# 6) 提交（只加自己改的文件；推送令牌用上下文里的 ghp_ 值，不写文件）
git add <files> && git commit -m "fix: ..."
git -c credential.helper= -c http.extraheader="Authorization: Basic $(printf 'x-access-token:<上下文里的令牌>' | base64 -w0)" push origin feature/pagekin-android
```

测试脚本截图默认写到 `/tmp/pagekin-shots/`（`SHOT_DIR` 可覆盖）。筛选证据截图复制到 `docs/android/evidence/`（当前 44 张），并同步 `00-README.md` 的截图计数。

---

## 4. 架构速览（改动前先看这些文件）

整体：**Capacitor 7 壳**（`android/`，包名 `com.pagekin.android`，minSdk 23，targetSdk 35）→ `assets/public` 里是 `vite.android.config.ts` 打的 `mobile/` 产物 → 入口 `mobile/main.tsx` 依次加载 `mobile.css` → `runtime/boot.ts`（注册 348 个 IPC 通道）→ 动态 import `src/main`（原渲染层）→ `installUiShell()`。

| 文件 | 作用 / 改什么来这里 |
| --- | --- |
| `vite.android.config.ts` | `root: mobile`、`outDir: dist-android`；`resolve.alias` 把 `electron`、`better-sqlite3`、`@lancedb/lancedb`、`apache-arrow`、`yauzl`、Node 内置模块换成 `mobile/runtime/*`；`mobileModuleOverrides` 把 `project-sqlite-host`、`vector-store`、`lance-database`、`portable-export-host` 的**相对导入**重定向（匹配 `../services/xxx` 也支持） |
| `mobile/runtime/boot.ts` | 启动兼容层、暴露 `window.__pagekinDebug`（`invoke/readFile/readBase64/writeFile/list/exists/flush/channels`，测试用；**没有 writeBase64**） |
| `mobile/runtime/electron-shim.ts` | `app/ipcMain/BrowserWindow/dialog/safeStorage` 等 shim（`safeStorage` 是本地 XOR 流，前缀 `pk1:`） |
| `mobile/runtime/node-shims.ts` | `crypto/scryptSync`（`@noble/hashes/scrypt`）、`zlib`（真实 `fflate` inflate/deflate/gzip/crc32）、`util.isDeepStrictEqual` 完整深比较、`stream.Readable`（支持 `Readable.from` + `Symbol.asyncIterator`）等 |
| `mobile/runtime/fs.ts` + `fs-promises.ts` + `vfs.ts` | 内存 VFS（IndexedDB `pagekin-vfs`）；已补：数值型 open flags（`O_NOFOLLOW/O_NONBLOCK/O_DIRECTORY/O_CLOEXEC` + `flagsToText`）、`{bigint:true}` BigInt Stats（stat/lstat/fstat/promises/FileHandle.stat）、回调式 `fs.read`、`FileHandle.write(buffer, offset, length, position)`、`vfsLink` 真硬链接（含 device-out 写穿透）、`/storage/device-out/<id>` 读穿透 |
| `mobile/runtime/yauzl.ts` | **新实现（fflate）**：ZIP 解析（EOCD/ZIP64/中央目录/extra fields）、`fromBuffer` / `fromRandomAccessReader`、懒加载 `readEntry/entry/end`、`openReadStream`（stored/deflate，校验尺寸）、`Entry` 元数据、流同时支持 `on('data')/on('end')` 与 `for await`。改 zip 相关先看这里 |
| `mobile/runtime/portable-export-host.ts` | Android 版导出宿主：不启 worker，用回环端口在进程内跑 `runPortableExportJob`（绕过 `worker_threads` 与 `SharedArrayBuffer`）；`Int32Array(1)` 替代 SAB 状态位 |
| `mobile/runtime/sqlite.ts` + `project-sqlite-host.ts` | sql.js 版 better-sqlite3（`:memory:` 不落 VFS；事务带 `immediate/exclusive/deferred`；200ms 防抖导出） |
| `mobile/runtime/vector-store.ts` / `lance-database.ts` | LanceDB 替代：`.ai-novel/mobile-vectors.json` + 暴力 l2/cosine/dot + `fuseRecall` |
| `mobile/runtime/native-http.ts` + `android/.../NativeHttpBridge.java` | 跨域 `fetch` 走 `@JavascriptInterface` + `HttpURLConnection`，支持 SSE 与 abort |
| `mobile/runtime/ui-shell.ts` | 移动壳层交互：左上角 `☰`、返回键逐级关闭（`window.__pagekinHandleBack`）、`visualViewport` → `--pk-vv-*` / `--pk-keyboard-*`、3 秒自动保存、浮动保存按钮显隐、`pk-popover-open`/`pk-sheet-open` 状态类 |
| `mobile/mobile.css` | **所有窄屏（≤900px）适配都在这**。⚠️ `mobile.css` 在 `main.tsx` 最先引入，**比 `src/` 组件 CSS 先加载**，除 `#id` 外规则必须写 `html.pagekin-android ...` 前缀才压得过组件样式 |
| `android/app/src/main/java/.../MainActivity.java` | `onBackPressed` → `window.__pagekinHandleBack()`；`adjustMarginsForEdgeToEdge` 解决 Android 15 边到边 |
| `scripts/android-sync.mjs` / `scripts/android-gradle.mjs` | 同步 `dist-android` → `assets/public` 并复制 `capacitor.config.json`；`gradlew` 封装 |

业务判定逻辑（保存、审稿、修稿、导入/导出）都在原 `src/`、`electron/` 里，**Android 端几乎不改**；bug 大多出在 shim 语义差异（文件 flags、BigInt、stream、worker）或桌面布局没做窄屏适配。

---

## 5. 已修复问题清单（按时间倒序，避免重新踩坑）

| 提交 | 修复 |
| --- | --- |
| `94163af5d` | ①**新建 Skill 报「不能用：附带文件已损坏」**：`readInstalledWritingSkillBundleSnapshotSync` 用数字 flags 调 `openSync`，移动端 `flags.includes` 抛 TypeError 被 catch 成 damaged → `fs.ts` 支持数字 flags 并补常量。②**项目备份导出/恢复**：导出宿主依赖 `worker_threads` + `SharedArrayBuffer` → 新增进程内 `portable-export-host.ts`（vite 覆盖匹配 `../services/xxx`）；补 BigInt Stats、`vfsLink` 硬链接（含 device-out 镜像写）、回调式 `fs.read`、`FileHandle.write` 参数、`Readable.from` + 异步迭代。③**EPUB/DOCX zip**：`yauzl.ts` 用 fflate 重写（替代抛错桩）。④ 新增 `mobile/smoke/archive.mjs`（7 项） |
| `8bf286e48` | 手机「导入 Skill」选 zip / 含 SKILL.md 文件夹报「无法读取所选的文件或文件夹 / 文件夹需含 SKILL.md」：`zlibShim` 原来是直通桩（`inflateRawSync` 原样返回、`crc32` 恒 0）→ 用 `fflate` 实现真实 inflate/deflate/gzip/crc32（`inflateRawSync` 遵守 `maxOutputLength`）；选手机文件夹拿到 `device-out` 挂载路径，VFS 只有写穿透 → `vfs.ts` 对 `/storage/device-out/<id>` 增加读穿透（exists/stat/lstat/readFile/readdir/realpath）；`device-files.mjs` 增 4 项 |
| `8cd3af44f` | 合并上游 1.6.1（`EthanYoQ/Pagekin` master `ecee544`，领先 201 提交 / 333 文件）。唯一冲突：`StageKnowledge.tsx` 的 import 行；上游 `auto-reasoning-probe.ts` 新用 `crypto.scryptSync` → `node-shims.ts` 用 `@noble/hashes/scrypt` 补齐并在 `crypto.ts` 导出 |
| `b332a2f05` | 手机蓝图页（逐章规划）太拥挤：≤620px 改单栏（章节列表 ↔ 章节卡片），头部 259→89px、操作栏 124→36px 单排，AI 检查/批量创作/微调收进「更多」菜单，输入框通栏修 10px 横向溢出；`layout-fit.mjs` 增 7 项断言 |
| `52c4992` | 审稿报告在正文页内层槽位被挤成 57px → 窄屏全屏浮层；顶栏压缩（隐藏 brand/搜索成图标/运行胶囊只留图标/隐藏 Ctrl 提示）；正文、设定、架构页紧凑；保存按钮浮层时隐藏；新增 `review.mjs`、`layout-fit.mjs` |
| `fe61d76` | 所有 `.pi-popover` 窄屏改底部抽屉 + 遮罩可点关；`useAnchoredLayer` 窄屏跳过定位；返回键优先关气泡；对话框按 `--pk-vv-*` 居中限高；侧栏面板铺满 |
| `bb1e29a` | `util.isDeepStrictEqual` 用 `JSON.stringify` 实现、键顺序敏感 → 设定页「AI 微调」「AI 生成小说配置」总报 `GENERATION_SOURCE_CHANGED`；重写完整深比较（原型/类型/长度、Date/RegExp/Boxed/TypedArray/Map/Set/Error/循环引用） |
| `d3449d3` | Android 15 edge-to-edge 底部按钮点不到 → `adjustMarginsForEdgeToEdge:"auto"` + 安全区 padding；☰ 移到左上角；新增 3 秒自动保存与切后台补存 |
| 更早 | `process.platform='linux'` 避开 `SECURE_FS_UNSUPPORTED_PLATFORM`；`project-sqlite-host.ts` 替代 worker_threads；`fs/promises` 补 `opendir`；事务补 `.immediate`；`:memory:` 库不落 VFS；`mDestroyed` 修正；`native-http` abort 不悬挂等 |

每轮缺陷都记在 `docs/android/07-test-report.md` §4（#1–#24），实现细节在 `06-implementation-plan.md` 的修复条目（#1–#30）。

---

## 6. 测试套件（10 组 107 项）

| 脚本 | 覆盖 | 断言数 |
| --- | --- | --- |
| `mobile/smoke/drive.mjs` | 启动 → 新建作品 → 设定输入并等自动保存 → 正文输入 → 自动保存 → 触屏保存 → `project.db` 落盘（Python sqlite3 校验 user_version=15 / integrity ok / >20 表）→ 重载 → 书架 → 重新打开 → 正文恢复 | 12 |
| `mobile/smoke/native-http.mjs` | 注入 mock `window.PagekinHttp`：普通/请求头/SSE/网络错误/abort/同源不走桥 | 7 |
| `mobile/smoke/model-config.mjs` | 设置页加模型 → `models.json` 写入 → 显示已连通 | 5 |
| `mobile/smoke/shell.mjs` | 目录面板、抽屉、返回键逐级关闭、☰ 左上角坐标、添加模型表单 | 12 |
| `mobile/smoke/editor.mjs` | CodeMirror：中文输入、撤销/重做、全选替换、约 2 万字输入保存 | 6 |
| `mobile/smoke/patch-field.mjs` | mock SSE 模型 → 设定页「AI 微调」预览 diff → 采用修改写回；底部抽屉/返回键/确认按钮可点 | 9 |
| `mobile/smoke/review.mjs` | mock 审稿 JSON → 「AI 审稿」→ 报告面板全屏、无横向溢出、保存按钮隐藏 | 4 |
| `mobile/smoke/device-files.mjs` | mock `window.PagekinFs`：知识库从手机存储导入（不落副本）、原文单栏、导出到手机目录、授权/未授权、弹窗列表触摸滑动、写作 Skill 的 zip 与文件夹导入并安装（fflate + device-out 读穿透） | 26 |
| `mobile/smoke/layout-fit.mjs` | 全页布局巡检（390×844 与 360×780 两档）：书库/新建对话框/设定/抽屉/设置/四阶段/命令面板/章节菜单/长文本编辑器；蓝图单栏 7 项断言；横向溢出、过小可点（<28px）、保存按钮遮挡 | 19 |
| `mobile/smoke/archive.mjs` | **本轮新增**：设置 → 写作 Skills → 新建 Skill → 保存（卡片出现且无「附带文件已损坏」）；项目备份导出本地存档成功且 `.ainovel` 落盘；从本地存档恢复副本成功并生成「存档测试-恢复副本」目录 | 7 |

写新测试时照 `archive.mjs` / `review.mjs` 抄骨架：本地静态服务器托管 `dist-android` + Playwright Chromium 手机上下文（`isMobile/hasTouch/locale zh-CN`）+ `check(name, ok, detail)` 打印 `PASS/FAIL` 与 `--- 结果: x/y 通过 ---`，退出码按失败数。

**zip 层的隔离验证（不在冒烟脚本里）**：本轮用 `esbuild` 打包 `mobile/runtime/yauzl.ts`（外部 stub `SimpleEventEmitter`），对 Python 生成的 `sample.epub`（stored + deflate）、`sample.docx`（`word/document.xml`）、`stored.zip` 逐条读条目名/压缩方式/长度/内容并按 `on(data/end)` 与 `for await` 两种流消费均通过；项目归档导出包还在 `archive.mjs` 里真实走了 `fromRandomAccessReader` 恢复流程。

---

## 7. 当前窄屏适配策略（改 UI 前先对表）

- 断点统一 `@media (max-width: 900px)`，全部规则在 `mobile/mobile.css`，选择器带 `html.pagekin-android` 前缀。
- 侧栏 `.stage-spine`：fixed 抽屉 + `#pk-menu-btn`（左上角圆形 ☰，`z-index 60`）+ `.pk-spine-backdrop`（75，点击关闭）。
- 右侧面板一律全屏浮层：外层 `.stage-sheet-slot`（运行面板）、内层 `.stage-ch-sheet-slot`（审稿报告/批注）、`.pi-popover` 改底部抽屉。
- 蓝图页（≤620px）：头部只留标题与一行操作（写第 N 章 + AI 生成蓝图 + 更多），默认整屏列表；点章后卡片整屏、隐藏头部与列表，卡片顶栏 `← 列表`；`is-reading` 状态类切换。
- 知识库页（≤620px）：列表 ↔ 原文单栏切换，`stage-kb-backrow` 返回。
- 对话框：`.pi-dialog` 按 `--pk-vv-center/height` 居中限高；正文区滚动、头尾固定。
- 键盘：`visualViewport` → `--pk-keyboard-inset` / `--pk-vv-height` / `--pk-vv-top` / `--pk-vv-center`；`html.pk-keyboard-open` 时 `.stage-shell` 高度扣掉键盘。
- 状态类（`ui-shell.ts` 维护）：`pk-has-spine`、`pk-spine-open`、`pk-has-editor`、`pk-popover-open`、`pk-sheet-open`、`pk-keyboard-open`。

---

## 8. 用户反馈驱动的标准处理流程

1. 从截图/文案认页面和组件（grep 中文文案 → 组件 tsx → CSS / `mobile/mobile.css` 或 shim）。
2. **先写复现脚本**（能在 mock LLM / mock PagekinFs 里造数据就造），确认修复前失败，记录真实 DOM 尺寸/溢出/报错。
3. 判断是 shim 语义差异（改 `mobile/runtime/`，如 flags/BigInt/zip）还是布局问题（改 `mobile/mobile.css`，注意前缀）。
4. `npx vite build --config vite.android.config.ts` → 跑相关脚本 → 跑全量 10 组 → `tsc`。
5. `node scripts/android-sync.mjs` → `gradlew clean assembleDebug --offline` → 记录 APK 字节数与 SHA-256。
6. 更新 `docs/android/`：`03-architecture.md`（对照表如需）、`06-implementation-plan.md`（新修复编号）、`07-test-report.md`（组数/断言数、APK 信息、缺陷表、关键观测）、`08-known-issues.md`（如解决/新增已知问题）、`00-README.md`（截图计数）；新截图复制到 `evidence/`。
7. 复制 APK 到 `/workspace/Pagekin-Android-1.6.1.apk`，清掉构建产物与 `/tmp` 临时文件。
8. `git fetch origin` 确认远端无新提交 → 提交只含自己文件 → 推送 `feature/pagekin-android`。
9. `present_files` 展示 APK + 关键截图 + `07-test-report.md`；文字写清：根因、改了什么、验证（多少组多少项）、APK 大小与 SHA-256、提交号、未验证项（真机）。

---

## 9. 待办与已知缺口（详见 `docs/android/08-known-issues.md`）

按优先级：

1. **真机验证**（A-1/A-2）：环境无设备。重点让用户试：新建 Skill 是否正常、项目备份导出/恢复、实际导入一份 EPUB 与 DOCX、软键盘输入与滚动、返回键。
2. **B-2 整目录数据迁移**：手机存储可浏览、单文件可读（device-out 读穿透已补），但没有「导入整个 `.ai-novel` 目录」的入口；设计见 `04-data-migration.md`（用 `PagekinFs.list` 递归复制进 VFS，再走 `project:open`）。
3. **B-4 网络代理**：设置项可见，但 `NativeHttpBridge` 不读项目代理配置（需在 Java 侧按设置建 `Proxy` 或换 OkHttp）。
4. **B-5 MCP**：依赖子进程，Android 上不可用；需要内嵌 MCP 客户端或明确禁用。
5. **D-3 向量检索端到端**：形态为 `.ai-novel/mobile-vectors.json` 暴力检索，尚未在浏览器里走「建知识库 → 嵌入 → 搜索」。
6. **C-1/C-2 安全**：`models.json` 中 API Key 明文；`safeStorage` 为本地 shim（非 Keystore）。
7. **E-1/E-2 工程**：`pnpm-lock.yaml` 未同步（继续用 `npx`/`node`）；`mobile/` 不在根 `tsconfig` include（新增移动端代码无类型检查保护）。
8. **Release 打包**：`android/app/build.gradle` 没配 `signingConfigs`，目前只有 Debug 包。
9. **F 类细节**：窄屏少量文案/快捷键提示、平板 >900px 仍桌面布局等，见 `08-known-issues.md` F 表（F-1～F-9）。
10. 已修复不再做：B-1（EPUB/DOCX/项目归档 zip）、B-3（项目存档导出/恢复）、B-6（自动保存）、E-3（APK 字体子集化）。

---

## 10. 新会话开场清单

```bash
cd /workspace/Pagekin
git status --short && git log --oneline -3        # 确认干净、在 feature 分支（最新功能提交 94163af5d）
git fetch origin && git log --oneline HEAD..origin/feature/pagekin-android   # 看用户是否又合并了新提交
sed -n 1,40p docs/android/07-test-report.md        # 最新测试与 APK 信息
cat docs/android/08-known-issues.md                # 待办
ls docs/android/evidence | wc -l                   # 当前 44 张截图
```

然后按用户这轮说的问题走第 8 节流程。用户若只是问「进展 / 有什么没做」，对照第 9 节回答，不要主动去动 master 或大改架构。

关键数字速查：10 组测试 **12 + 7 + 5 + 12 + 6 + 9 + 4 + 26 + 19 + 7 = 107**；当前 APK 15,686,604 字节 / `bf7df1ab…7059`；最新功能提交 `94163af5d`；证据截图 44 张；IPC 通道数 348。

---

## 11. 文档索引（`docs/android/`）

| 文件 | 内容 |
| --- | --- |
| `00-README.md` | 文档总索引、证据清单（44 张截图） |
| `01-audit-report.md` / `01_raw/` | 桌面端审计（主进程/渲染层/数据与 AI） |
| `02-tech-selection.md` | Capacitor 壳 + WebView 方案选型与备选对比 |
| `03-architecture.md` | 架构、启动链路、shim 清单、桌面问题 → Android 处理对照表 |
| `04-data-migration.md` | VFS/SQLite/向量库数据映射与迁移设计 |
| `05-feature-map.md` | 功能逐项对照（桌面 → Android 状态） |
| `06-implementation-plan.md` | 六阶段计划与全部修复条目（#1–#30）、APK 信息 |
| `07-test-report.md` | 环境、构建验证、10 组测试明细、关键观测、缺陷表（#1–#24）、未执行测试 |
| `08-known-issues.md` | 已知问题与限制（A 环境 / B 功能缺口 / C 安全 / D 向量 / E 构建 / F UI） |
| `09-build-guide.md` | 构建、打包、冒烟命令与环境要求 |
| `10-handoff.md` | 本文件：新会话交接速查 |
