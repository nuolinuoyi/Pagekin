import { zlibShim } from './node-shims'
export default zlibShim
export const gunzipSync = zlibShim.gunzipSync
export const gzipSync = zlibShim.gzipSync
export const inflateSync = zlibShim.inflateSync
export const deflateSync = zlibShim.deflateSync
export const inflateRawSync = zlibShim.inflateRawSync
export const deflateRawSync = zlibShim.deflateRawSync
export const crc32 = zlibShim.crc32
