# Android 端构建与测试说明

- 基线：`a9519dd`（Pagekin 1.6.1）
- 目标：把 Electron 渲染层 + 主进程逻辑打包到 Android WebView（Capacitor 7），产出可安装的 `app-debug.apk`

## 1. 环境要求

| 工具 | 版本 | 说明 |
| --- | --- | --- |
| Node.js | ≥ 22.15（本环境 22.22.3） | 与原项目一致 |
| pnpm | 任意可用版本（本环境 12.16.1） | 见下方依赖安装 |
| JDK | **21**（AGP 8.7.2 要求；JDK 20 会失败） | 本环境用 `/opt/jdk21`（Temurin） |
| Android SDK | `platforms;android-35`、`build-tools;35.0.0`、`build-tools;34.0.0`、`platform-tools` | `ANDROID_HOME=/opt/android-sdk` 或 `android/local.properties` 写 `sdk.dir=` |
| Gradle | 8.11.1（wrapper 自带，镜像 `services.gradle.org`/腾讯镜像） | 本环境用 `GRADLE_USER_HOME=/opt/gradle-home` 规避机器级 init 脚本问题 |
| 浏览器（仅测试） | Chromium（Playwright 缓存或 `CHROME_PATH`） | 只用于手机仿真冒烟 |

## 2. 前端（Android 构建）

> **注意**：本仓库的 `pnpm-lock.yaml` 尚未同步新增依赖（见注意事项 1），此时执行 `pnpm run ...` 可能触发 pnpm 自动 `install`。在本环境请直接用 `npx` / `node` 调用；正常网络环境先完成一次 `pnpm install` 后也可以用 `package.json` 里的 `android:build` / `android:sync` / `test:android` 脚本。

```bash
# 1) 构建 Android 端 Web 产物到 dist-android/
npx vite build --config vite.android.config.ts

# 2) 同步到 Capacitor 资源目录 android/app/src/main/assets/public/
node scripts/android-sync.mjs
```

`vite.android.config.ts` 的要点：

- `root: mobile`、`outDir: dist-android`、`publicDir: public`（字体等静态资源原样复制）。
- `resolve.alias` 把所有 Node 内置模块与 `electron`、`better-sqlite3`、`@lancedb/lancedb`、`apache-arrow`、`yauzl` 等替换到 `mobile/runtime/*`。
- 相对导入的 `project-sqlite-host`、`vector-store`、`lance-database`（仅当 importer 在 `electron/` 下）重定向到 `mobile/runtime/*`。

## 3. 打包 APK

```bash
export JAVA_HOME=/opt/jdk21
export ANDROID_HOME=/opt/android-sdk
export GRADLE_USER_HOME=/opt/gradle-home   # 如果 ~/.gradle 的 init.gradle 有问题

# 方式一：调用封装脚本（build → sync → gradlew 依次执行）
npx vite build --config vite.android.config.ts && node scripts/android-sync.mjs && node scripts/android-gradle.mjs assembleDebug

# 方式二：进入 android 目录直接跑 gradle
cd android && ./gradlew assembleDebug --offline
```

产物：

```
android/app/build/outputs/apk/debug/app-debug.apk
```

- 包名：`com.pagekin.android`，versionName `1.6.1`，minSdk 23，targetSdk/compileSdk 35。
- 本环境构建结果：见 [`07-test-report.md`](07-test-report.md)。
- Release 包：`android/app/build.gradle` 目前未配置签名（Debug 可安装）；发布前需加 `signingConfigs` 并执行 `./gradlew assembleRelease`。

## 4. 自动化冒烟测试（手机尺寸 Chromium 仿真）

```bash
# 逐个执行（每个约 15–35 秒）
node mobile/smoke/drive.mjs        # 新建作品 → 起笔 → 输入 → 保存 → 重载 → 重新打开
node mobile/smoke/native-http.mjs  # 原生 HTTP 桥协议（mock 桥）
node mobile/smoke/model-config.mjs # AI 模型配置（内置 mock LLM 服务）
node mobile/smoke/shell.mjs        # 抽屉 / 返回键 / 目录面板 / 模型表单
node mobile/smoke/editor.mjs       # 撤销重做 / 选区替换 / 2 万字长文本保存
node mobile/smoke/device-files.mjs # 手机存储浏览 / 导入（不落副本）/ 导出（mock PagekinFs）

# 或（锁文件已同步的环境）pnpm run test:android 串行执行
```

说明：

- 测试脚本启动本地静态服务器托管 `dist-android/`，用 Playwright 的 Chromium（390×844、`isMobile`、`hasTouch`）模拟手机。
- `CHROME_PATH` 未设置时默认 `/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`；换机器时请指向本机 Chromium/Chrome。
- 测试脚本写入的截图默认在 `/tmp/pagekin-shots/`（可用 `SHOT_DIR` 覆盖）；本轮已复制的证据在 [`evidence/`](evidence/)。
- 这些脚本**不是**真机测试：没有 Android 设备/模拟器，所有结论限「Chromium 手机仿真 + 构建成功」。

## 5. 静态验证

```bash
# 桌面端 TypeScript（8GB 沙箱需给足堆，默认会 OOM）
NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit    # 本环境 exit 0

# APK 内容检查
unzip -l android/app/build/outputs/apk/debug/app-debug.apk | grep -E "assets/public/index.html|sql-wasm"
```

## 6. 代码结构速查

| 路径 | 作用 |
| --- | --- |
| `vite.android.config.ts` | Android 端 Vite 配置（入口、别名、模块重定向） |
| `mobile/index.html`、`mobile/main.tsx` | 入口页与启动脚本（先 boot 主进程兼容层，再加载 `src/main`） |
| `mobile/mobile.css` | 移动端样式（安全区、抽屉、软键盘、编辑器） |
| `mobile/runtime/vfs.ts`、`fs.ts` | 内存 VFS + IndexedDB 持久化、`node:fs` 兼容层 |
| `mobile/runtime/sqlite.ts` | `better-sqlite3` 兼容层（sql.js 同构同步 API） |
| `mobile/runtime/electron-shim.ts` | `electron` 模块（app/ipcMain/BrowserWindow/dialog/safeStorage…） |
| `mobile/runtime/node-shims.ts` | `crypto/os/util/module/url/zlib/stream/...` 等 Node 内置 |
| `mobile/runtime/native-http.ts` + `android/.../NativeHttpBridge.java` | 原生 HTTP 桥（SSE、abort、跨域） |
| `mobile/runtime/vector-store.ts`、`lance-database.ts` | LanceDB 纯 JS 替代（JSON 向量 + 暴力检索） |
| `mobile/runtime/project-sqlite-host.ts` | 原 worker 的进程内实现 |
| `mobile/runtime/ui-shell.ts`、`dir-picker.ts` | 抽屉、返回键、软键盘同步、文件选择面板（默认手机存储）、保存按钮 |
| `android/app/src/main/java/com/pagekin/android/` | `MainActivity`（返回键 / JS 桥注入）、`NativeHttpBridge`、`NativeFsBridge`（手机存储文件桥 `PagekinFs`） |
| `mobile/smoke/*.mjs` | 手机仿真冒烟测试 |

## 7. 注意事项

1. **锁文件**：本环境 npm 源受限，依赖是用镜像 tarball 手工装入 `node_modules` 的，`pnpm-lock.yaml` 未同步；在正常网络环境请执行一次 `pnpm install` 并提交锁文件。
2. **Gradle 初始化脚本**：本机 `~/.gradle/init.gradle` 有语法错误会让 Gradle 构建失败，使用 `GRADLE_USER_HOME=/opt/gradle-home` 绕开；这不是仓库问题。
3. **不需要 Electron 构建**：`pnpm run build` 是桌面端产物，不参与 Android 构建。
4. **不要提交 `dist-android/`、`android/app/build/`、`android/local.properties`**（已在 `.gitignore`）。
5. **字体是子集化的 woff2**：`public/fonts` 里只有 8 个 woff2（约 8.2 MB，原 ttf 约 92 MB），`src/styles/paper-ink/fonts.css` 指向这些 woff2。字符集为 GB2312 的 6763 个汉字 + 中文标点 + 拉丁字母/数字 + 平假名/片假名；如需换字体或扩大字集，用 `pyftsubset <原字体>.ttf --output-file=<名字>.woff2 --flavor=woff2 --unicodes-file=<字符表> --layout-features='*' --no-hinting` 重新生成（字符表可由 Python 按 GB2312 编码枚举得到）。
6. **APK 打包请用 `./gradlew clean assembleDebug`**：增量打包会把旧条目残留在 APK 里（只增不减），体积异常时先 clean。
