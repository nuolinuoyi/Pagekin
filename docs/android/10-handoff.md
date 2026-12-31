# Pagekin Android 移植 · 会话交接文档

> 更新时间：2026-12-31 20:10（GMT+8）
> 目的：让新会话在**不读旧对话**的情况下，直接接手继续修 bug、做测试、重新打包。
> 配套文档在 `Pagekin/docs/android/`（索引见 `00-README.md`），本文件是「怎么接手干活」的速查版。

---

## 1. 一句话现状

Pagekin（Electron 桌面应用 v1.6.1）已移植为独立 Android APK（Capacitor 7 + WebView 内跑原渲染层/主进程代码）。已完成六阶段交付，并按真机截图反馈修复了 4 轮问题（底部按钮遮挡、☰ 位置、自动保存、`AI 微调` 误报、气泡点不到、审稿报告被裁切等）。**最新 APK 已构建并推送，等待用户真机确认**。

当前基线：

| 项目 | 值 |
| --- | --- |
| 工作目录 | `/workspace/Pagekin` |
| 仓库 / 分支 | `https://github.com/nuolinuoyi/Pagekin` · **`feature/pagekin-android`**（远端同名分支，HEAD `52c4992`） |
| 上游日常分支 | `master`（**绝对不要改、不要合并、不要删除**；只读参照） |
| 最新提交 | `52c4992 fix: 审稿报告等正文侧页在手机全宽显示，压缩顶栏与页面排版并新增布局巡检` |
| 远端已有提交 | `fe61d76`（上一轮 UI 抽屉修复）、`bb1e29a`（`isDeepStrictEqual` 修复）… 均已在远端 |
| APK | `android/app/build/outputs/apk/debug/app-debug.apk`，**65,416,233 字节**，SHA-256 `6302ad24bc08aecf5f48e73598c825b9e85d3a72f813de7f7a5e6b62114f6c75`（构建产物，未入 git） |
| 最近一次测试 | 8 组冒烟 **67/67 通过**；`tsc --noEmit` exit 0；Gradle `assembleDebug` 成功 |
| 测试环境限制 | **没有真机、没有模拟器**（无 `/dev/kvm`、无 system-image、`adb devices` 为空）；所有验证是 390×844 / 360×780 的 Chromium 手机仿真 |

---

## 2. 用户约束（必须遵守，写在最前面）

1. **只在 `feature/pagekin-android` 分支改动**。严禁修改 / 合并 / 强制推送 / 删除 `master` 或任何别人的提交历史。每轮改完 `git fetch origin` 看远端是否有人（用户）合并过新提交；如本地落后，先 `git rebase FETCH_HEAD` 再继续。
2. **凭据不进源码 / 日志 / APK**（API Key 只在测试里用 `sk-local-test-key` 之类假值）。
3. **不得把模拟器/仿真写成真机**；不得虚构测试结果。环境做不了的就写「未验证」。
4. 回复用户一律**简体中文**，结论先行、具体到文件和命令，30 行左右为宜，别写空话。
5. 修复用 `ai-code-standards` 规范（`m` 前缀成员、`is` 前缀布尔、≤120 列、≤80 行方法、禁裸 catch、中文「干什么」注释）。**兼容层 shim 尽量只补 `mobile/runtime/`，不动 `src/` 与 `electron/` 业务代码**（上一轮唯一例外是 `src/components/ui/use-anchored-layer.ts` 的窄屏分支，已提交）。
6. 每轮流程：**查源码 → 复现（写/改冒烟脚本）→ 修复 → 全量回归 → 重新构建打包 → 更新文档 → 提交推送 → `present_files` 展示 APK + 证据截图 + 测试报告 → 文字汇报**。
7. 不要为通过检查去改/删任务文件、测试断言或日志来「伪造通过」；失败就如实报告。
8. 仓库访问令牌在项目上下文里给过（`ghp_...`），别写进任何文件或提交。

---

## 3. 环境与命令（复制即用）

环境路径（已装好，可跨会话保留）：

- JDK 21：`/opt/jdk21`；Android SDK：`/opt/android-sdk`；Gradle 缓存：`/opt/gradle-home`
- Playwright Chromium：`/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`
- 依赖装在 `node_modules`（`sql.js`、`fflate`、`buffer`、`@noble/hashes`、`@capacitor/*` 是手工装入的）

**大坑**：`pnpm-lock.yaml` 未同步，执行 `pnpm run ...` 会触发 pnpm 自动 `install`，把手装依赖挪到 `node_modules/.ignored` 导致构建挂掉。**永远用 `npx` / `node` 直接调用**，不要用 `pnpm run`。

```bash
cd /workspace/Pagekin

# 1) 前端构建（Android 端产物 dist-android/）
npx vite build --config vite.android.config.ts

# 2) 同步资源到 Capacitor（含 capacitor.config.json → android/app/src/main/assets/）
node scripts/android-sync.mjs

# 3) 打 Debug APK（在 android/ 下；或在仓库根用 node scripts/android-gradle.mjs assembleDebug）
cd android && JAVA_HOME=/opt/jdk21 GRADLE_USER_HOME=/opt/gradle-home ANDROID_HOME=/opt/android-sdk \
  ./gradlew assembleDebug --offline 2>&1 | tail -6
cd /workspace/Pagekin

# 4) 跑测试（每个 15–40 秒；改完 UI 至少跑 shell/editor/patch-field/review/layout-fit）
for t in drive native-http model-config shell editor patch-field review layout-fit; do
  echo "=== $t ==="; node mobile/smoke/$t.mjs 2>&1 | grep -E "^(PASS|FAIL|--- 结果)" | tail -16
done

# 5) 类型检查（默认堆会 OOM，必须给 5GB）
NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit

# 6) 看 APK 信息和哈希
ls -l android/app/build/outputs/apk/debug/app-debug.apk && sha256sum android/app/build/outputs/apk/debug/app-debug.apk

# 7) 提交（只加自己改的文件）
git add <files> && git commit -m "fix: ..." && git push origin feature/pagekin-android
```

测试脚本截图默认写到 `/tmp/pagekin-shots/`（`SHOT_DIR` 可覆盖）。筛选证据截图复制到 `docs/android/evidence/`。

---

## 4. 架构速览（改动前先看这 10 个文件）

整体：**Capacitor 7 壳**（`android/`，包名 `com.pagekin.android`，minSdk 23，targetSdk 35）→ `assets/public` 里是 `vite.android.config.ts` 打的 `mobile/` 产物 → 入口 `mobile/main.tsx` 依次加载 `mobile.css` → `runtime/boot.ts`（注册 348 个 IPC 通道）→ 动态 import `src/main`（原渲染层）→ `installUiShell()`。

| 文件 | 作用 / 改什么来这里 |
| --- | --- |
| `vite.android.config.ts` | `root: mobile`、`outDir: dist-android`；`resolve.alias` 把 `electron`、`better-sqlite3`、`@lancedb/lancedb`、`apache-arrow`、`yauzl`、Node 内置模块换成 `mobile/runtime/*`；`project-sqlite-host`、`vector-store`、`lance-database` 相对导入重定向 |
| `mobile/runtime/boot.ts` | 启动兼容层、暴露 `window.__pagekinDebug`（`invoke/readFile/readBase64/writeFile/list/exists/flush/channels`，测试用） |
| `mobile/runtime/electron-shim.ts` | `app/ipcMain/BrowserWindow/dialog/safeStorage` 等 shim（`safeStorage` 是本地 XOR 流，前缀 `pk1:`；`WebContentsShim` 用 `this.mDestroyed`） |
| `mobile/runtime/node-shims.ts` | `crypto/os/util/zlib/worker_threads/http/stream` 等；**`util.isDeepStrictEqual` 是完整深严格比较（忽略键顺序）**，别改回 `JSON.stringify` 比较 |
| `mobile/runtime/sqlite.ts` + `fs.ts` + `path.ts` + `fs-promises.ts` + `project-sqlite-host.ts` | sql.js 版 better-sqlite3（`:memory:` 不落 VFS；事务带 `immediate/exclusive/deferred`；200ms 防抖导出）+ 内存 VFS（IndexedDB `pagekin-vfs`） |
| `mobile/runtime/vector-store.ts` / `lance-database.ts` | LanceDB 替代：`.ai-novel/mobile-vectors.json` + 暴力 l2/cosine/dot + `fuseRecall` |
| `mobile/runtime/native-http.ts` + `android/.../NativeHttpBridge.java` | 跨域 `fetch` 走 `@JavascriptInterface` + `HttpURLConnection`，分块 base64 事件拼回 `ReadableStream`/`Response`，支持 SSE 与 abort（`AbortError`） |
| `mobile/runtime/ui-shell.ts` | **移动壳层交互**：左上角 `☰` 圆钮（抽屉）、返回键逐级关闭（`window.__pagekinHandleBack`：picker → 抽屉 → 顶层浮层派发 Esc）、`visualViewport` 同步 `--pk-vv-height/top/center`/`--pk-keyboard-inset`、每 3 秒自动保存（编辑器派发 Ctrl+S，其它页面点「保存」）、浮动保存按钮 `#pk-save-btn` 的显隐（**有编辑器且无浮层才显示**）、`pk-popover-open`/`pk-sheet-open` 状态类 |
| `mobile/mobile.css` | **所有窄屏（≤900px）适配都在这**。⚠️ 该文件在 `mobile/main.tsx` 里最先引入，**比 `src/` 里的组件 CSS 先加载**，所以除 `#id` 外，规则必须写 `html.pagekin-android ...` 前缀才能在同等优先级下胜出（之前忘加前缀导致顶栏压缩、页面留白规则没生效，务必注意） |
| `android/app/src/main/java/.../MainActivity.java` | `onBackPressed` → `window.__pagekinHandleBack()`；`adjustMarginsForEdgeToEdge`（`capacitor.config.json`）解决 Android 15 边到边 |
| `scripts/android-sync.mjs` / `scripts/android-gradle.mjs` | 同步 `dist-android` → `assets/public` 并复制 `capacitor.config.json`；`gradlew` 封装（默认设好 JDK/GRADLE_HOME/SDK） |

业务判定逻辑（如保存、审稿、修稿）都在原 `src/`、`electron/` 里，**Android 端几乎不改**；bug 大多出在 shim 语义差异或桌面布局没做窄屏适配。

---

## 5. 已修复问题清单（按时间倒序，避免重新踩坑）

| 提交 | 修复 |
| --- | --- |
| `52c4992` | ①「AI 审稿」的审稿报告渲染在正文页内层 `.stage-ch-sheet-slot`（桌面右侧 380px 栏），窄屏未浮层化 → 正文被挤成 57px、报告右侧被裁。修复：窄屏把它改成 `position:absolute; inset:0` 全屏浮层（`:empty` 隐藏避免拦截点击），`.pi-sheet` / 批注面板宽 100%。②顶栏压缩：隐藏 `.stage-brand`、搜索收成 34px 图标（`.stage-topbar-center` 设固定宽，否则 `container-type:inline-size` 宽度变 0）、运行胶囊只留图标（`font-size:0` 连裸文本也隐藏）、隐藏菜单与正文页的 `Ctrl+…` 提示。③页面紧凑：正文 `.stage-ch-scroll` 8px、`.stage-ch-page` 20/16px、标题 26px；设定页标题 26px/内边距 20/16；架构 `.arch-title` 26px、`.arch-header-actions` 换行等分。④保存按钮在任意浮层打开时隐藏；`pk-sheet-open` 时提示条移到顶栏下方（`top: safe-top+52px`）。⑤新增 `mobile/smoke/review.mjs`、`layout-fit.mjs` 并接入 `test:android` |
| `fe61d76` | ①所有 `.pi-popover` 在窄屏改底部抽屉（贴底、8px 边距、最大高 `min(vv-16px,76dvh)`、内容滚动），暗色遮罩可点关闭；`.stage-field-patch-actions` sticky 吸底，确认按钮永远可见可点。②`useAnchoredLayer` 窄屏跳过定位并用 `visualViewport` 尺寸；键盘/旋转不误关。③返回键优先关闭气泡/菜单（向上层派发 Esc）。④对话框按 `--pk-vv-*` 居中限高、标题/按钮固定、正文滚动；侧栏面板铺满；提示条、命令面板、菜单补安全区与 44px 高度 |
| `bb1e29a` | `util.isDeepStrictEqual` 用 `JSON.stringify` 实现、键顺序敏感 → 设定页「AI 微调」「AI 生成小说配置」总报 `GENERATION_SOURCE_CHANGED`（「没有保存，期间设定、蓝图或前文改过。请重新生成。」）。重写为完整深比较（原型/类型/长度，Date/RegExp/Boxed/TypedArray/Map/Set/Error/循环引用） |
| `d3449d3` | Android 15 edge-to-edge 导致底部按钮点不到/触发返回键 → `adjustMarginsForEdgeToEdge:"auto"` + `.stage-shell` 上下安全区 padding + `#pk-save-btn` 用 `--pk-safe-bottom`；☰ 移到左上角（`left:8px; top: safe-top+4px`，`.pk-has-spine .stage-topbar { padding-left: 52px }`）；新增 3 秒自动保存与切后台补存 |
| 更早 | `process.platform='linux'` 避开 `SECURE_FS_UNSUPPORTED_PLATFORM`；`project-sqlite-host.ts` 替代 worker_threads；`fs/promises` 补 `opendir`；事务补 `.immediate`；`:memory:` 库不落 VFS（否则二次打开报 `views may not be indexed`）；`mDestroyed` 修正；`native-http` abort 不再悬挂；WebView 调试/构建环境配置等 |

每轮缺陷都记在 `docs/android/07-test-report.md` §4（#1–#13），实现细节在 `06-implementation-plan.md` 的修复条目（#1–#20）与 `03-architecture.md` 的桌面问题/Android 处理对照表。

---

## 6. 测试套件（8 组 67 项）

| 脚本 | 覆盖 | 断言数 |
| --- | --- | --- |
| `mobile/smoke/drive.mjs` | 启动 → 新建作品 → 设定输入并等自动保存 → 正文输入 → 自动保存 → 触屏保存 → `project.db` 落盘（Python sqlite3 校验 user_version=15 / integrity ok / >20 表）→ 重载 → 书架 → 重新打开 → 正文恢复 | 12 |
| `mobile/smoke/native-http.mjs` | 注入 mock `window.PagekinHttp`：普通/请求头/SSE/网络错误/abort/同源不走桥 | 7 |
| `mobile/smoke/model-config.mjs` | 设置页加模型 → `models.json` 写入 → 显示已连通 | 5 |
| `mobile/smoke/shell.mjs` | 目录面板、抽屉、返回键逐级关闭、☰ 左上角坐标、添加模型表单 | 12 |
| `mobile/smoke/editor.mjs` | CodeMirror：中文输入、撤销/重做、全选替换、约 2 万字输入保存 | 6 |
| `mobile/smoke/patch-field.mjs` | mock SSE 模型 → 设定页「AI 微调」预览 diff → 采用修改写回；字段滚到中部再开 → 底部抽屉不出屏、返回键关闭、确认按钮在视口内且点得到 | 9 |
| `mobile/smoke/review.mjs` | mock 审稿 JSON → 点「AI 审稿」→ 审稿报告面板打开 → 面板宽度等于视口、无横向溢出、保存按钮隐藏 | 4 |
| `mobile/smoke/layout-fit.mjs` | 全页巡检（可 `VIEW_W/VIEW_H` 改视口，默认 390×844，另跑过 360×780）：书库/新建对话框/设定/抽屉/设置/设定·架构·蓝图·正文四阶段/命令面板/章节更多菜单/长文本编辑器，逐页查横向溢出、被裁切文本、过小可点（<28px）、保存按钮遮挡 | 12 |

写新测试时照 `patch-field.mjs` 或 `review.mjs` 抄骨架：本地静态服务器托管 `dist-android` + 内置 mock OpenAI 兼容服务器（自动识别审稿 JSON / 微调 JSON / SSE）+ Playwright Chromium 手机上下文（`isMobile/hasTouch/locale zh-CN`）+ `check(name, ok, detail)` 打印 `PASS/FAIL` 和 `--- 结果: x/y 通过 ---`，退出码按失败数。mock 审稿的识别靠用户消息里的 `根字段为 summary、items、goalReviews` / `severity(error|warning|pass)`（schema 在 user message 里，不在 system）。设置模型时会有 `Say "hello"` 和保险箱谜题的探活请求，忽略即可。

---

## 7. 当前窄屏适配策略（改 UI 前先对表）

- 断点统一 `@media (max-width: 900px)`，全部规则在 `mobile/mobile.css`，选择器带 `html.pagekin-android` 前缀。
- 侧栏 `.stage-spine`：fixed 抽屉 + `#pk-menu-btn`（左上角圆形 ☰，`z-index 60`）+ `.pk-spine-backdrop`（75，点击关闭；☰ 被遮罩盖住是设计行为）。
- 三种右侧面板一律全屏浮层：外层 `.stage-sheet-slot`（运行面板）、内层 `.stage-ch-sheet-slot`（审稿报告/批注）、`.pi-popover` 气泡（底部抽屉）。
- 对话框：`.pi-dialog` 按 `--pk-vv-center/height` 居中限高；正文区滚动、头尾固定。
- 固定元素：`#pk-menu-btn`、`#pk-save-btn`（z 60）、`#pk-spine-backdrop`（75）、`pk-popover-open body::before` 遮罩（70）、浮层（`var(--z-sheet)`≈40）、`.stage-spine`（80）。
- 键盘：`visualViewport` → `--pk-keyboard-inset` / `--pk-vv-height` / `--pk-vv-top` / `--pk-vv-center`；`html.pk-keyboard-open` 时 `.stage-shell` 高度扣掉键盘。
- 状态类（`ui-shell.ts` 维护）：`pk-has-spine`、`pk-spine-open`、`pk-has-editor`、`pk-popover-open`、`pk-sheet-open`、`pk-keyboard-open`。
- 还没有做：平板/横屏（>900px 仍桌面布局）、各种表单页里可能残留的固定像素宽（360 宽已巡检通过，但新页面/新弹层要加进 `layout-fit.mjs` 再跑）。

---

## 8. 用户反馈驱动的标准处理流程

用户通常发截图 + 一句「又有 bug / UI 问题」，不会描述细节：

1. 从截图认页面和组件（grep 中文文案 → 组件 tsx → CSS / `mobile/mobile.css`）。
2. **先写复现脚本**（mock LLM 能造数据就造），确认修复前失败、看到真实 DOM 尺寸/溢出/遮挡数据。
3. 判断是 shim 语义差异还是桌面布局未适配：前者改 `mobile/runtime/`，后者优先在 `mobile/mobile.css` 窄屏块里加规则（记得 `html.pagekin-android` 前缀）。
4. 修完 `npx vite build --config vite.android.config.ts` → 跑相关脚本 → 跑全量 8 组 → `tsc`。
5. `node scripts/android-sync.mjs` → `gradlew assembleDebug --offline` → 记录 APK 字节数和 SHA-256。
6. 更新 `docs/android/03-architecture.md`（对照表）、`06-implementation-plan.md`（修复编号）、`07-test-report.md`（断言数、APK 信息、缺陷表、关键观测），截图复制到 `evidence/` 并在 `00-README.md` 计数。
7. `git fetch origin` 确认远端没新提交（有就 `git rebase FETCH_HEAD`）→ 提交只含自己文件的 commit → `git push origin feature/pagekin-android`。
8. `present_files` 展示 APK + 关键截图 + `07-test-report.md`，文字里写清：根因、改了什么、验证结果（多少组多少项）、APK 大小与 SHA-256、提交号、哪些仍未验证（真机）。

---

## 9. 待办与已知缺口（详见 `docs/android/08-known-issues.md`）

按优先级：

1. **真机验证**（A-1/A-2）：环境无设备。用户每次装新 APK 后的反馈就是主要验证渠道；重点让用户试：长内容滚动后的确认按钮、审稿报告底部、键盘弹出时输入/保存、返回键。
2. **SAF 导入/导出**（B-1/B-2/B-3）：`yauzl` 目前是桩（`YAUZL_NOT_SUPPORTED_ON_ANDROID`），可用已装的 `fflate` 重写 zip 读取，并在 `MainActivity` 加 `ACTION_OPEN_DOCUMENT`/`ACTION_CREATE_DOCUMENT` 桥；`04-data-migration.md` 有设计。
3. **网络代理 / MCP**（B-4/B-5）：原生桥不读代理设置；子进程 shim 不支持 MCP。
4. **向量检索端到端**（D-3）：mock embedding 下跑「建库→嵌入→检索」。
5. **安全**（C-1/C-2）：`models.json` Key 明文、`safeStorage` 非 Keystore。
6. **Release 打包**：`android/app/build.gradle` 没配 `signingConfigs`，目前只有 Debug 包。
7. **`pnpm-lock.yaml` 同步**（E-1）：联网环境跑一次 `pnpm install` 提交锁文件；否则继续用 `npx`/`node` 绕开。
8. **APK 体积**（E-3）：约 65MB，主要是打进 assets 的字体，可子集化。
9. **F-1 文案**：`stage-ch-hint` 在窄屏已隐藏，但别处可能还有 Ctrl 提示。

---

## 10. 新会话开场清单

```bash
cd /workspace/Pagekin
git status --short && git log --oneline -3        # 确认干净、在 feature 分支
git fetch origin && git log --oneline HEAD..origin/feature/pagekin-android   # 看用户是否又合并了上游
ls docs/android && sed -n 1,60p docs/android/07-test-report.md                 # 最新测试与缺陷表
```

然后按用户这轮说的问题走第 8 节流程。用户若只是问「进展 / 有什么没做」，对照第 9 节回答，不要主动去动 master 或大改架构。

关键数字速查：8 组测试 **12 + 7 + 5 + 12 + 6 + 9 + 4 + 12 = 67**；当前 APK 65,416,233 字节 / `6302ad24…`；HEAD `52c4992`。

---

## 11. 文档索引（`docs/android/`）

| 文件 | 内容 |
| --- | --- |
| `00-README.md` | 文档总索引、证据清单（25 张截图） |
| `01-audit-report.md` / `01_raw/` | 桌面端审计（主进程/渲染层/数据与 AI） |
| `02-tech-selection.md` | Capacitor 壳 + WebView 方案选型与备选对比 |
| `03-architecture.md` | 架构、启动链路、shim 清单、桌面问题 → Android 处理对照表 |
| `04-data-migration.md` | VFS/SQLite/向量库数据映射与迁移设计 |
| `05-feature-map.md` | 功能逐项对照（桌面 → Android 状态） |
| `06-implementation-plan.md` | 六阶段计划与全部修复条目（#1–#20）、APK 信息 |
| `07-test-report.md` | 环境、构建验证、8 组测试明细、关键观测、缺陷表（#1–#13）、未执行测试 |
| `08-known-issues.md` | 已知问题与限制（A 环境 / B 功能缺口 / C 安全 / D 向量 / E 构建 / F UI） |
| `09-build-guide.md` | 构建、打包、冒烟命令与环境要求 |
