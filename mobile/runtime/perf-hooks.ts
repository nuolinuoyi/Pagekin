import { perfHooksShim } from './node-shims'
export default perfHooksShim
export const performance = perfHooksShim.performance
export const now = perfHooksShim.now
