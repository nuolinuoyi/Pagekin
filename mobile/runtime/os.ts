import { osShim } from './node-shims'
export default osShim
export const EOL = osShim.EOL
export const homedir = osShim.homedir
export const tmpdir = osShim.tmpdir
export const platform = osShim.platform
export const type = osShim.type
export const release = osShim.release
export const version = osShim.version
export const arch = osShim.arch
export const hostname = osShim.hostname
export const cpus = osShim.cpus
export const totalmem = osShim.totalmem
export const freemem = osShim.freemem
export const endianness = osShim.endianness
export const networkInterfaces = osShim.networkInterfaces
export const userInfo = osShim.userInfo
