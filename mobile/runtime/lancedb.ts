// LanceDB 桩模块：Android 端由 mobile/runtime/vector-store 的 SQLite 向量实现替代
export class Index {}

export async function connect(): Promise<never> {
  throw new Error('LANCEDB_NOT_AVAILABLE_ON_ANDROID')
}

export default { connect, Index }
