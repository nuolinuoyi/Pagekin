import { moduleShim } from './node-shims'
export default moduleShim
export const createRequire = moduleShim.createRequire
export const builtinModules = moduleShim.builtinModules
