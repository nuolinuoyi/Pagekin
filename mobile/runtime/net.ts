import { netShim } from './node-shims'
export default netShim
export const createServer = netShim.createServer
export const createConnection = netShim.createConnection
export const connect = netShim.connect
export const isIP = netShim.isIP
export const isIPv4 = netShim.isIPv4
export const isIPv6 = netShim.isIPv6
export const Socket = netShim.Socket
