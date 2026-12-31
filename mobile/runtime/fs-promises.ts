import { promises } from './fs'
export default promises
export const readFile = promises.readFile
export const writeFile = promises.writeFile
export const appendFile = promises.appendFile
export const mkdir = promises.mkdir
export const mkdtemp = promises.mkdtemp
export const readdir = promises.readdir
export const stat = promises.stat
export const lstat = promises.lstat
export const realpath = promises.realpath
export const rm = promises.rm
export const rmdir = promises.rmdir
export const unlink = promises.unlink
export const rename = promises.rename
export const copyFile = promises.copyFile
export const cp = promises.cp
export const symlink = promises.symlink
export const link = promises.link
export const readlink = promises.readlink
export const chmod = promises.chmod
export const utimes = promises.utimes
export const truncate = promises.truncate
export const access = promises.access
export const open = promises.open
export const opendir = promises.opendir
