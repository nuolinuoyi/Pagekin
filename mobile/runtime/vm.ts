import { vmShim } from './node-shims'
export default vmShim
export const runInNewContext = vmShim.runInNewContext
export const createContext = vmShim.createContext
