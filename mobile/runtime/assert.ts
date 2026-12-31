import { assertShim } from './node-shims'
export default assertShim
export const ok = assertShim.ok
export const equal = assertShim.equal
export const strictEqual = assertShim.strictEqual
export const deepEqual = assertShim.deepEqual
export const deepStrictEqual = assertShim.deepStrictEqual
export const throws = assertShim.throws
export const rejects = assertShim.rejects
