import { asyncHooksShim } from './node-shims'
export default asyncHooksShim
export const AsyncLocalStorage = asyncHooksShim.AsyncLocalStorage
