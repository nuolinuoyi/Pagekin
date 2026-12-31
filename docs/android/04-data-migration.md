# Pagekin Android 数据模型与迁移说明

## 1. 数据布局对照

| 数据类型 | 桌面端位置 | Android 端位置 | 兼容性 |
| --- | --- | --- | --- |
| 全局配置 `config.json` | `appData/ai-novel-writer/generations/<uuid>/config.json` | 虚拟文件系统 `/home/pagekin/.config/ai-novel-writer/generations/<uuid>/config.json` | 同格式，同代码 |
| 模型配置 `models.json` | 同上目录 | 同上 | 同格式（为兼容原代码保留明文 `apiKey` 字段） |
| 最近项目 `recent-projects.json` | 同上 | 同上 | 同格式 |
| 作品目录 | 用户选择的任意文件夹 | `/storage/projects/<作品名>`（应用私有存储内的虚拟路径） | 结构一致 |
| 作品清单 `.ai-novel/project.json` | ✓ | ✓ | 同格式，`project-data-locator` 原校验逻辑生效 |
| 作品数据库 `.ai-novel/project.db` | SQLite（better-sqlite3，WAL） | SQLite 字节（sql.js 内存库导出，无 WAL 文件） | **文件格式完全相同**（SQLite 3 单文件），可直接互换 |
| 迁移 `user_version` / M00–M14 | ✓ | ✓（同一套 `electron/migrations`） | 完全一致 |
| 知识库文本块 + 向量 `.ai-novel/lancedb/` | LanceDB 表 | `.ai-novel/mobile-vectors.json` | 逻辑等价，物理格式不同 |
| 向量空间注册 `embedding-spaces.json` | ✓ | ✓ | 同格式（模型指纹、维度、空间代数一致） |
| 知识副本 `knowledge-copies/*.json` | ✓ | ✓ | 同格式 |
| 头像/封面/提示词/技能 | `.ai-novel/{avatars,cover,prompts,skills}` | 同路径 | 同结构 |
| 定稿实体稿 `第N章 标题.txt` | 作品根目录 | 作品根目录 | 同结构 |
| 未保存编辑镜像 | `.ai-novel/.../unsaved-edits` | 同路径 | 同代码 |

## 2. Android 端数据持久化机制

1. **虚拟文件系统（VFS）**：内存 `Map<绝对路径, 节点>`；每次写入后 120ms 防抖把脏路径增量写入 IndexedDB 库 `pagekin-vfs` 的 `nodes` 表（值包含文件字节、时间戳、权限位、inode）；`visibilitychange(hidden)`、`pagehide` 时立即落盘。
2. **SQLite（sql.js）**：每个 `.db` 文件打开时读入内存；写语句执行后 200ms 防抖导出整库回写到 VFS；`close()`（切换作品、关闭项目）与 `pagehide` 时立即导出。
3. 二者共同构成「本地优先」：数据全部在应用私有目录（Android 应用沙箱），不依赖网络与外部存储权限。

**异常退出**：最多丢失最后一个防抖窗口（≤200ms）内的 SQLite 写入与 ≤120ms 的 VFS 写入。由于 SQLite 整库导出是原子替换文件内容，不会出现半个数据库文件；重新打开时按 `user_version` + `sqlite_master` 指纹校验，与原实现一致。

## 3. 从桌面 Pagekin 迁移到 Android 的方案与现状

### 3.1 设计路径（按可行性排序）

**路径 A：数据库 + 资源文件整体导入（目标方案，尚未在 UI 中接通）**

1. 桌面端关闭作品，复制整个 `<作品>/.ai-novel/`（至少 `project.json` 与 `project.db`；知识库可只带 `knowledge-copies/`，向量在 Android 端重建）。
2. Android 端通过系统文件选择器（SAF，`ACTION_OPEN_DOCUMENT`）选中 `project.db`（或一个 zip 包）。
3. 在 `/storage/projects/<新作品名>/.ai-novel/` 下写入 `project.db`、`project.json`（如缺失按当前 `storageFormat/storageVersion` 生成并保留 `projectId`）。
4. 调用原 `project:open` 流程：`project-sqlite-migration` 校验/升级 schema（当前 latest=15），失败时保持原文件不动并备份为 `project.db.bak`。

现状：第 2 步已具备文件访问能力——`NativeFsBridge`（`window.PagekinFs`）提供手机共享存储的浏览/读取，选择面板默认在手机存储，选中的文件直接由 `PagekinFs` 读出内容交给业务（不再复制进 VFS `/storage/imports/`，旧副本启动时清理）；但「整个 `.ai-novel` 目录导入」尚无入口（zip 解压仍是桩）。第 3、4 步依赖的原代码链路已就绪（`project-sqlite-migration`、`project:open` 在 Android 运行时里可用）。

**路径 B：`.ainovel` 归档导入导出**

原实现的归档读者依赖 `yauzl`（Node 流式 ZIP + 文件描述符随机读），写入端同样是 Node 流；Android 端 `yauzl` 目前是抛错桩，所以「导出归档」「导入归档」在 Android 端会失败并提示。要打通需要把 `mobile/runtime/yauzl.ts` 换成基于 `fflate`（已引入依赖）的纯 JS 实现，或改为在 Java 层做 zip。

**路径 C：应用内数据导出备份（建议后续实现）**

直接导出 `project.db` + `knowledge-copies` + 配置 JSON 为一个 zip 到 SAF 目标，作为「备份/恢复」的最小可用形态。

### 3.2 已完成的迁移相关验证

- 新建作品：原 `project:create` 全流程在 Android 运行时中执行成功（创建目录、`project.json`、`project.db`、执行 M00–M14 迁移、写入 `project_core`），说明数据库初始化与迁移链在 sql.js 上可工作。
- 数据库文件：把 VFS 中的 `project.db` 取出用 Python `sqlite3` 打开验证：`user_version = 15`、`PRAGMA integrity_check = ok`、表/视图 60 个（见 `07-test-report.md` 的 `drive.mjs`）。
- 正文读写与持久化：写入正文 → 保存 → 页面重载 → 重新打开作品，正文与字数完整恢复（`07-test-report.md`）。
- **未验证**：桌面文件 → Android 的实际导入（SAF/zip 尚未实现）、桌面旧库升级迁移在 Android 端执行、向量检索（纯 JS 向量存储未做端到端测试，见 `08-known-issues.md` D-3）。

## 4. 数据安全约定

- 迁移/导入前先备份原文件（`*.bak.<timestamp>`），失败不删除原数据——原 `project-sqlite-migration` 的 staging 逻辑已包含，Android 端沿用。
- 不将用户数据上传到任何未授权服务；AI 请求只发往用户自己配置的模型服务地址。
- 令牌与 API Key 不写入源码、不写入 git 提交记录。
- 保留 `LICENSE`（GPL-3.0）与 `CITATION.cff`，新增依赖均为 MIT/Apache-2.0/BSD 兼容许可（Capacitor MIT、sql.js MIT、fflate MIT、buffer MIT、@noble/hashes MIT）。
