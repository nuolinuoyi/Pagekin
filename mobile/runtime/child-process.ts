import { childProcessShim } from './node-shims'
export default childProcessShim
export const execFile = childProcessShim.execFile
export const execFileSync = childProcessShim.execFileSync
export const execSync = childProcessShim.execSync
export const spawn = childProcessShim.spawn
export const spawnSync = childProcessShim.spawnSync
