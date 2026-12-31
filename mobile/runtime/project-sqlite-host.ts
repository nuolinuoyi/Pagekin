// 以进程内方式执行原 project-sqlite-worker 中的任务，替代 Android 不可用的 worker_threads
import DatabaseCtor from 'better-sqlite3'

export interface OpenedProjectSqlite { identity: unknown; ledgerNeedsAdmission: boolean }
export interface SerializedWorkerError { name: string; message: string; code?: string }
export interface ProjectSqliteWorkerOptions { workerScript?: string; electronExports?: string[] }

type Job = { kind: 'open'; databasePath: string } | { kind: 'peek'; request: unknown }

export function serializeWorkerError(error: unknown): SerializedWorkerError {
  const failure = error instanceof Error ? error : new Error(String(error))
  const code = (failure as { code?: unknown }).code
  return {
    name: failure.name,
    message: failure.message,
    ...(typeof code === 'string' ? { code } : {}),
  }
}

function rehydrateWorkerError(error: SerializedWorkerError): Error {
  return Object.assign(new Error(error.message), { name: error.name }, error.code === undefined ? {} : { code: error.code })
}

/** 在调用线程内同步执行原本由 worker 完成的 SQLite 任务 */
export async function runProjectSqliteJobInWorker<J extends Job>(job: J): Promise<unknown> {
  try {
    if (job.kind === 'open') {
      const migration = await import('../../electron/services/sqlite-project-migration')
      const proofs = await import('../../electron/services/review-proof-tidy')
      const ledger = await import('../../electron/repositories/generation-ledger-admission')
      let identity = migration.openProjectSqlite({ databasePath: job.databasePath })
      try {
        if (proofs.tidyReviewProofs(job.databasePath)) identity = migration.openProjectSqlite({ databasePath: job.databasePath })
      } catch (error) {
        console.warn('[mobile] review proof tidy 失败，继续使用原始身份', error)
      }
      const reader = new DatabaseCtor(job.databasePath, { readonly: true, fileMustExist: true })
      try {
        return { identity, ledgerNeedsAdmission: ledger.ledgerNeedsAdmission(reader) } satisfies OpenedProjectSqlite
      } finally {
        reader.close()
      }
    }
    const peek = await import('../../electron/services/project-peek')
    return peek.readPeekSnapshot(job.request as never)
  } catch (error) {
    throw rehydrateWorkerError(serializeWorkerError(error))
  }
}
