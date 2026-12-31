import { workerThreadsShim } from './node-shims'
export default workerThreadsShim
export const isMainThread = workerThreadsShim.isMainThread
export const parentPort = workerThreadsShim.parentPort
export const workerData = workerThreadsShim.workerData
export const Worker = workerThreadsShim.Worker
export const MessageChannel = workerThreadsShim.MessageChannel
export const MessagePort = workerThreadsShim.MessagePort
