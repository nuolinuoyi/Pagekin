// 调用 Android Gradle 构建并检查基本环境
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const androidDir = path.join(root, 'android')
const task = process.argv[2] ?? 'assembleDebug'

if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT && !fs.existsSync(path.join(androidDir, 'local.properties'))) {
  console.error('未找到 Android SDK：请设置 ANDROID_HOME 或在 android/local.properties 写入 sdk.dir')
  process.exit(1)
}
if (!fs.existsSync(path.join(androidDir, 'gradlew')) && !fs.existsSync(path.join(androidDir, 'gradlew.bat'))) {
  console.error('android 目录缺少 gradle wrapper，请确认已检出 android/ 目录')
  process.exit(1)
}

const windows = process.platform === 'win32'
const result = spawnSync(windows ? 'gradlew.bat' : './gradlew', [task], {
  cwd: androidDir,
  stdio: 'inherit',
  env: process.env,
  shell: windows,
})
process.exit(result.status ?? 1)
