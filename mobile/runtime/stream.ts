import { streamShim } from './node-shims'
export default streamShim
export const Readable = streamShim.Readable
export const Writable = streamShim.Writable
export const Transform = streamShim.Transform
export const PassThrough = streamShim.PassThrough
export const Duplex = streamShim.Duplex
export const finished = streamShim.finished
export const pipeline = streamShim.pipeline
export const Stream = streamShim.Stream
export const defaults = streamShim.defaults
