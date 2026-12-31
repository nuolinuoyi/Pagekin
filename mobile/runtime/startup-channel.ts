// 启动阶段握手通道（对应 electron/main.ts 中的 registerStartupController）
import { electronShim } from './electron-shim'

export interface StartupChannelOptions {
  globalGeneration: string
  launchId: string
  invokeHandler: (channel: string, args: unknown[]) => Promise<unknown>
}

/** 注册渲染层启动握手所需的通道 */
export function registerStartupChannel(options: StartupChannelOptions): void {
  electronShim.ipcMain.handle('startup:get-state', () => ({
    state: 'ready',
    globalGeneration: options.globalGeneration,
    launchId: options.launchId,
  }))
  electronShim.ipcMain.handle('startup:appearance-ack', (_event, ack: unknown) => {
    if (!ack || typeof ack !== 'object') return false
    return (ack as { globalGeneration?: string }).globalGeneration === options.globalGeneration
  })
  electronShim.ipcMain.handle('startup:open-file-helper-guide', () => false)
}
