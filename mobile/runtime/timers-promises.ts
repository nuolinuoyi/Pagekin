import { timersPromises } from './node-shims'
export default timersPromises
export const setTimeout = timersPromises.setTimeout
export const setInterval = timersPromises.setInterval
export const immediate = timersPromises.immediate
export const scheduler = timersPromises.scheduler
