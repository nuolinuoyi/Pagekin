// yauzl 桩模块：Android WebView 中暂不支持原生 ZIP 流式读取
export class RandomAccessReader {
  _readStreamForRange(): never { throw new Error('YAUZL_NOT_SUPPORTED_ON_ANDROID') }
}

export function fromRandomAccessReader(): never {
  throw new Error('YAUZL_NOT_SUPPORTED_ON_ANDROID')
}

export function open(): never {
  throw new Error('YAUZL_NOT_SUPPORTED_ON_ANDROID')
}

export default { RandomAccessReader, fromRandomAccessReader, open }
