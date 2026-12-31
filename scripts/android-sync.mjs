// 把 Android 端 Web 构建产物复制到 Capacitor 资源目录
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'dist-android')
const target = path.join(root, 'android', 'app', 'src', 'main', 'assets', 'public')

if (!fs.existsSync(source)) {
  console.error('找不到 dist-android，请先执行 pnpm run android:build')
  process.exit(1)
}
fs.rmSync(target, { recursive: true, force: true })
fs.mkdirSync(path.dirname(target), { recursive: true })
fs.cpSync(source, target, { recursive: true })
console.log(`已同步到 ${path.relative(root, target)}`)

const configSource = path.join(root, 'capacitor.config.json')
const configTarget = path.join(root, 'android', 'app', 'src', 'main', 'assets', 'capacitor.config.json')
fs.copyFileSync(configSource, configTarget)
console.log(`已同步 ${path.relative(root, configTarget)}`)
