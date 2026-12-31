import { eventsShim } from './node-shims'
export default eventsShim
export const EventEmitter = eventsShim.EventEmitter
