# 测试报告（阶段 5）

- 测试对象：分支 `feature/pagekin-android`（初始基线 `a9519dd`，2027-01-01 合并上游 master `ecee544`）
- 测试日期：2027-01-01
- 结论：**自动化冒烟 10 组 107 项全部通过；Vite 构建与 Gradle 打包成功；桌面 `tsc --noEmit` 通过。环境没有 Android 真机/模拟器（无 `/dev/kvm`），真机行为未验证**。

## 1. 测试环境

| 项目 | 值 |
| --- | --- |
| 操作系统 | Ubuntu 22.04（沙箱） |
| Node.js | v22.22.3 |
| JDK | Temurin 21（`/opt/jdk21`） |
| Android SDK | `/opt/android-sdk`（platforms;android-35、build-tools 35.0.0 与 34.0.0、platform-tools） |
| Gradle / AGP | 8.11.1 / 8.7.2 |
| 浏览器 | Playwright Chromium（`chromium-1248/chrome-linux64/chrome`），视口 390×844，`isMobile`、`hasTouch`，UA 模拟 Pixel 8 / Android 15 |
| 真机 / 模拟器 | **无**（无 `/dev/kvm`，未安装 emulator 与 system-image） |

## 2. 构建验证

| 步骤 | 命令 | 结果 |
| --- | --- | --- |
| Android 端 Web 构建 | `npx vite build --config vite.android.config.ts` | 成功（`✓ built in 4.15s`），产物 `dist-android/` |
| 同步资源 | `node scripts/android-sync.mjs` | 成功，复制到 `android/app/src/main/assets/public/` |
| APK 打包 | `JAVA_HOME=/opt/jdk21 GRADLE_USER_HOME=/opt/gradle-home ANDROID_HOME=/opt/android-sdk ./gradlew clean assembleDebug --offline` | 成功，`android/app/build/outputs/apk/debug/app-debug.apk`，**15,686,604 字节**（字体子集化前 64.9 MB），SHA-256 `bf7df1abb02112a45180f5835ffbc847bb96e62074768c6f63ece03b9ff07059` |
| APK 内容抽查 | `unzip -l app-debug.apk`；`aapt2 dump permissions` | 含 `assets/public/index.html`、`assets/public/assets/sql-wasm-*.wasm`、`assets/capacitor.config.json`、`classes*.dex`（`classes4.dex` 含 `NativeFsBridge`）；字体只有 8 个 woff2（`NotoSerifSC` 2.78 MB、`NotoSansSC` 2.04 MB、`LXGWWenKai` 1.66/1.63 MB、`Inter` 0.13/0.14 MB、`InstrumentSerif` 0.02 MB），无 `.ttf`；权限含 `READ_EXTERNAL_STORAGE(maxSdk 32)`、`WRITE_EXTERNAL_STORAGE(maxSdk 29)`、`MANAGE_EXTERNAL_STORAGE` |
| 桌面类型检查 | `NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit` | exit 0（默认堆 8GB 沙箱会 OOM） |

> 说明：本环境 `~/.gradle/init.gradle` 存在语法错误，使用 `GRADLE_USER_HOME=/opt/gradle-home` 规避；与仓库无关。`app-debug.apk` 未在真机安装验证。

## 3. 自动化冒烟测试

所有脚本都用 `mobile/smoke/*.mjs`，起本地静态服务器托管 `dist-android/`，在 Chromium 手机仿真里操作真实构建产物。截图证据：[`evidence/`](evidence/)。

| 脚本 | 目的 | 断言数 | 结果 |
| --- | --- | --- | --- |
| `mobile/smoke/drive.mjs` | 启动 → 新建作品 → 设定页输入（等待自动保存）→ 正文 → 输入中文 → 等待自动保存 → 触屏保存 → 数据库落盘 → 取 `project.db` 用 `sqlite3` 校验 → 页面重载 → 书架仍在 → 重新打开 → 正文恢复 | 12 | **12/12 通过** |
| `mobile/smoke/native-http.mjs` | 注入 mock `window.PagekinHttp`，验证 JS 侧协议：普通响应/头部、请求头与正文、SSE 多块、网络错误、abort（AbortError）、同源不经过桥 | 7 | **7/7 通过** |
| `mobile/smoke/model-config.mjs` | 内置 mock OpenAI 兼容服务器：设置页 → 添加模型 → 保存配置 → `models.json` 写入并显示已连通 | 5 | **5/5 通过** |
| `mobile/smoke/shell.mjs` | 目录选择面板、抽屉打开/收起、点击导航自动收起、返回键逐级关闭（picker → dialog → 抽屉 → 交还系统）、目录按钮位于左上角、添加模型表单 | 12 | **12/12 通过** |
| `mobile/smoke/editor.mjs` | CodeMirror：中文输入、Ctrl+Z 撤销、重做、全选替换、约 2 万字长文本输入与保存（2 万字→17,008 字） | 6 | **6/6 通过** |
| `mobile/smoke/patch-field.mjs` | 设定页「AI 微调」：mock SSE 模型返回 JSON → 弹层生成预览（字段级 diff）→ 采用修改写回；并把字段滚到屏幕中部后重开，校验底部抽屉不出屏、返回键关闭抽屉、「采用修改」完整在视口内且直接点按生效 | 9 | **9/9 通过** |
| `mobile/smoke/review.mjs` | 本地 mock 模型返回结构化审稿 JSON → 正文页点「AI 审稿」→ 审稿报告面板打开；校验面板宽度等于视口、无横向溢出元素、浮动保存按钮已隐藏 | 4 | **4/4 通过** |
| `mobile/smoke/device-files.mjs` | 注入 mock `window.PagekinFs`：知识库「导入创作资料」→ 选择面板**默认就在手机存储** `/storage/emulated/0` → 进 `Download` 选 `参考.txt` → 导入成功；确认应用内 `/storage/imports` 不存在（不落副本）、手机原文件仍在；点开资料原文区单栏铺满（390 宽）并可返回列表；`dialog:select-export-directory` 默认手机存储 → 选 `Download` → 返回授权 → `fs:grant-write-file` 写文件 → mock 真实目录收到文件；未授权场景显示授权按钮与提示、授权后自动列出目录；新建作品弹窗内的目录列表用触摸序列上滑，`scrollTop`=197（可滑动）；设置 → 写作 Skills → 导入 Skill：选手机上的 `我的Skill.zip` 能识别「压缩包里的 Skill」并安装成功，选手机上含 SKILL.md 的 `我的Skill` 文件夹能识别并安装成功（zip 解压与 device-out 读穿透） | 26 | **26/26 通过** |
| `mobile/smoke/layout-fit.mjs` | 全页布局巡检（390×844 与 360×780 各跑一次）：书库、新建作品对话框、设定、目录抽屉、设置、设定/架构/蓝图/正文四个阶段、命令面板、章节更多菜单、长文本编辑器；逐页检查横向溢出、被裁切文本、过小可点区域、保存按钮压住其它控件；蓝图页新建 3 章后校验：头部 ≤100px（89）、操作栏单排 ≤44px（36）、默认只显示列表、点开章节后卡片整屏（758/694 高）且列表与头部收起、无横向溢出、返回列表 | 19 | **19/19 通过** |
| `mobile/smoke/archive.mjs` | 设置 → 写作 Skills → 新建 Skill → 保存：卡片出现且不显示「不能用：附带文件已损坏」；设置 → 项目备份 → 导出本地存档（保存面板默认 `/storage/projects`）→ 提示「本地存档已导出」且 `.ainovel` 落盘；从本地存档恢复副本 → 选存档与目标目录 → 提示「已恢复新副本：/storage/projects/存档测试-恢复副本」 | 7 | **7/7 通过** |

### 3.1 关键观测（来自脚本输出）

- 启动：`window.__pagekinDebug.channels().length = 348`（与原主进程一致）。
- 新建作品：`/storage/projects/雨夜列车/.ai-novel/` 下生成 `project.json`、`prompts/`、`project.db`；`project.db` 解码长度 674,433。
- 取出的 `project.db` 用 Python `sqlite3` 校验：`user_version=15`、`integrity_check=ok`、60 个表/视图（说明 sql.js 导出的字节是合法 SQLite 库）。
- 正文保存后页面显示「16 字 / 已保存」；页面 reload 后书架仍显示《雨夜列车》；重新打开后正文为「雨敲着车窗，车厢里只剩一盏昏黄的灯。」，字数 16。
- 模型配置：`models.json`（全局数据 `generations/<uuid>/models.json`）写入 1 个模型，`modelName=mock-model`、`protocol=openai`、`baseUrl=http://127.0.0.1:<port>`，页面提示「本地联调模型」已连通。
- 编辑器：撤销后内容为空，重做后恢复「第一句。」；全选替换为「雨夜列车缓缓进站。」；长文本 19009 字符输入用时约 1.5s，保存后显示「17,008 字 / 已保存」，`project.db` 长度 689,725。
- 设定页「AI 微调」：mock SSE 模型返回 `{"patchedText":"润色后：…"}`，弹层显示「改后」diff，无「没有保存，期间设定、蓝图或前文改过」报错；点「采用修改」后字段值更新为润色文本（修复 `isDeepStrictEqual` 后通过，见 §4 #10）。
- 手机底部抽屉：设定页把「世界观」滚到屏幕中部再点「AI 微调」，气泡矩形 `{x:8, y:549, w:374, h:287}` 贴底且不出屏；「采用修改」按钮 `y=782, h=44` 完整落在 844 高的视口内，`elementFromPoint` 命中按钮本身，`touchscreen.tap` 直接触发写回；`window.__pagekinHandleBack()` 返回 `true` 并关闭抽屉。
- 审稿报告面板：mock 审稿返回 1 条待核实 + 10 条检查通过；面板矩形 `{x:0, y:86, w:390, h:758}`，整屏铺满、无横向溢出；审稿完成后浮动「保存」按钮不再显示（此前会压住报告底部）。
- 布局巡检：390×844 与 360×780 两档全部 19 项通过。360 宽时架构页头部两个按钮原本溢出 5px，已改为换行/等分；其余页面无溢出、无过小可点区域。
- 蓝图页手机布局（390×844）：头部由 259px 降到 89px（装饰 `iii` 隐藏、小标题与主标题同行），操作区由 124px 三排降到 36px 单排，章节列表由 665px 视区内的 200px（40% 上限）扩到 669px 整屏；点开第 1 章后卡片 758px 高整屏显示、列表与头部 `display:none`，正文输入框宽 362px（满宽）、长文本自动撑高到 100px，卡片 `scrollWidth=390=clientWidth` 无横向溢出；点「← 列表」回到列表。360×780 下同样通过（列表 605px、卡片 694px）。
- 上游同步（2027-01-01）：合并 `EthanYoQ/Pagekin` master `ecee544`（领先 201 个提交 / 333 个文件）。文本冲突只有 `src/components/stage/knowledge/StageKnowledge.tsx` 的 import 一行（保留 `ArrowLeft` 与上游的 `ChevronRight`、`failureText`），`package.json` 自动合并保留 `android:*` 脚本。上游新增 `node:crypto` 的 `scryptSync` 调用导致安卓构建 `MISSING_EXPORT`，已在 `mobile/runtime/node-shims.ts` 用 `@noble/hashes/scrypt` 补齐并导出；重建后 `tsc --noEmit` 通过，9 组冒烟 96/96 与相关 vitest 92/92 通过，字体、手机存储、蓝图单栏等移植改动均保留（知识库 `stage-kb-backrow`、蓝图 `is-reading` 等经测试验证）。
- 写作 Skill 手机导入：zip 选择后弹出检查卡（名称 `zip-skill`、来源 `我的Skill.zip`），点「安装 → 确认」后出现「已安装「zip-skill」」；文件夹选择后弹出检查卡（`my-skill`、本机文件夹 `我的Skill`、含附带文件），安装后出现「已安装「my-skill」」。修复前这两种分别报 `无法读取所选的文件或文件夹` 与 `文件夹需含 SKILL.md`。
- 新建写作 Skill：修复前保存后列表卡片显示「不能用：附带文件已损坏」（`readInstalledWritingSkillBundleSnapshotSync` 因 `openSync` 收到数字 flags 抛错被当成 damaged）；修复后卡片正常出现且无损坏提示。
- 项目便携存档：导出提示「本地存档已导出：7ea787d3…fdc0」，`/storage/projects/存档测试.ainovel` 落盘（本地 Python `zipfile` 复核：5 个条目、`testzip()` 通过，4 个 payload + manifest）；「从本地存档恢复副本」提示「已恢复新副本：/storage/projects/存档测试-恢复副本」，列表多出该目录。
- yauzl 兼容层隔离验证：用 esbuild 打包 `mobile/runtime/yauzl.ts`，对真实样例 `sample.epub`（4 条，含 stored `mimetype` 与 deflate 章节）、`sample.docx`（`word/document.xml`）、`stored.zip` 逐条读取：条目名、压缩方式、解压后长度与内容均正确；`on('data')/on('end')` 与 `for await` 两种流消费方式都通过。项目归档的真实导出包还走了 `fromRandomAccessReader` + 流式写回，由 `archive.mjs` 端到端覆盖。
- 字体子集：`pyftsubset`（GB2312 6763 汉字 + 标点 + 拉丁 + 假名）转 woff2 后，`public/fonts` 92 MB → **8.2 MB**；CSS 改为引用 woff2，页面渲染正常（测试全程无字体 404）。
- 手机存储：知识库导入后 `window.__pagekinDebug.exists('/storage/imports') === false`，手机端 `Download/参考.txt` 原样保留；资料原文区宽度 390（满屏），列表列 `display:none`，返回按钮可见且可回到列表。
- 控制台：`drive.mjs`、`model-config.mjs`、`shell.mjs`、`editor.mjs`、`patch-field.mjs` 全程无 warning/error（`native-http.mjs` 无 error）。

## 4. 测试过程中修复的缺陷（回归记录）

| # | 现象 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | 新建作品抛 `SECURE_FS_UNSUPPORTED_PLATFORM` | `process.platform` 为 `android`，安全文件系统拒绝 | 在 `globals.ts` 设为 `linux`，走上游既有 Linux 分支 |
| 2 | 新建作品抛 `WORKER_THREADS_NOT_SUPPORTED_ON_ANDROID` | `worker_threads` 不可用 | 新增 `project-sqlite-host.ts` 进程内实现 |
| 3 | `fs:list-dir` 报 `SECURE_FS_OPEN_FAILED` | `fs/promises` 命名空间缺 `opendir` | 在 `fs-promises.ts` 补导出（并在 `fs.ts` 实现 `DirHandleLike` 异步迭代） |
| 4 | `transaction(...).immediate is not a function` | sql.js 兼容层缺 better-sqlite3 的事务方法属性 | 事务函数补 `immediate/exclusive/deferred` |
| 5 | 重载后重新打开作品报 `views may not be indexed` | `:memory:` 数据库被写入 VFS，第二次「新建内存库」读回了上一次迁移后的库 | 内存数据库不持久化 |
| 6 | 保存/写作统计报 `mDestroyed is not defined` | `WebContentsShim.send` 使用了未声明的变量 | 改为 `this.mDestroyed` |
| 7 | 原生桥 abort 后 Promise 悬挂 | `native-http.ts` 取消分支只删除映射，不结束流/Promise | 取消时以 `AbortError` 拒绝或终止流 |
| 8 | 抽屉导航后仍遮住新页面 | 抽屉只在点击遮罩时关闭 | `installSpineAutoClose()`：点击 `.stage-spine .stage-row` 自动收起 |
| 9 | 手机无 Ctrl+S 无法保存正文 | 原保存入口只有快捷键 | 新增触屏「保存」按钮（`#pk-save-btn`，派发 Ctrl+S 复用原保存逻辑） |
| 10 | 设定页「AI 微调」「AI 生成小说配置」总是失败：`GENERATION_SOURCE_CHANGED`（界面文案「没有保存，期间设定、蓝图或前文改过。请重新生成。」） | `mobile/runtime/node-shims.ts` 的 `util.isDeepStrictEqual` 用 `JSON.stringify(a) === JSON.stringify(b)` 实现，**键顺序敏感**；`assertSourcesCurrent` 用 `isDeepStrictEqual(current, run.binding)` 比较重建与已存绑定（`sourceRefs`/`sourceManifest` 键顺序不同）→ 桌面端 Node 深比较通过，Android 端误报来源变化 | 重写为完整的深严格比较（忽略键顺序、比较原型/类型/尺寸，支持 Date、RegExp、Boxed、ArrayBuffer、TypedArray、Map、Set、Error、循环引用） |
| 11 | 「AI 微调」预览生成后看不到/点不到「采用修改」：气泡锚在触发按钮下方、被限制在剩余高度内滚动，确认按钮落在折叠线以下 | `useAnchoredLayer` 用 `documentElement.clientHeight` 算剩余高度（边到边下偏大），且气泡在窄屏仍按锚点定位、操作栏随内容滚动 | 窄屏 `.pi-popover` 统一改为底部抽屉（贴底、不出屏、带遮罩）；`stage-field-patch-actions` 吸底；`visualViewport` 同步 `--pk-vv-*` 变量驱动对话框/抽屉/提示条避开键盘；返回键改为向顶层浮层派发 Esc；修复后见 §3 底部抽屉观测 |
| 12 | 「AI 审稿」后的审稿报告在手机上被裁掉右半边，正文被挤成左侧窄条（截图见 `evidence/r01-review-report.png` 修复前后对比） | 审稿报告渲染在正文页自己的 `.stage-ch-sheet-slot`（桌面端为正文右侧 380px 栏），移动端只把外层 `.stage-sheet-slot` 改成浮层，这个内层插槽仍是 `flex: none` 的普通栏位：390 宽下正文被压到 ~57px、面板右侧被 `overflow: hidden` 裁掉；顶栏同时被品牌标/搜索框/运行胶囊挤得作品名只剩「镜…」 | `.stage-ch-sheet-slot` 窄屏改为 `position: absolute; inset: 0` 全屏浮层（空时 `:empty` 隐藏，不拦截正文点击），内部 `.pi-sheet` / 批注面板铺满；顶栏压缩（隐藏重复品牌标、搜索收成图标、运行胶囊只留图标、隐藏菜单快捷键提示）；正文/设定/架构页收紧留白、标题降一档、架构操作按钮换行 |
| 13 | 浮动「保存」按钮压住审稿报告底部的操作/提示文字与运行面板内容 | 保存按钮只看「编辑器是否存在」，不看是否有浮层覆盖 | `ui-shell.ts` 的 `sync()` 增加 `hasOverlay()`：侧页、审稿报告、对话框、气泡、菜单、命令面板打开时隐藏保存按钮；提示条在浮层打开时移到顶栏下方，避免遮挡底部操作区 |
| 14 | （上一轮）文件选择器只能看应用目录，选不到手机文件、导出也只能写回 VFS | Android 端没有真实存储访问通道 | 见 `06-implementation-plan.md` #21 |
| 15 | 导入的 MD 删掉资料后，应用内 `/storage/imports/mybkufeasbw/` 仍留着副本；选择器打开还停在该目录 | 选文件时被复制进 VFS 作为业务输入，删除资料不会清理副本；选择面板默认视图是应用目录 | `overrides.ts` 覆盖 `dialog:select-knowledge-files` 与 `fs:grant-read-file`（手机路径直读 `PagekinFs`，不复制）；`dir-picker.ts` 默认手机存储、去掉「应用目录」入口；`boot.ts` 启动时删除遗留 `/storage/imports` |
| 16 | 字体过多导致包体 64.9 MB；设置里还有没人需要的字体选择 | 92 MB 的 ttf 字体原样打进 assets | 全部字体 `pyftsubset` 子集化为 woff2（8.2 MB）；删除设置里的「界面字体」「写作字体」两项（固定默认），APK → 15.6 MB |
| 17 | 手机知识库页左右两栏挤压，原文行宽只剩几个字；命令面板还显示键盘快捷键 | 知识库窄屏断点仍按 200px + 1fr 两栏布局；移动样式没隐藏命令面板 kbd | `knowledge.css` 加 ≤620px 单栏：列表 ↔ 原文切换 + 返回按钮；`StageKnowledge.tsx` 加 `is-reading` 与 `leaveReader`；`mobile.css` 隐藏 `.stage-palette-foot` 与 `.stage-palette-input kbd` |
| 18 | 手机端选择器（如「选择项目保存位置」）点得动但**上下滑不动** | 选择器挂在 `body` 下，Radix Dialog 打开时 `react-remove-scroll` 会在 document 上拦住弹窗外的 `touchmove`；遮罩的 `touchstart` 又在捕获阶段 `stopPropagation`，列表自己的监听收不到事件 | `dir-picker.ts` 新增 `bindTouchScroll`：在遮罩（host）的捕获阶段接管 `touchstart/touchmove/touchend`，手动改 `scrollTop` 并带松手惯性，仅对列表内触摸生效；`device-files.mjs` 增加弹窗内上滑回归（`scrollTop` 197） |
| 19 | 「生成故事架构」角色名单步骤在真机上失败：进度到 1/5 报「模型返回了无法直接使用的格式」，红字「生成的 角色名单无效，没有保存角色。请重新生成。」 | 内建角色规划模板仍写着旧输出约定（`顶层必须包含 "schemaVersion": 1 与 "entries": [...]`），与运行时追加的清单合同 `{"slots":[...]}`（只允许该顶层键、每项只允许 5 个字段）冲突；模型照模板吐出形如 `{schemaVersion, entries}` 的合法 JSON，`decodeCharacterIdentityManifest` 因缺少 `slots` 拒收；RunCard 看到的是合法 JSON，所以显示通用的「无法直接使用的格式」+ 原始输出 | `builtin-prompt-templates.ts`（zh）与 `prompt-language.ts`（en）的 `character_dynamics` 模板删掉旧 `schemaVersion`/`entries` 约定，改为「对象结构与字段以随本步骤追加的不可变 JSON 合同为准，不要添加合同之外的字段或额外包裹层」；`prompt-local-qwen-contract.test.ts` 去掉对旧字段的断言并加反向回归（模板不得再出现 `schemaVersion`/`entries` 信封）；同批排查蓝图 / 审稿 / 角色状态更新 / 全局配置模板，与运行时合同一致。vitest：prompt-local-qwen-contract + prompt-language-contract + character-proposal-parser-resilience 85/85、architecture.command 55/55 通过 |
| 20 | 手机蓝图页「逐章规划」太拥挤：头部装饰字 + 大标题 + 按钮换三排（259px），章节列表与卡片各占一半（200/299px）各自滚动；卡片里「按指令微调本章…」+「保存此章」+更多挤一排；输入框右侧横向溢出 | 窄屏仍沿用桌面头部与双栏；`stage-bp-head` 无紧凑样式；`@container <520px` 只是把 plan 限高 40% 后与 card 上下堆叠；`.stage-bp-ctl` 的 `width:calc(100% + 20px)` 在窄屏撑出 10px | `blueprint.css` 改为 `@container (width < 620px)` 单栏：头部 89px（隐藏 `stage-bp-numeral`、kicker 与 h1 同行）、操作栏单排（次要按钮收进「更多」菜单）、列表整屏、点开章节后卡片整屏 + 隐藏头部、`stage-bp-back` 返回列表；`StageBlueprint.tsx` 增加 `readerOpen/is-reading`、`openChapter`、菜单项 `ai-check`/`batch-write`；`BlueprintCard.tsx` 增加 `onBack`、把「按指令微调本章」放进卡片菜单；输入框通栏、角色下拉 34px；`layout-fit.mjs` 增加 7 项断言 |
| 21 | 手机「导入 Skill」选 zip 或手机文件夹时报「无法读取所选的文件或文件夹」/「文件夹需含 SKILL.md」 | (1) `mobile/runtime/node-shims.ts` 的 `zlibShim` 是直通桩（`inflateRawSync` 原样返回、`crc32` 返回 0），`safe-zip-reader` 的 CRC/长度校验失败 → `SOURCE_INVALID`；(2) 选手机文件夹拿到 `device-out` 挂载路径，VFS 只有写穿透，`readdir/lstat/readFile` 读不到真实目录 → `SKILL_MD_MISSING`（或遇到不存在路径报 `SOURCE_INVALID`） | `node-shims.ts` 用 `fflate` 实现 inflate/deflate/gzip/crc32（`inflateRawSync` 遵守 `maxOutputLength`）；`vfs.ts` 对 `/storage/device-out/<id>` 增加读穿透（exists/stat/lstat/readFile/readdir/realpath 回退 `PagekinFs`）；`device-files.mjs` 加 4 项回归（zip / 文件夹 各自读取+安装） |
| 22 | 新建写作 Skill 保存后卡片显示「不能用：附带文件已损坏」 | 交付文件清单读取用 `fs.openSync(path, O_RDONLY \| O_NOFOLLOW \| O_NONBLOCK)`（数字标志，0，无字符串方法），移动端 `openSync` 直接调 `flags.includes(...)` 抛 TypeError，被 `readInstalledWritingSkillBundleSnapshotSync` 的 catch 当成附件损坏 | `mobile/runtime/fs.ts` 补 `O_NONBLOCK/O_DIRECTORY/O_NOFOLLOW/O_CLOEXEC` 常量、`openSync` 接受数字 flags 并用 `flagsToText` 转换；`fs.constants.O_NOFOLLOW` 存在后上游走数字分支，行为与 Node 一致 |
| 23 | 项目备份「导出本地存档」卡在「正在读取作品…」/ 报 `SharedArrayBuffer is not defined`；恢复副本报「没有恢复，存档坏了或没下载完」 | 导出宿主依赖 `worker_threads` 与 `new SharedArrayBuffer(4)`（Android WebView 未开 COOP/COEP）；恢复链路还有三处缺失：`yauzl` 为桩（`fromRandomAccessReader` 抛错）、`fs.read` 回调式 API 不存在、BigInt stats 未实现且 `linkSync` 用复制代替硬链接导致 `sameObject` 身份校验失败、`FileHandle.write` 忽略 offset/length | 新增 `mobile/runtime/portable-export-host.ts`（回环端口 + 进程内 `runPortableExportJob`，`Int32Array(1)` 替代 `SharedArrayBuffer`），`vite.android.config.ts` 的模块覆盖支持 `../services/xxx` 并映射此模块；`mobile/runtime/yauzl.ts` 用 `fflate` 重写；`fs.ts` 补 BigInt Stats/回调式 `read`/`FileHandle.write` 参数/数字 flags；`vfs.ts` 增加真硬链接 `vfsLink` 并补 `device-out` 写穿透；`node-shims.ts` 的 `Readable` 支持 `Readable.from` 与 `Symbol.asyncIterator` |
| 24 | EPUB / DOCX 导入仍失败（`YAUZL_NOT_SUPPORTED_ON_ANDROID`） | `mobile/runtime/yauzl.ts` 只有抛错桩 | 用 `fflate.inflateSync` 实现完整 ZIP 解析：EOCD/ZIP64、中央目录、extra fields、`fromBuffer`/`fromRandomAccessReader`、懒加载 `readEntry`/`entry`/`end`、`openReadStream` 解压与尺寸校验；隔离用例对真实 epub/docx 验证通过（界面端到端选文件未做，见 B-1） |

## 5. 未执行的测试（如实说明）

| 项目 | 原因 |
| --- | --- |
| Android 真机 / 模拟器安装与运行 | 环境无设备、无 `/dev/kvm`，无法启动模拟器 |
| 真实 LLM 请求（真实 API Key） | 无可用 Key与外部网络凭据；用 mock LLM 验证了配置链路与「已连通」判定，用 mock 原生桥验证了请求/SSE/错误/取消 |
| 中文输入法组合输入（IME composition） | Playwright 键盘输入不经过真实 IME |
| 原项目全量 vitest/browser 测试 | 本次未改动 `src/`、`electron/` 业务代码；`tsc` 通过；全量测试耗时长，未在本环境执行 |
| 完整 AI 工作流（审稿/修稿/定稿/蓝图/知识库嵌入与检索） | 需要真实模型或更完整的 mock 数据；未端到端执行（用 mock 跑通了设定页「AI 微调」生成预览与「AI 审稿」→ 审稿报告面板布局，修稿/定稿/蓝图生成仍未跑） |
| zip 导入/导出（yauzl 仍为桩）、真实 Android 文件选择器（MANAGE_EXTERNAL_STORAGE）在真机上的授权弹窗与文件读写、代理、MCP | 前者未实现（见已知问题）；文件访问只在 mock 原生桥下验证，真机未装 APK 验证 |
| 真机字体渲染与子集缺字情况（生僻字 fallback） | 子集只含 GB2312 常用汉字 + 标点 + 拉丁 + 假名，仿真里未发现缺字，真机字体回退需实机看 |

## 6. 复现

```bash
cd /workspace/Pagekin
npx vite build --config vite.android.config.ts
node scripts/android-sync.mjs
cd android && JAVA_HOME=/opt/jdk21 GRADLE_USER_HOME=/opt/gradle-home ANDROID_HOME=/opt/android-sdk ./gradlew assembleDebug --offline
cd .. && node mobile/smoke/drive.mjs          # 其余脚本同理
```

脚本参数：`CHROME_PATH` 指定本机 Chromium，`SHOT_DIR` 指定截图目录，`SMOKE_PORT` 改端口。
