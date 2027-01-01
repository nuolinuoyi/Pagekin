# 已知问题与限制清单

- 版本：对应 Pagekin 1.6.1（2027-01-01 合并上游 master `ecee544`）+ Android 移植分支 `feature/pagekin-android`
- 说明：只列真实存在的问题与限制，不把「未验证」写成「通过」

## A. 环境与验证缺口（最高优先级）

| 编号 | 问题 | 影响 | 当前状态 / 建议 |
| --- | --- | --- | --- |
| A-1 | **没有 Android 真机，也没有可运行的模拟器**（沙箱无 `/dev/kvm`，未安装 system-image / emulator） | 所有验证都是 390×844 Chromium 手机仿真 + 静态 APK 检查；**不能**声称真机已通过 | 需要在真实 Android 设备上安装 `android/app/build/outputs/apk/debug/app-debug.apk` 做一轮冒烟；重点核对 WebView 版本、IndexedDB 持久化、原生 HTTP 桥、软键盘行为 |
| A-2 | 中文输入法（IME）的**组合输入/候选词**未验证 | 只验证了直接输入中文文本（Playwright 键盘输入）；真实 Gboard/Pinyin 的 composition 行为未测试 | 需要真机验证；CodeMirror 6 本身支持 IME，但 WebView 版本差异大 |
| A-3 | 声音/震动/原生通知未验证 | 应用内 notification 走 shim 空实现 | 低优先级 |
| A-4 | 旧版桌面测试（vitest / browser test）未在本环境全量运行 | 本次改动没有改 `src/`、`electron/` 业务代码；桌面 `tsc --noEmit` 通过 | 合并前建议在 CI 跑原测试 |

## B. 功能缺口（Android 上尚未实现）

| 编号 | 功能 | 现象 | 原因 | 后续方向 |
| --- | --- | --- | --- | --- |
| B-1 | 导入旧项目 / 导入小说（zip） | ~~`yauzl` 路径（`.ainovel` 归档、epub、docx）解压失败~~ **已修复**：`mobile/runtime/yauzl.ts` 用 `fflate` 重写（`fromBuffer`/`fromRandomAccessReader`、ZIP64、data descriptor、stored+deflate、entry 元数据与流式读取），配套补 BigInt Stats、硬链接、回调式 `fs.read`、`Readable.from`。写作 Skill 的 zip/文件夹导入、项目归档的导出与恢复已在界面端到端验证；EPUB 与 DOCX 的 zip 层在隔离用例（真实样例包）中逐条读取通过，但「选 EPUB/DOCX 文件」的界面流程未在手机仿真里点过 | 剩余：导入小说/样章选择器的界面回归未做；整目录迁移见 B-2 | 装新 APK 后建议实际各导入一份 epub 与 docx 确认 |
| B-2 | 桌面 → Android 数据迁移 | 手机存储可浏览、单个文件可直接读取（不落应用内副本），但还没有「导入整个 `.ai-novel` 目录」的入口 | 只有单文件选择，没有目录导入通道；设计见 `04-data-migration.md` | 用 `PagekinFs.list` 遍历目录并复制进 VFS，再走 `project:open` |
| B-3 | 备份 / 导出 | ~~项目归档（`.ainovel` zip）写入/恢复不可用~~ **已修复**：导出改为进程内运行（`mobile/runtime/portable-export-host.ts`，避开 `worker_threads` 与 `SharedArrayBuffer`），恢复走新 `yauzl` 兼容层与 BigInt 文件身份校验；`archive.mjs` 已验证导出成功、存档落盘、恢复出「作品-恢复副本」目录。导出文本（Markdown/TXT）写手机目录、导出目录读穿透均可用 | 归档临时目录/大文件（>4GB 的 ZIP64 归档）未在真机测 | 如需再稳可加导出中断（取消）按钮的回归 |
| B-4 | 网络代理设置 | 设置项可见，但原生 HTTP 桥不读取 HTTP 代理配置 | `HttpURLConnection` 默认走系统网络；没有连接项目代理配置 | 在 `NativeHttpBridge` 里按设置创建 `Proxy` 或使用 OkHttp；未实现 |
| B-5 | MCP 服务 | 依赖 `child_process` 启动外部 MCP 进程 | 子进程 shim 不具备该能力 | Android 上需要内嵌 MCP 客户端或禁用；当前未实现 |
| B-6 | ~~保存时机~~（已修复） | 原为“桌面依赖 `Ctrl+S`，Android 只有「保存」按钮”；现已加 3 秒自动保存（编辑器 Ctrl+S / 设定等页面点「保存」）、切后台补一次；IME 组合输入与弹窗打开时跳过 | 3 秒轮询是移动壳层补丁，不是原渲染层的状态机；保存失败会继续显示「未保存」，不会反复弹错误 | 若后续要更细粒度（如停止输入 0.8 秒再存、离开页面前存），可在渲染层加 debounce |
| B-7 | 页面 window 控制（最小化/最大化/关闭） | 按钮被隐藏，通道是空操作 | 手机没有窗口概念 | 合理替代 |
| B-8 | 更新器 | `update:*` 返回 idle，无检查更新能力 | Android 没有 electron-updater | 后续可接入应用商店或自建更新 |
| B-9 | 桌面专属快捷键（Ctrl+K / Ctrl+F / Ctrl+Z 等） | 软键盘不可用；外接键盘可用 | 无键盘 | 部分页面有替代按钮；其余未做 |

## C. 数据与安全

| 编号 | 问题 | 影响 | 建议 |
| --- | --- | --- | --- |
| C-1 | `models.json` 中 API Key 明文（与原桌面一致） | 读取 WebView IndexedDB / 应用数据备份可拿到 Key | 短期依赖 Android 应用沙箱；中期改为 `safeStorage` 包装或 Keystore 加密 |
| C-2 | `safeStorage` 为本地 shim（固定 key + SHA-256 计数器 XOR 流，前缀 `pk1:`） | 只防明文读取，不是真加密；桌面端 `pk1:` 数据无法在 Android 解开，反之亦然 | 若要让桌面与 Android 互通需同一系统密钥；Android 上建议接 `AndroidKeyStore`（AES-GCM） |
| C-3 | `window.__pagekinDebug`（invoke/readFile/writeFile/list/flush/channels）在构建产物中保留 | 任何能执行 JS 的上下文（仅 WebView 内部）可读写 VFS | 若担心调试面可加开关（如 `PK_DEBUG=1` 或仅 debug 构建） |
| C-4 | VFS 持久化依赖 IndexedDB | 应用数据被清除 / WebView 数据清空会丢；**没有显式备份/恢复** | 与 B-2/B-3 一起补导出备份 |

## D. 向量检索（LanceDB 替代）

| 编号 | 问题 | 影响 | 建议 |
| --- | --- | --- | --- |
| D-1 | 用 `.ai-novel/mobile-vectors.json` 替代 LanceDB（JSON 文件 + 暴力检索） | 大数据量下检索慢、整份 JSON 全量读写 | 小规模项目可用；后续可按需换 WASM 向量索引 |
| D-2 | `optimize` 为空操作；`checkout/restore` 只保留版本号 | 版本回退语义弱化 | 按需补足 |
| D-3 | **向量检索没有端到端验证** | 只有 `vite build` 通过 + 子代理自测（其自测结果未在本环境重放） | 需要设置 embedding 模型（可用 mock）后，在浏览器环境走一遍「建知识库 → 嵌入 → 搜索」 |
| D-4 | 迁移后的老库 lancedb 目录在 Android 会被忽略 | 历史向量需重建 | 导入时触发重建（与 B-2 一起做） |

## E. 构建与工程

| 编号 | 问题 | 影响 | 建议 |
| --- | --- | --- | --- |
| E-1 | `pnpm-lock.yaml` 未更新（依赖是手工从镜像下载 tarball 装入 `node_modules` 并手工写 `package.json`） | `pnpm install --frozen-lockfile` 在干净环境会失败；CI 复现需重新生成锁文件 | 在能访问 npm registry 的环境执行一次 `pnpm install` 并提交锁文件 |
| E-2 | `vite.android.config.ts` / `mobile/` 不在根 `tsconfig.json` 的 `include` 中 | 新增代码没有类型检查保护 | 可新增 `tsconfig.mobile.json` 并接入检查 |
| E-3 | ~~APK 约 65 MB（字体 92 MB）~~ **已解决**：字体子集化（GB2312 6763 汉字 + 标点 + 拉丁 + 假名）并转 woff2，`public/fonts` 8.2 MB，APK **15.6 MB**；设置里的字体选择项已删除 | 子集不含 GB2312 以外的生僻字，遇到时会回退系统字体（可能字形不一致）；若后续要更全字集需重新子集化 | 换字体或扩大字集时按 `09-build-guide.md` 的 `pyftsubset` 命令重新生成 |
| E-4 | `dist-android`、`android/app/build`、`android/app/src/main/assets/public` 是构建产物（已在 `.gitignore` 忽略） | 仓库不包含 APK | 发布时用 CI 产物或 `docs/android/` 中的构建说明自行构建 |
| E-5 | `npx tsc --noEmit` 需要 `NODE_OPTIONS=--max-old-space-size=5120`（8GB 沙箱默认堆会 OOM） | 本环境已通过（exit 0），CI 需给足内存 | 见构建说明 |
| E-6 | 图标/启动图由 `build/icon.png` 生成 | 未做各厂商自适应图标细调 | 可接受 |
| E-7 | `gradle` 构建需要 JDK 21 与 AGP 8.7.2；本环境原 JDK 20 会在 `compileSdk` 时失败 | 已改用 `/opt/jdk21` + `GRADLE_USER_HOME=/opt/gradle-home` 规避根目录 `~/.gradle/init.gradle` 语法错误 | 见构建说明 |

## F. UI/UX 细节

| 编号 | 问题 | 影响 | 建议 |
| --- | --- | --- | --- |
| F-1 | 编辑器提示仍显示「可以直接改正文，Ctrl S 保存」 | 手机用户看到 Ctrl S 提示 | 文案可按平台改（如 Android 显示「点右侧保存」）；当前以触屏按钮兜底 |
| F-2 | 宽屏（>900px，如平板横屏）仍走桌面布局 | 平板体验未专门适配 | 可在后续加平板断点 |
| F-3 | 长文本（2 万字）可编辑保存，但滚动/输入延迟未测真机 | 手机性能差异大 | 真机停留测试 |
| F-4 | 部分 Radix popper / toast 的触屏命中区域未逐一核对 | 可能有小按钮难按 | 真机走查 |
| F-5 | 知识库手机页在 ≤620px 改为单栏（列表 ↔ 原文切换），断点以下不显示桌面三栏的「在资料里查找」与原文同屏 | 桌面端行为不变；手机需先返回列表再用底部查找 | 如需要可在后续把查找做成顶栏入口 |
| F-6 | 文件选择列表用的是脚本接管的触摸滚动（非原生惯性），只覆盖选择面板 | 惯性手感比原生略轻；其他被 Radix Dialog 盖住的滚动区域若出现同样滑不动，需要同样处理 | 如遇其它弹窗内滚动失效，按 `dir-picker.ts` 的 `bindTouchScroll` 方式补 |
| F-7 | 角色规划模板冲突已修，但模型仍可能不遵守 `{"slots":[...]}` 合同（例如自行加字段） | 仍会报「生成的 角色名单无效」；错误说明只显示通用文案，不显示具体哪条校验失败 | 如需更强容错可在清单阶段加一次「按合同重写」的重试（同结构化批次的语法修复思路），并保留原始输出供排查 |
| F-8 | 蓝图页在 ≤620px 改为单栏（章节列表 ↔ 章节卡片），桌面端双栏不变；列表页顶部只保留「写第 N 章 / AI 生成蓝图 / 更多」，AI 检查与批量创作在「更多」菜单里；卡片内「按指令微调本章」也在卡片「更多」菜单里 | 手机上需要多点一步找 AI 检查与微调 | 若真机觉得隐藏过深，可把 AI 检查改回图标按钮 |
| F-9 | 移动端 `crypto.scryptSync` 用 `@noble/hashes/scrypt` 纯 JS 实现（N=16384/r=8/p=1），只在模型推理探测的 API Key 超时标记哈希里用到 | 首次计算可能比 Node 慢（数十到数百毫秒，真机未测）；`createCipheriv/createDecipheriv` 仍是抛错桩 | 如真机察觉模型配置保存卡顿，可改成分块异步或原生桥 |
