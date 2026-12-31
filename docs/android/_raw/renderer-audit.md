# Pagekin 渲染层前端源码审计

- 仓库：`/workspace/Pagekin`，分支：`feature/pagekin-android`
- 范围：`/workspace/Pagekin/src`（渲染进程），必要时引用根目录配置
- 方式：只读源码检索/阅读，未运行测试与构建
- 规模：`src` 下约 1194 个文件、约 30.3 万行（ts/tsx/css）；`src/components/stage` 约 270 个文件、约 7.3 万行；`src/components/editor` 70 个文件

## 1. 技术栈与入口

### 1.1 技术栈（来自 `package.json`）

| 层 | 选型 |
| --- | --- |
| UI | React 19.2.5、React DOM 19.2.5、TypeScript 6.0.2 |
| 构建 | Vite 8.2.4、`@vitejs/plugin-react` 6、`vite-plugin-electron` 0.29、`vite-plugin-electron-renderer` 0.14 |
| 桌面壳 | Electron 44.9.3、preload 通过 `contextBridge` 暴露 `window.aiNovelAPI` |
| 状态 | Zustand 5（无 Redux/React Query） |
| 样式 | Tailwind CSS 4.2.2（`@tailwindcss/vite`）+ 手写 CSS 变量体系 + `tailwindcss-animate` |
| 组件基础 | Radix UI（dialog/label/select/separator/slot/tabs/tooltip）、lucide-react |
| 编辑器 | CodeMirror 6（`@codemirror/*` 6.x、`@lezer/highlight`）+ `@uiw/react-codemirror` 4.25.9 |
| 内容渲染 | `react-markdown` 10、`remark-gfm`、`rehype-raw` |
| 其他 | `react-resizable-panels` 4.9 在 `package.json` 中，但 `src` 内未检索到引用；`diff-match-patch`、`clsx`、`class-variance-authority`、`tailwind-merge` |

### 1.2 入口链路

- `index.html`
  - `lang="zh-CN"`，`viewport` 为 `width=device-width, initial-scale=1.0`（`index.html:2-5`）。
  - 首屏内联脚本读取 `localStorage['ai-novel-writer-appearance-v3']` 的 `colorTheme`，给 `<html>` 加 `light/dark/galaxy/paper` 类并设置背景（`index.html:9-25`）。
  - `#root` 内含纯 CSS 初始加载动画，随后加载 `/src/main.tsx`（`index.html:26-122`）。
- `src/main.tsx`（17 行）
  - 第 1-2、11 行：`installMainGenerationTransport(mainGenerationTransport)` 先安装生成通道。
  - 第 5 行：根组件不是 `App`，而是 `RendererStartup`；第 6-8 行依次引入 `paper-ink`、`index.css`、`stage.css`。
  - 第 13-17 行：`createRoot(#root).render(<StrictMode><RendererStartup /></StrictMode>)`。
- `src/components/startup/RendererStartup.tsx`
  - 启动阶段先与主进程 `startup:get-state` / `startup:appearance-ack` 对齐外观（`RendererStartup.tsx:14-17`），再动态 `import('../../App')`（第 21 行）。
  - 仅在 `ipc.isElectron` 时监听 `window:close-requested`（第 56-62 行）；启动失败/磁盘/权限/模型凭据冲突有独立阻断页。
- `src/App.tsx`（185 行）
  - 初始化 locale/每日目标/主题/LLM/最近项目与 `project-service`（`App.tsx:48-56`）。
  - 订阅 `WORKFLOW_COMPLETE`、`FINALIZE_COMPLETE` 全局事件，做 toast 与自动打开下一章（`App.tsx:58-118`）。
  - 全局快捷键仅 `mod+n/o/=/−/0`（`App.tsx:143-166`），负责新建、打开、缩放。
  - 渲染 `<StageRoot><StageShell /></StageRoot>`、导入/导出弹窗、更新提示（`App.tsx:168-184`）。
- `vite.config.ts`
  - `base: './'`；插件：`tailwindcss()`、`react()`、`vite-plugin-electron/simple`、`electronRenderer()`（测试环境除外）。
  - 主进程多入口：`electron/main.ts`、`portable-export-worker.ts`、`project-sqlite-worker.ts`；preload 为 `electron/preload.ts`。
  - 外部化 `better-sqlite3`、`@lancedb/lancedb`、`yauzl`；dev server 固定 `127.0.0.1:5180` 且 `strictPort`。
  - `define` 注入 `__APP_VERSION__`、`__BUILD_DATE__`；vitest 默认配置在同一个文件中（`vite.config.ts:57-72`）。

### 1.3 路由与页面切换

- 未使用 `react-router`（`package.json` 与 `src` 内均无引用），也没有 URL 路由。
- 自研「Stage + Tab」机制：
  - 导航意图：`src/stores/navigation/navigation-intents.ts:4-18` 定义 `stage | resource | run | settings | chapter`，`navigate()` 转发到 `stageNavigate()`。
  - `useStageStore`（`src/stores/navigation/stage-store.ts:42-57`）保存 `sheet/focus/palette/work/proseFind/...` 等壳层状态。
  - 打开页面本质是向 `useEditorStore.tabs` 打开一个 tab：`page-tabs.ts:9-21`、`open-builtin-editor.ts`、`open-draft-tab.ts`。
  - 当前「位置」由 active tab 类型反推：`use-stage-work.ts:186-195`（`useActiveLocation`）。
  - `StageWorkspace.tsx:37-66` 的 `TabContent` 按 `tab.type` 分发到配置、架构、人物、章节、蓝图、版本历史、知识库、剧情、架构文件等组件。
  - `StageShell.tsx` 负责顶栏、左侧 `StageSpine`、中间 `StageWorkspace`、右侧 RunSheet、命令面板、回收站/清空数据弹窗；无项目或 `sidebarView==='home'` 时显示书房。
  - 设置不是路由页，而是 `layout-store.settingsOpen` 驱动的覆盖页（`StageWorkspace.tsx:192`）。
- 结论：页面切换完全依赖 Zustand + tab 状态；Android 侧若保留此模型，可复用，但需要补移动端返回键/页面栈映射。

## 2. 目录结构（`src/components` 一级与 `stage` 二级）

`src/components` 一级目录及职责：

| 目录/文件 | 职责 |
| --- | --- |
| `stage/` | 主工作台壳与全部业务阶段页面（270 文件，约 7.3 万行） |
| `editor/` | CodeMirror 编辑器封装、扩展配置、批注、审稿清单、关系图、架构文件查看器 |
| `settings/` | 模型表单/列表、Prompt/技能/代理/推理策略等设置控件 |
| `characters/` | 定稿角色分组、角色提案选择、待处理关系/状态候选等跨页组件 |
| `dialogs/` | 新建作品、导入小说、导出、清空数据、架构确认等全局弹窗与表单 hook |
| `ui/` | Button/Dialog/Sheet/Menu/Popover/Toast/Tooltip/Input 等基础组件（41 文件） |
| `run/` | 运行失败/恢复、模型调用、审稿等待、finalization toast 等逻辑 |
| `panels/` | 旧侧栏删除、文件打开器、AI 输出失败展示、生成预算诊断 |
| `star-prompt/` | 流程脊上的提示条（SpinePrompt）与引导问卷 |
| `updates/` | 自动更新状态、安装保护、重试 |
| `usage-stats/` | 用量统计提示、内容、行与本地 store |
| `backups/` | `ProjectBackupPanel.tsx` 项目备份入口 |
| `startup/` | 启动门禁、缺失文件助手 |
| `layout/` | `use-window-close-guard.ts` 窗口关闭保护 |
| `pages/` | `knowledge-rebuild-presentation.ts` 知识库重建展示逻辑 |
| 根组件文件 | `ErrorBoundary.tsx`、`CrashPanel.tsx`、`project-session-gate.ts`、各类 notice/action 辅助文件 |

`src/components/stage` 二级目录（业务页面与职责）：

| 目录 | 文件数/职责 |
| --- | --- |
| `library/` | 12：书房/书架、`StageLibrary`、`ShelfBook`、`BookCoverDialog`、`NewWorkDialog`、封面与书架进度 hook |
| `setup/` | 8：作品设定，`StageSetup`、设定字段、故事秘密、风格样本提取 |
| `architecture/` | 6：故事架构，分节编辑（前提/角色/世界观/大纲）与架构生成弹窗 |
| `blueprint/` | 26：章节蓝图，卡片/计划列表、批量生成/批量写作、蓝图恢复、涟漪改稿（ripple）、AI 检查与连续性提示 |
| `chapter/` | 54：章节工作区，`ChapterView`、`ProseDocument`、`ChapterPlan`、`MergeView`、`ReviewSheet`、版本切换、重命名、后处理与恢复候选 |
| `write/` | 8：写作启动弹窗、预检、线程任务、拆分动作 |
| `characters/` | 14：人物名单、人物档案、人物卡、时间线、定稿关系、角色建议 |
| `plot/` | 9：剧情树、叙事线索/伏笔、时间线 |
| `knowledge/` | 9：知识库文档/搜索/索引、参考档案阅读器、同名冲突 |
| `history/` | 8：版本历史、版本 diff、回退确认 |
| `run/` | 19：运行侧页 RunSheet、运行卡、诊断、知识重建/整理卡、导入恢复 |
| `settings/` | 18：设置覆盖页（模型、阶段模型、代理、嵌入/重排、外观、关于）与 `settings-pages.ts` |
| `trash/` | 5：章回收站弹窗与恢复/彻底删除动作 |
| `shared/` | 9：字段 diff、单字段补丁弹层、阶段模型选择、风格草稿审阅、定向补丁 |
| `styles/` | 11 个 CSS：shell/topbar/spine/panel/tabs/palette/library/book-cover/forms/setup/settings |
| 根文件 | `StageRoot/StageShell/StageTopBar/StageSpine/StageWorkspace/StageTabs/StagePalette/StageUpdate`、快捷键、tab 关闭/拖拽、每日目标、退出保护等 |

## 3. 状态管理（`src/stores`）

实际通过 Zustand `create()` 建立的 store（18 个）：

| Store | 职责 |
| --- | --- |
| `useLayoutStore` (`layout-store.ts`) | 侧栏视图、设置开关与分区、新建/导出/导入弹窗状态 |
| `useEditorStore` (`editor-store.ts`) | 多项目 tab 列表、activeTab、dirty/contentRevision、草稿账本、保存结算与退出保存处理器 |
| `useProjectStore` (`project-store.ts`) | 当前项目、最近项目、新建/打开/关闭/删除、配置保存与项目会话 |
| `useDraftStore` (`draft-store.ts`) | 按章缓存草稿元数据与列表、字数缓存、状态变更 |
| `useCharacterStore` (`character-store.ts`) | 角色名单、角色档案、当前状态、头像草稿与编辑账本 |
| `useChapterEphemeralDraftStore` (`chapter-ephemeral-draft-store.ts`) | 按 draft 保存审稿清单、批注等未落盘临时草稿 |
| `useBlueprintRippleDraftStore` (`blueprint-ripple-draft-store.ts`) | 蓝图涟漪改稿提案的接受/过期状态 |
| `useLLMStore` (`llm-store.ts`) | 模型档案、默认/阶段模型路由、连接测试、推理探测与发现 |
| `useWorkflowStore` (`workflow-store.ts`) | 活跃/历史工作流、步骤状态、日志、暂停/取消/续跑与资源冲突 |
| `useWorkflowReasoningStore` (`workflow-reasoning-store.ts`) | 按 run 累积模型推理流文本 |
| `useLocaleStore` (`locale-store.ts`) | 界面语言初始化/切换/持久化，提供 `t` 与三语 `text` |
| `useThemeStore` (`theme-store.ts`) | 主题/字体/缩放，应用 html class 与 Electron 缩放 |
| `useAppearanceStore` (`appearance-bootstrap.ts`) | 启动外观档案的加载、迁移与就绪确认 |
| `useDailyGoalStore` (`daily-goal-store.ts`) | 每日字数目标读取、乐观提交与失败回退 |
| `useStageStore` (`navigation/stage-store.ts`) | 壳层：运行侧页、聚焦模式、命令面板、待处理请求、选区工具条 |
| `useRestoredPublicationStore` (`restored-publication-store.ts`) | 恢复后定稿发布状态缓存 |
| `useKnowledgeRebuildStore` (`knowledge-rebuild-store.ts`) | 由 `project-progress-store.ts` 工厂生成的知识库重建进度（按项目） |
| `useKnowledgeTidyStore` (`knowledge-tidy-store.ts`) | 由同一工厂生成的知识库整理进度（按项目） |
| `createProjectProgressStore` 工厂 (`project-progress-store.ts`) | 通用项目级进度/运行计数工厂（非单例，供上面两个使用） |

`src/stores` 下其余非 store 的状态辅助模块：`editor-discard.ts`、`editor-unsaved.ts`、`unsaved-copy-text.ts`、`unsaved-edits-mirror.ts`、`unsaved-edits-restore.ts`、`project-editor-draft-ledger.ts`、`character-rename-ledger.ts`、`open-builtin-editor.ts`、`open-draft-tab.ts`、`navigation/{stage-navigation,stage-progress,page-tabs,chapter-facts}.ts`。

要点：状态高度集中在编辑器 tab 与工作流；很多业务逻辑写在 `src/services` 而不是 store 内，store 主要保存可恢复 UI/会话快照。

## 4. 业务服务层与 IPC

### 4.1 `ipc-client.ts`

- 唯一传输入口：`window.aiNovelAPI`，由 `electron/preload.ts:6` 的 `contextBridge.exposeInMainWorld` 暴露；接口形状见 `src/shared/desktop-api.ts`。
- `getAPI()` 在非 Electron/未注入时直接抛错（`ipc-client.ts:11-18`），因此渲染层强依赖桌面 preload；Android 需要提供等价 bridge 或替换层。
- 方法：
  - `ipc.invoke(channel, ...args)`：普通通道，结果经 `receivedIpcResult()` 统一解包。
  - `ipc.invokeWithProjectSession(context, channel, ...args)`：项目作用域通道，自动在参数末尾追加 `ProjectSessionContext`（`ipc-client.ts:67-99`）。
  - 项目作用域通过前缀判定：`generation:`、`db:`、`kb:`、`chapter:`、`fs:`、`import-generation:`、`editor-inline:` 等（`ipc-client.ts:31-59`）。
  - `ipc.on/once/send`、`setZoomLevel/setZoomFactor/getZoomLevel`、技能安装/检查方法（`ipc-client.ts:110-180`）。
- 通道类型集中在 `src/shared/ipc-channels.ts`（约 1600 行，含 invoke 与 event 通道）。
- 服务层典型调用：`project-service.ts` 订阅 `globalEventBus` 并在工作流完成后刷新角色/草稿/蓝图；`draft` 保存走 `db:draft-update-content`（`use-draft-actions.ts:283-299`）；恢复候选走 `db:recovery-candidate-update`（`ProseDocument.tsx:34`）。

### 4.2 `src/services/generation` 与工作流目录

- `generation/`（6 个源文件 + 7 个测试）
  - `generation-runtime.ts`：定义 `GenerationRuntime`、`MainGenerationRunHandle`、快照/诊断/推理事件模型，安装全局 transport。
  - `main-generation-transport.ts`：把运行句柄映射到 IPC：`generation:begin/execute/read/cancel/pause/resume/restart/discard-candidate`，并用 `ipc.on('generation:snapshot'|'generation:reasoning')` 订阅流（`main-generation-transport.ts:31-100`）。
  - `generation-harness.ts`、`task-budget-planner.ts`、`prompt-budget-failure.ts`：任务预算、失败分类与生成编排。
- `src/services/workflows/`（顶层 37 个文件 + `commands/` 20 个命令文件）
  - 顶层：`chapter-workflow.ts`、`batch-chapter-workflow.ts`、`directory-workflow.ts`、`import-workflow.ts`、`import-run-orchestrator.ts`、`architecture-workflow.ts`、`planning-material-workflow.ts`、`draft-recovery-workflow.ts`、`structured-batch-executor.ts` 等。
  - `workflow-main-generation.ts`：工作流侧主生成运行时，负责 `begin/resume/restart`、取消、快照回填与 `onRunOpened`。
  - `commands/`：以 `base-command.ts` 为基类的具体生成命令：`generate-draft`、`refine-draft`、`review-chapter`、`finalize-chapter`、`generate-field`、`patch-field`、`architecture`、`directory`、`analyze-style`、`import-novel`、`retitle-chapter`、`blueprint-ripple-patch` 等。
  - 调用链：业务页面 → `useWorkflowStore.startWorkflow(definition)` → `workflows/*` → `workflow-main-generation` → `main-generation-transport` → `ipc` → Electron main；主进程通过事件回流快照/推理文本。
- 其他服务：`project-service.ts`（项目事件总线）、`knowledge-service.ts`、`export-service.ts`、`stats-service.ts`、`architecture-service.ts`、`editor-inline-generation.ts`、`finalization-client.ts`、`resource-protocol.ts`、`prompts/`、`agent/`（写作技能注册与绑定）。

## 5. 编辑器

### 5.1 技术选型

使用 CodeMirror 6，通过 `@uiw/react-codemirror` 包装；没有 Monaco/ProseMirror/TipTap。`@codemirror/lang-markdown` + `@codemirror/language-data` + 自定义 `live-preview` 实现 Markdown 写作模式。

### 5.2 文件与大致行数

| 文件 | 行数 | 说明 |
| --- | ---: | --- |
| `src/components/editor/CodeMirrorEditor.tsx` | 1047 | 编辑器主组件：选区、气泡工具条、AI 动作、批注、保存快捷键、批注审阅 |
| `src/components/editor/codemirror-config.ts` | 251 | 主题、扩展、基础 setup、查找面板本地化、段落/活预览接入 |
| `src/components/editor/live-preview.ts` | 241 | 写作模式活预览装饰与 PaperHead |
| `src/components/editor/use-editor-annotations.ts` | 299 | 批注状态、装饰、同步 |
| `src/components/editor/use-editor-bubble-position.ts` | 499 | 选区气泡定位、避让查找面板、滚动显隐 |
| `src/components/editor/EditorAnnotationPanel.tsx` | 189 | 批注面板 |
| `src/components/editor/InlineAnnotationReview.tsx` | 175 | 行内批改审阅 |
| `src/components/editor/find-panel.ts` / `FindPanel.tsx` | 90 / 81 | CodeMirror 查找面板句柄与 UI |
| `src/components/editor/paragraph-indent.ts` / `prose-tab.ts` | 29 / 37 | 段首缩进扩展 / Tab 行为 |
| `src/components/editor/merge-segments.ts` | 69 | 合并片段选择 |
| `src/components/editor/ArchFileViewer.tsx` | 819 | 架构类文件阅读/编辑页（内部使用编辑器） |

使用 `<CodeMirrorEditor>` 的页面：`stage/chapter/ProseDocument.tsx:102`（恢复候选文档）、`stage/chapter/ChapterView.tsx:271`（章节正文）、`editor/ArchFileViewer.tsx:584`、`stage/blueprint/BlueprintRecovery.tsx:71`。`ReviewSheet`、`ChapterActions` 只引用其类型。

### 5.3 关键配置

- 模式：`mode: 'document' | 'prose'`；正文页面传 `mode="prose"`、`fitContent`、`paragraphIndent`。
- 主题（`codemirror-config.ts:118-177`）：高度 100%，正文 16px/文档 14px，`.cm-content` 最大宽 800px、padding 40px、行高 1.8；颜色取 `--ink/--accent/--accent-soft`；隐藏 activeLine，滚动容器底部留 100px。
- 扩展（`codemirror-config.ts:189-236`）：`search()`（替换查找面板为自研 `FindPanelHandle`）、`EditorView.lineWrapping`、Markdown（prose 模式自定义汉字 `HanRun` 解析）、`livePreview()`、`paragraphIndent`、批注装饰字段、`paperHeadFacet`，可选 `scrollMargins` 兼容 sticky 顶栏。
- 基础 setup（`codemirror-config.ts:238-251`）：关闭行号、折叠、dropCursor、多选区、高亮当前行；`searchKeymap: true`；文档模式开启自动补全，prose 关闭。
- 保存：没有定时写入正式草稿。编辑只调用 `onChange` 更新 `editorStore` 内存 tab；显式保存走按钮或 `Ctrl/Cmd+S`（`CodeMirrorEditor.tsx:953-962`、`use-stage-shortcuts.ts:56-58`）。保存动作由 `use-draft-actions.ts:267-310` 调 `db:draft-update-content`。
- 未保存保护：编辑内容每 3 秒镜像到磁盘（`unsaved-edits-mirror.ts:25,513-539`，`unsaved-edits:write`），仅用于崩溃/退出恢复；退出时通过 `saveDirtyEditorChangesForExit` 调度保存（`editor-store.ts:485` 起）。
- 移动/触摸相关：
  - 有 IME 组合事件处理（`CodeMirrorEditor.tsx:941-942`；`isComposing` 兼容 `keyCode===229`，`shortcut-keys.ts:22-24`）。
  - 有 `onTouchMove` 阻止 Toast 拖拽冒泡（`ui/ToastStack.tsx:235`）。
  - Tab 拖拽明确仅鼠标：`use-tab-drag.ts:150-165` 对 `pointerType !== 'mouse'` 直接返回；触摸仅触发选中。
  - 编辑器本身未见触控/虚拟键盘专属适配（无 `visualViewport`、`virtualKeyboard`、`touchstart` 处理）。

## 6. 样式体系与桌面专属交互

### 6.1 Tailwind 与 token

- Tailwind v4（`tailwindcss@4.2.2` + `@tailwindcss/vite@4.2.2`）：`src/index.css:1-7` 采用 CSS-first 配置 `@import "tailwindcss" source(none)`、`@source "./"`、`@plugin "tailwindcss-animate"`、`@custom-variant dark`。
- 两套 token 并存：
  - `src/index.css:15-105`：`--color-bg/sidebar/panel/text/border/accent/success/...`，含 `.dark` 覆盖；旧组件/Tailwind 类使用（如 `bg-[var(--color-panel)]`）。
  - `src/styles/paper-ink/tokens.css`：以 `.paper-ink` 为根的 `--frame/--surface/--paper/--ink/--accent/--ok/--warn/--danger/--rule/--shadow-*`，含 `[data-theme="dark"]` 与 `:lang(en)` 字体覆盖；`--accent` 浅色 `#2C4A8C`、深色 `#A9BEF0`。
  - 两套强调色不同（index 旧体系 `#B5402C`，paper-ink `#2C4A8C`），移植时需确认目标设计 token，避免混用。
- 字体：`Noto Sans SC` / `Noto Serif SC` / `LXGW WenKai` 等本地字体，`styles/paper-ink/fonts.css`；`--font-writing` 会被主题 store 覆盖。
- 圆角/阴影/字号/间距均为变量（`tokens.css:42-58`）；大量 `color-mix()`（约 87 处）、`:has()`（约 36 处）、`@container`（21 处）。
- `src/index.css:139-163` 与 `stage-shell.css:30-33` 定义全局 `::-webkit-scrollbar`（6px/8px，圆角滑块，hover 变深）；`stage-tabs.css:20` 隐藏 tab 条滚动条。

### 6.2 布局方式

- 固定壳布局，不使用 `react-resizable-panels`：
  - `StageRoot` 外层 `.stage-shell` 全屏 `overflow:hidden`（`stage-shell.css:12-19`）。
  - 顶栏固定高 46px（`stage-topbar.css:2`），带 `-webkit-app-region: drag`（第 8-13 行）。
  - 左侧 `StageSpine` 固定宽 276px（`stage-spine.css:8`）。
  - 中央 `.stage-panel` `flex:1`，`overflow:hidden`；`.stage-body` 为容器查询上下文（`stage-panel.css:1-47`）。
  - 右侧运行侧页 `.stage-sheet-slot` 固定 `--sheet-w: 380px`，宽屏可扩到 620px；容器宽度 < 980px 时改为绝对定位覆盖（`stage-panel.css:71-91`、`tokens.css:56-57`）。
  - 设置、回收站、命令面板通过覆盖层/固定定位呈现：`stage-palette.css:2-17`（固定 580px 面板，`max-width: calc(100vw - 48px)`）、`primitives.css:298-303`（Dialog 480px）。
- 响应式主要依赖 `@container` 和少量 `@media`，集中在业务页内部（knowledge/history/plot/characters/blueprint/chapter/topbar），**没有针对窄屏隐藏/折叠 276px Spine 的规则**。

### 6.3 桌面专属交互代表例

| 类型 | 例子 |
| --- | --- |
| hover 显隐 | tab 关闭按钮默认 `opacity:0`，仅 active/hover/dirty/focus 显示（`stage/styles/stage-tabs.css:92-110`）；全仓约 40 处 `hover:`（仅 `blueprint.css:449` 包在 `(hover:hover) and (pointer:fine)` 内） |
| 右键菜单 | 渲染层未检索到 `onContextMenu`/`contextmenu`，无自研右键菜单；作品/导入菜单为点击触发的锚定层（`ui/Menu.tsx` + `use-anchored-layer.ts`） |
| 拖拽 | tab 重排使用 Pointer Events 且仅鼠标（`stage/use-tab-drag.ts:127-166`）；技能导入用 HTML5 `onDragOver/onDrop`（`settings/SkillImportSection.tsx:205-220`） |
| 快捷键 | `Ctrl/Cmd+K` 命令面板、`Ctrl/Cmd+P` 章节面板、`Ctrl/Cmd+W` 关 tab、`Ctrl/Cmd+S` 保存、`Ctrl/Cmd+F` 查找（`stage/use-stage-shortcuts.ts:18-68`）；`mod+N/O/=/-/0`（`App.tsx:143-166`）；`Esc` 退出聚焦/关浮层（`StageWorkspace.tsx:135-139`） |
| 自定义滚动条 | 全局 6px（`index.css:139-163`）、stage 内 8px 圆角滑块（`stage-shell.css:30-33`）、tab 条隐藏滚动条（`stage-tabs.css:20`） |
| 弹窗/浮层固定尺寸 | Dialog `width:480px; max-width:calc(100vw - 48px); max-height:calc(100vh - 96px)`（`primitives.css:298-303`）；Popover 340px（同文件 195）；Menu `min-width:232px`（199-201）；Sheet 380/620px（163-167）；字段补丁弹层 `min(360px, 100vw-24px)`（`field-patch.css:8-10`） |
| 桌面窗口控制 | 顶栏 `WindowControls` 直接 IPC 调用 `window:minimize/toggle-maximize/close`（`StageTopBar.tsx:26-37`）；`-webkit-app-region` 标题栏拖拽（`stage-topbar.css:8-13`）；窗口关闭守卫 `use-window-close-guard.ts` / `ExitGuardDialog.tsx` |

## 7. 国际化（i18n）

- 语言：`zh-CN`、`en-US`、`ja-JP` 三种界面语言（`src/i18n/types.ts`、`core.ts:7-16`）。
- 结构：
  - `src/i18n/messages/{zh-CN,en-US,ja-JP}.ts` 三份 keyed 词典，各 559 行（约 550 个 key），用于错误/通用文案。
  - `src/i18n/core.ts`：`createTranslator`、`translate`、`LocalizedText`、`selectCopy`、`localize`；`resolveLocale` 只区分 zh/en，`resolveInterfaceLocale` 额外识别 ja（`core.ts:15-21`）。
  - `src/i18n/app-errors.ts`、`update-failure.ts`：错误展示、结果解包与语言选择。
  - `src/stores/locale-store.ts`：从 `config:get` 读取 `config.locale`，否则取系统语言；`setLocale` 通过 `config:set` 保存并回退；`text(zh,en,ja)` 注入组件。
- 使用方式：业务组件大量使用内联三元 `text('中文','English','日本語')`（如 `StageShell.tsx`、`StageTopBar.tsx`），错误与共享文案走 `translate()`/`MessageKey`。`index.html` 固定 `lang="zh-CN"`，运行时由 locale store 设置 `document.documentElement.lang`（`locale-store.ts` 依赖 `setDocumentLanguage`）。
- 维护脚本：`pnpm check:i18n`（`scripts/check-i18n-coverage.mjs`）；测试中有 `i18n/__tests__` 12 个测试校验 key、日语中残留英文、错误文案一致性等。

## 8. 现有测试体系

- 三类运行方式（`package.json:18-21`）：
  - 单测：`pnpm test` → `vitest run`，默认配置在 `vite.config.ts:57-72`，setup 为 `test/setup-locale.ts`、`test/setup-buffer-equality.ts`，每用例超时 60s。
  - 浏览器测试：`pnpm test:browser` → `vitest.browser.config.ts`，Vitest 4 + `@vitest/browser-playwright`，Chromium headless，容器内 `fileParallelism: false`，匹配 `src/**/*.browser.tsx`。
  - 守卫测试：`pnpm test:guards` → `vitest.guards.config.ts`，动态收集「会扫描仓库源码」的测试与 3 个具名守卫文件（`test/guards.ts:38-46`）。
  - 另有 `vitest.settings-browser.config.ts` 单独跑 3 个设置相关浏览器用例；Storybook 7 个 story。
- 文件数量（当前工作区）：
  - `.test.ts/.test.tsx`：336 个。
  - `.browser.tsx`：151 个。
  - 合计 487 个测试文件（`src` 下 482，`test` 下 5；`src/components` 189、`src/services` 139、`src/shared` 89、`src/stores` 46、`src/i18n` 12、`src/__tests__` 6）。
  - `test/guards.test.ts` 含 28 个用例，校验源码扫描规范、异常原文不得入 IPC/说明、旧约定只减不增等。
- 覆盖特点：绝大多数为纯逻辑/状态/契约测试；UI 交互在浏览器测试中挂载真实 DOM/CodeMirror（如 `editor/__tests__/CodeMirrorEditor-generation.browser.tsx` 1404 行、`codemirror-large-doc-count.browser.tsx`）；没有移动端/WebView 测试，也没有视觉回归或真机触摸测试。
- 未验证：本次未执行测试/类型检查；以上为配置与文件清点。

## 9. 移动端适配难点（手机 WebView 优先）

1. **桌面三栏固定布局无法容纳窄屏**  
   `stage-spine.css:8` 固定 `width:276px`，`stage-shell.css:12-19` 全屏 `overflow:hidden`，`stage-frame` 为横向 flex；`StageShell` 仅在书房/聚焦模式隐藏 Spine，没有按宽度折叠的规则。360px 屏上侧栏就会吃掉大部分宽度，中央工作区被压缩甚至不可用。

2. **侧页/面板固定宽度溢出**  
   `tokens.css:56-57` 定义 `--sheet-w:380px`、`--sheet-w-wide:620px`、`--content-min-w:600px`；`stage-panel.css:71-91` 在 <980px 时只改为绝对定位，宽度仍为 380px，且 `clamp(380px, 100cqw - 600px, 620px)` 在窄容器下会落到下限 380px，360px 屏必然超出。章节内 Review/AI 侧栏也有 `width:300px`/`min-width:260px`（`chapter.css:84,170`）。

3. **键盘快捷键是主要操作路径，WebView 缺少实体键盘**  
   命令面板 `Ctrl/Cmd+K`、章节跳转 `Ctrl/Cmd+P`、保存 `Ctrl/Cmd+S`、关 tab `Ctrl/Cmd+W`、查找 `Ctrl/Cmd+F`、退出聚焦 `Esc` 均绑定在 window（`use-stage-shortcuts.ts:18-68`、`App.tsx:143-166`、`CodeMirrorEditor.tsx:943-962`）。Android 上部分操作有按钮替代，但快捷键提示（`kbd`、`commandLabel`）和焦点流程仍按桌面设计，且没有返回键/软键盘「完成」映射。

4. **hover 才能发现的控件不适合触屏**  
   非 active tab 的关闭按钮默认透明（`stage-tabs.css:92-110`），只能通过 hover 或先激活看到；约 40 处 `hover:`，只有一处使用 `hover:hover` 媒体查询（`blueprint.css:449`），多数在触屏上会粘滞或无法触发。字段/行内操作也大量依赖 hover 高亮。

5. **拖拽交互缺失或仅支持鼠标**  
   Tab 重排明确拒绝非 mouse 指针（`use-tab-drag.ts:150-151`）；技能导入依赖 `onDragOver/onDrop`（`SkillImportSection.tsx:205-220`），手机上无法拖入文件/文件夹（虽然有「选择文件」按钮，但文件夹拖放路径无替代）。

6. **100vh + overflow:hidden，未处理软键盘与安全区**  
   `index.css:113-123` 让 `html/body/#root` 100% 高度且 `overflow:hidden`；Dialog/Toast/Sheet 用 `100vh`/`calc(100vh - ...)`（`primitives.css:300,331`、`stage-panel.css`），全仓未检索到 `dvh`、`env(safe-area-inset-*)`、`visualViewport`。Android 软键盘弹出会压缩/遮挡编辑区与底部操作，刘海/手势条也没有安全区留白。

7. **编辑器浮动工具条假设桌面视口**  
   选区气泡用 `window.innerWidth/innerHeight` 计算固定坐标（`use-editor-bubble-position.ts:67-80,101-105`），CSS 为 `position:fixed`（`chapter.css:1206-1215`）；软键盘出现时 `innerHeight` 不一定反映 visual viewport，气泡可能被键盘遮住或错位。CodeMirror 主题 `.cm-content` `padding:40px`、`maxWidth:800px`（`codemirror-config.ts:133-141`）在手机上左右空间浪费明显。

8. **触控目标与信息密度偏桌面**  
   Tab 关闭按钮 22px（`stage-tabs.css:92-96`），小号按钮 28px、图标按钮 36px、菜单项 34px（`primitives.css:31,80,199-201`），顶栏仅 46px 且内含 28px 控件（`stage-topbar.css:2`，`StageTopBar.tsx:54-59`）。多数点击目标低于 Android 推荐的 48dp，且 4px 间距、密集三栏/两栏（知识库 `grid-template-columns:272px 1fr 340px`，`knowledge.css:8`；<680px 仍保留 `200px 1fr`，`knowledge.css:613-616`）。

9. **依赖较新的 WebView CSS 能力**  
   全仓使用 21 处 `@container`（如 `stage-panel.css:85`、`knowledge.css:595/613`、`characters.css:749`）、约 87 处 `color-mix()`（`tokens.css:70-80`）、36 处 `:has()`（`stage-topbar.css` 等多处）、1 处 `@starting-style`（`primitives.css:288`）。Android System WebView 版本偏旧（Chrome <105/111）时会丢失颜色、容器查询布局与 `:has` 选择器，界面直接错乱。

10. **Electron 专属窗口与桥接能力**  
    `WindowControls` 调用 `window:minimize/toggle-maximize/close`（`StageTopBar.tsx:26-37`），标题栏用 `-webkit-app-region:drag`（`stage-topbar.css:8-13`），`RendererStartup` 与 llm/项目/文件对话框依赖 `window.aiNovelAPI`（`ipc-client.ts:11-18`、`RendererStartup.tsx:14-17`）。Android WebView 无这些通道与窗口语义：按钮会无响应或需隐藏，标题栏拖拽区可能拦截触摸，文件选择/导出/备份等 `dialog:*`、`fs:*` 调用全部需要替换实现。

**优先级建议（基于源码事实）**：先处理 1/2/6/10（布局、固定宽度、视口、Electron 桥接），再处理 3/4/5（无键盘、hover、拖拽），最后补 7/8/9（编辑器气泡、触控尺寸、WebView 版本基线）。现有测试均为桌面 Chromium/Node 环境，建议新增窄视口与触摸事件层的浏览器测试（当前无 `browser` 视口/移动端模拟配置，`vitest.browser.config.ts:36` 只有 `{ browser: 'chromium' }`）。
