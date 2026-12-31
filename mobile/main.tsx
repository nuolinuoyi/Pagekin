// Android 端入口：先启动移动端主进程兼容层，再挂载原渲染层
import './mobile.css'
import { bootMobileMain } from './runtime/boot'
import { installUiShell } from './runtime/ui-shell'

document.documentElement.classList.add('pagekin-android')

void bootMobileMain().then(async () => {
  await import('../src/main')
  installUiShell()
})
