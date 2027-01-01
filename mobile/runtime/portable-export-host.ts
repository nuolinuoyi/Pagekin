// 以进程内方式执行原 portable-export-host 的导出任务：Android 没有可用 worker_threads，也没有 SharedArrayBuffer
import fs from 'node:fs'
import path from 'node:path'

import { admitWholeLedgerOfOpenProject } from '../../electron/database'
import { removeDirectoryWithWindowsRetry } from '../../electron/utils/remove-directory'
import { withKnowledgeSourceGate } from '../../electron/services/knowledge-source-gate'
import {
  claimStop,
  rehydrateExportError,
  runPortableExportJob,
  serializeExportError,
  type HostToWorker,
  type PortableExportJob,
  type WorkerToHost,
} from '../../electron/services/portable-export-job'
import {
  ProjectArchiveServiceError,
  assertPortableExportPaths,
  type ExportPortableProjectInput,
  type ExportPortableProjectReceipt,
} from '../../electron/services/project-archive-service'
import { SimpleEventEmitter } from './node-shims'

export interface PortableExportWorkerOptions {
  workerScript?: string
  electronExports?: string[]
}

export type PortableExportInWorkerInput = PortableExportJob
  & Pick<ExportPortableProjectInput, 'assertCurrentContext' | 'onProgress'>
  & { signal?: AbortSignal }

interface RunningExport {
  sourceProjectRoot: string
  stop(error: Error): void
  cleaned: Promise<void>
}

interface LoopbackPort extends SimpleEventEmitter {
  postMessage(message: unknown): void
}

/** 模拟 worker 和主线程之间的双向端口：消息异步排队，保持先来后到 */
function createLoopbackPorts(): { jobSide: LoopbackPort; hostSide: LoopbackPort } {
  const jobSide = new SimpleEventEmitter() as LoopbackPort
  const hostSide = new SimpleEventEmitter() as LoopbackPort
  jobSide.postMessage = (message: unknown): void => { setTimeout(() => hostSide.emit('message', message), 0) }
  hostSide.postMessage = (message: unknown): void => { setTimeout(() => jobSide.emit('message', message), 0) }
  return { jobSide, hostSide }
}

const running = new Set<RunningExport>()
const projectKey = (root: string): string => path.resolve(root)

export async function exportPortableProjectInWorker(
  input: PortableExportInWorkerInput,
  _options: Partial<PortableExportWorkerOptions> = {},
): Promise<ExportPortableProjectReceipt> {
  const { assertCurrentContext, onProgress, signal, ...job } = input
  signal?.throwIfAborted()
  assertPortableExportPaths(job)
  const runRoot = fs.mkdtempSync(path.join(path.resolve(job.attemptParentPath), '.pe-'))
  // 进程内不需要跨线程共享，直接用一个普通 Int32Array 做原子状态位
  const commit = new Int32Array(1)
  const runIdentity = fs.lstatSync(runRoot, { bigint: true })
  let markCleaned!: () => void
  const entry: RunningExport = {
    sourceProjectRoot: projectKey(job.sourceProjectRoot),
    stop: () => {},
    cleaned: new Promise(resolve => { markCleaned = resolve }),
  }
  let releaseGate: (() => void) | undefined
  let finished = false
  let onAbort: (() => void) | undefined
  try {
    return await new Promise<ExportPortableProjectReceipt>((resolve, reject) => {
      const { jobSide, hostSide } = createLoopbackPorts()
      const reply = (message: HostToWorker): void => { if (!finished) hostSide.postMessage(message) }
      const fail = (error: Error): void => { reject(error) }
      entry.stop = error => { if (claimStop(commit)) fail(error) }
      running.add(entry)
      onAbort = () => entry.stop(signal!.reason instanceof Error ? signal!.reason : new Error('PORTABLE_EXPORT_ABORTED'))
      signal?.addEventListener('abort', onAbort, { once: true })
      hostSide.on('message', (raw: unknown) => {
        const message = raw as WorkerToHost
        switch (message.type) {
          case 'progress':
            try { onProgress?.(message.phase, message.round) } catch { /* 进度回调失败不影响导出 */ }
            return
          case 'context':
            void Promise.resolve()
              .then(() => assertCurrentContext(message.context, message.sourceProjectRoot))
              .then(result => result !== false, () => false)
              .then(ok => reply({ id: message.id, ok }))
            return
          case 'gate-enter':
            void withKnowledgeSourceGate(message.projectStorageRoot, () => new Promise<void>(release => {
              if (finished) return release()
              releaseGate = release
              reply({ id: message.id, ok: true })
            }))
            return
          case 'admit':
            if (finished) return
            try {
              admitWholeLedgerOfOpenProject(job.sourceProjectRoot)
              reply({ id: message.id, ok: true })
            } catch (error) {
              reply({ id: message.id, ok: false, error: serializeExportError(error) })
            }
            return
          case 'gate-exit':
            releaseGate?.()
            releaseGate = undefined
            return
          case 'done':
            resolve(message.receipt)
            return
          case 'failed':
            reject(rehydrateExportError(message.error))
        }
      })
      void runPortableExportJob(jobSide as unknown as Parameters<typeof runPortableExportJob>[0], { ...job, attemptRoot: runRoot }, commit)
        .catch(error => {
          console.error('[portable-export] 导出任务异常', error)
          reject(error instanceof Error ? error : new Error(String(error)))
        })
    })
  } finally {
    finished = true
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    releaseGate?.()
    await removeRunRoot(runRoot, runIdentity)
    running.delete(entry)
    markCleaned()
  }
}

async function removeRunRoot(root: string, identity: fs.BigIntStats): Promise<void> {
  try {
    const actual = await fs.promises.lstat(root, { bigint: true })
    if (!actual.isDirectory() || actual.isSymbolicLink() || actual.dev !== identity.dev || actual.ino !== identity.ino) return
    await removeDirectoryWithWindowsRetry(root)
  } catch (error) {
    console.warn('[portable-export] 临时目录没删掉', (error as NodeJS.ErrnoException).code)
  }
}

export async function stopPortableExports(sourceProjectRoot?: string): Promise<void> {
  const key = sourceProjectRoot === undefined ? undefined : projectKey(sourceProjectRoot)
  const matching = (): RunningExport[] => [...running].filter(entry => key === undefined || entry.sourceProjectRoot === key)
  for (let entries = matching(); entries.length > 0; entries = matching()) {
    for (const entry of entries) entry.stop(new ProjectArchiveServiceError('PORTABLE_CONTEXT_INVALID'))
    await Promise.all(entries.map(entry => entry.cleaned))
  }
}

export function portableExportsRunning(): number {
  return running.size
}
