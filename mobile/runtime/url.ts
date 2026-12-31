import { urlShim } from './node-shims'
export default urlShim
export const fileURLToPath = urlShim.fileURLToPath
export const pathToFileURL = urlShim.pathToFileURL
export const URL = urlShim.URL
export const URLSearchParams = urlShim.URLSearchParams
