import { cryptoShim } from './node-shims'
export default cryptoShim
export const createHash = cryptoShim.createHash
export const createHmac = cryptoShim.createHmac
export const randomUUID = cryptoShim.randomUUID
export const randomBytes = cryptoShim.randomBytes
export const randomFillSync = cryptoShim.randomFillSync
export const randomInt = cryptoShim.randomInt
export const timingSafeEqual = cryptoShim.timingSafeEqual
export const scryptSync = cryptoShim.scryptSync
export const createCipheriv = cryptoShim.createCipheriv
export const createDecipheriv = cryptoShim.createDecipheriv
export const subtle = cryptoShim.subtle
export const webcrypto = cryptoShim.webcrypto
export const getRandomValues = cryptoShim.getRandomValues
