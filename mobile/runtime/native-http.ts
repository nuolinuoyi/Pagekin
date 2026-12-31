// 通过 Android 原生 HTTP 桥发送跨域请求，替代受 CORS 限制的 WebView fetch

interface NativeHttpApi {
  request: (id: string, url: string, method: string, headersJson: string, body: string, stream: boolean) => void
  abort: (id: string) => void
}

interface HttpEventPayload {
  id: string
  type: 'headers' | 'chunk' | 'end' | 'error'
  status?: number
  headers?: Record<string, string>
  data?: string
  message?: string
}

interface PendingRequest {
  onHeaders: (status: number, headers: Record<string, string>) => void
  onChunk: (bytes: Uint8Array) => void
  onEnd: () => void
  onError: (message: string) => void
}

const mPending = new Map<string, PendingRequest>()

function decodeBase64ToBytes(input: string): Uint8Array {
  const binary = atob(input)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

function decodeBase64Text(input: string): string {
  return new TextDecoder().decode(decodeBase64ToBytes(input))
}

function dispatchEvent(payload: HttpEventPayload): void {
  const pending = mPending.get(payload.id)
  if (!pending) return
  if (payload.type === 'headers') {
    pending.onHeaders(payload.status ?? 0, payload.headers ?? {})
    return
  }
  if (payload.type === 'chunk' && payload.data) {
    pending.onChunk(decodeBase64ToBytes(payload.data))
    return
  }
  mPending.delete(payload.id)
  if (payload.type === 'end') pending.onEnd()
  else pending.onError(payload.message ?? '原生网络请求失败')
}

function isSameOrigin(url: string): boolean {
  try {
    return new URL(url).origin === window.location.origin
  } catch {
    return true
  }
}

function collectHeaders(init?: RequestInit): Record<string, string> {
  const out: Record<string, string> = {}
  const headers = init?.headers
  if (!headers) return out
  if (headers instanceof Headers) {
    headers.forEach((value, key) => { out[key] = value })
  } else if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[key] = value
  } else {
    for (const [key, value] of Object.entries(headers)) out[key] = String(value)
  }
  return out
}

function serializeBody(body: unknown): string {
  if (body === undefined || body === null) return ''
  if (typeof body === 'string') return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body))
  return String(body)
}

/** 安装原生 HTTP 桥并替换跨域 fetch */
export function installNativeHttp(): boolean {
  const globalWindow = window as unknown as { PagekinHttp?: NativeHttpApi; __pagekinHttp?: unknown }
  const native = globalWindow.PagekinHttp
  if (!native) return false
  let sequence = 0
  globalWindow.__pagekinHttp = {
    onEvent: (base64: string): void => {
      try {
        dispatchEvent(JSON.parse(decodeBase64Text(base64)) as HttpEventPayload)
      } catch (error) {
        console.warn('[native-http] 事件解析失败', error)
      }
    },
  }
  const originalFetch = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!/^https?:\/\//i.test(url) || isSameOrigin(url)) return originalFetch(input, init)
    return nativeFetch(native, url, init, () => { sequence += 1; return `pk-http-${sequence}` })
  }
  return true
}

function nativeFetch(native: NativeHttpApi, url: string, init: RequestInit | undefined, nextId: () => string): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const id = nextId()
    const chunks: Uint8Array[] = []
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
    let headersSent = false
    let ended = false
    let failed = false

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
        for (const chunk of chunks) controller.enqueue(chunk)
        chunks.length = 0
        if (ended) controller.close()
      },
    })

    mPending.set(id, {
      onHeaders(status, headers) {
        if (headersSent) return
        headersSent = true
        const responseHeaders = new Headers()
        for (const [key, value] of Object.entries(headers)) responseHeaders.set(key, value)
        resolve(new Response(stream, { status, headers: responseHeaders }))
      },
      onChunk(bytes) {
        if (streamController) streamController.enqueue(bytes)
        else chunks.push(bytes)
      },
      onEnd() {
        ended = true
        if (streamController) {
          try { streamController.close() } catch { /* 已关闭 */ }
        }
        if (!headersSent) reject(new Error('NATIVE_HTTP_NO_RESPONSE'))
      },
      onError(message) {
        failed = true
        if (streamController) {
          try { streamController.error(new Error(message)) } catch { /* 已终止 */ }
        }
        if (!headersSent) reject(new Error(message))
      },
    })
    void failed

    const method = (init?.method ?? 'GET').toUpperCase()
    const body = serializeBody(init?.body)
    try {
      native.request(id, url, method, JSON.stringify(collectHeaders(init)), body, true)
    } catch (error) {
      mPending.delete(id)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
    init?.signal?.addEventListener('abort', () => {
      try { native.abort(id) } catch { /* 连接已结束 */ }
      mPending.delete(id)
      const error = new DOMException('The operation was aborted.', 'AbortError')
      if (!headersSent) { reject(error); return }
      if (streamController) { try { streamController.error(error) } catch { /* 流已关闭 */ } }
    })
  })
}
