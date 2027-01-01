# Pagekin Android 移植文档索引

- 工作分支：`feature/pagekin-android`（初始基线 `a9519dd`；2027-01-01 已合并上游 `EthanYoQ/Pagekin` master `ecee544`，Pagekin 1.6.1）
- 规则：只在工作分支修改；不修改 `master`、不向 `master` 合并、不删除远程历史

## 文档

| 文件 | 内容 | 阶段 |
| --- | --- | --- |
| [`01-audit-report.md`](01-audit-report.md) | 源码审计汇总（主进程 / 渲染层 / 数据与 AI） | 1 |
| [`02-tech-selection.md`](02-tech-selection.md) | 技术选型对比（路线、SQLite、向量库、文件系统、网络、Worker） | 2 |
| [`03-architecture.md`](03-architecture.md) | Android 端架构、运行时、启动时序、UI/UX 改造 | 2 |
| [`04-data-migration.md`](04-data-migration.md) | 数据布局、持久化机制、桌面 → Android 迁移设计 | 2 |
| [`05-feature-map.md`](05-feature-map.md) | 功能映射表（原实现 / 依赖 / 兼容性 / 改造方式 / 状态 / 验证） | 2–5，持续更新 |
| [`06-implementation-plan.md`](06-implementation-plan.md) | 六阶段计划与进展、已修复缺陷清单 | 3–5 |
| [`07-test-report.md`](07-test-report.md) | 测试环境、构建验证、自动化冒烟结果、未执行项目 | 5 |
| [`08-known-issues.md`](08-known-issues.md) | 已知问题与限制（环境、功能缺口、数据安全、向量、构建、UI） | 5–6 |
| [`09-build-guide.md`](09-build-guide.md) | 构建与测试命令、环境要求、代码结构速查 | 5–6 |
| [`10-handoff.md`](10-handoff.md) | **会话交接文档**：现状、约束、环境与命令、架构、修复历史、测试、窄屏策略、处理流程、待办、新会话开场清单 | 交接 |
| [`_raw/`](_raw/) | 三份原始审计全文（子代理产出） | 1 |
| [`evidence/`](evidence/) | 手机尺寸仿真测试截图（41 张） | 5 |

## 一句话结论

采用「**Capacitor 7 壳 + WebView 内直接运行原 Electron 主进程代码**」：用兼容层把 `electron`、`better-sqlite3`（→ sql.js）、`node:fs`（→ 内存 VFS + IndexedDB）、`@lancedb/lancedb`（→ 纯 JS 向量存储）、`worker_threads`（→ 进程内）、`fetch`（→ 原生 HTTP 桥）替换掉，渲染层与业务代码原样复用，共注册 **348** 个 IPC 通道。已能真实构建出 `app-debug.apk`，并在 390×844 的 Chromium 手机仿真下跑通「新建作品 → 起笔 → 输入 → 保存 → 重载恢复」「AI 模型配置」「原生 HTTP 协议（含 SSE/取消）」「抽屉/返回键/目录选择」「编辑器撤销替换长文本」。

**未验证/未实现的部分在 [`05-feature-map.md`](05-feature-map.md) 与 [`08-known-issues.md`](08-known-issues.md) 中逐项列出**：没有 Android 真机/模拟器（无 KVM），手机存储访问（`PagekinFs`）仅用 mock 原生桥验证、真机未装 APK 验证；zip（yauzl：epub/docx/项目归档）未实现（写作 Skill 的 zip 导入已支持），代理/MCP 不可用，向量检索未端到端验证，`models.json` 中 API Key 仍为明文等。

**体积与存储**：字体已全部子集化并转为 woff2（`public/fonts` 由约 92 MB 降到 8.2 MB），APK 由 64.9 MB 降到 **15.6 MB**；设置里的「界面字体 / 写作字体」选项已移除，固定使用默认字体。导入手机文档时不再复制副本到应用内 VFS（`/storage/imports/` 启动时清理），文件选择器默认就是手机存储。

## 快速命令

```bash
npx vite build --config vite.android.config.ts   # 构建 dist-android
node scripts/android-sync.mjs                     # 同步到 android/app/src/main/assets/public
cd android && JAVA_HOME=/opt/jdk21 ANDROID_HOME=/opt/android-sdk GRADLE_USER_HOME=/opt/gradle-home ./gradlew assembleDebug --offline
cd .. && node mobile/smoke/drive.mjs              # 其余：native-http / model-config / shell / editor / patch-field / review / device-files / layout-fit
```

> 本环境 `pnpm run` 会因 `package.json` 与未更新的 `pnpm-lock.yaml` 不一致而自动触发 `pnpm install`，**不要**用 `pnpm run` 跑 Android 脚本；用 `npx` / `node` 直接调用（或先在有正常网络的环境执行一次 `pnpm install` 生成锁文件）。
