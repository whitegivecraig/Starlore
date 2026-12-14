/**
 * 原生 HTTP 桥接层（Tauri 桌面端 / Android APK）。
 *
 * WebView 内的 fetch 访问未开 CORS 的第三方中转站会被预检直接拦成 `Failed to fetch`；
 * 这里把请求交给 Rust 侧（src-tauri/src/net_proxy.rs）用 reqwest 直连，绕开浏览器预检。
 * Web 端（含浏览器预览）自动透明回退全局 `fetch`，调用方无感知。
 *
 * 纯工具模块、不依赖 React，可直接单测（tests/nativeHttp.test.ts）；
 * 流式严格「先订阅、后启动」防丢事件；分片以 base64 传输，多字节 UTF-8 跨片不损坏。
 */

/** 非流式命令返回体（对齐 Rust `NativeHttpResult`）。 */
export interface NativeHttpResponsePayload {
  status: number
  statusText: string
  headers: Record<string, string>
  body: string
}

/** 流式事件负载（对齐 Rust `StreamEvent`）。 */
export type NativeHttpStreamEvent =
  | { kind: 'headers'; status: number; statusText: string; headers: Record<string, string> }
  | { kind: 'chunk'; data: string }
  | { kind: 'end' }
  | { kind: 'error'; message: string }

export type NativeFetchInit = RequestInit & { stream?: boolean }

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
type ListenFn = (event: string, handler: (payload: unknown) => void) => Promise<() => Promise<void>>
type RuntimeOverride = { invoke?: InvokeFn; listen?: ListenFn }

interface TauriInternalsLike {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
  transformCallback?: (cb: (message: { event?: string; payload?: unknown }) => void) => number
}

let runtimeOverride: RuntimeOverride | null = null

/** @internal 仅供单元测试注入自定义 invoke / listen。 */
export function __setNativeHttpRuntimeForTests(next: RuntimeOverride | null): void {
  runtimeOverride = next
}

function tauriInternals(): TauriInternalsLike | null {
  if (typeof window === 'undefined') return null
  const internals = (
    window as unknown as { __TAURI_INTERNALS__?: TauriInternalsLike }
  ).__TAURI_INTERNALS__
  return internals && typeof internals.invoke === 'function' ? internals : null
}

/** 当前是否运行在具备原生 HTTP 命令的 Tauri 环境（或测试注入）中。 */
export function isNativeHttpAvailable(): boolean {
  if (runtimeOverride) return Boolean(runtimeOverride.invoke)
  return tauriInternals() !== null
}

function resolveInvoke(): InvokeFn {
  if (runtimeOverride?.invoke) return runtimeOverride.invoke
  const invoke = tauriInternals()?.invoke
  if (!invoke) throw new Error('native http runtime unavailable')
  return (cmd, args) => invoke(cmd, args)
}

/**
 * 手写版 Tauri 事件监听：语义等价于 `@tauri-apps/api/event` 的 `listen(event, handler)`，
 * 避免为此引入官方依赖包；返回取消订阅函数。
 */
async function tauriListen(event: string, handler: (payload: unknown) => void): Promise<() => Promise<void>> {
  if (runtimeOverride?.listen) return runtimeOverride.listen(event, handler)
  const { invoke, transformCallback } = tauriInternals() ?? {}
  if (!invoke || !transformCallback) {
    throw new Error('native http runtime lacks event listener support')
  }
  const callbackId = transformCallback((message) => {
    if (message && message.event === event) handler(message.payload)
  })
  const eventId = await invoke('plugin:event|listen', {
    event,
    target: { kind: 'Any' },
    handler: callbackId,
  })
  let done = false
  return async () => {
    if (done) return
    done = true
    try {
      await invoke('plugin:event|unlisten', { event, eventId })
    } catch { /* 应用退出或监听已失效时忽略 */ }
  }
}

async function safeUnlisten(unlisten: () => void | Promise<void>): Promise<void> {
  try {
    await unlisten()
  } catch { /* 清理失败不影响主流程 */ }
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> | undefined {
  if (!headers) return undefined
  const out: Record<string, string> = {}
  if (headers instanceof Headers) {
    headers.forEach((value, name) => {
      out[name] = value
    })
    return out
  }
  const entries = Array.isArray(headers)
    ? (headers as unknown[]).filter(Array.isArray).map((p) => [String(p[0]), String(p[1])])
    : Object.entries(headers as Record<string, string>)
  for (const [name, value] of entries) out[name] = String(value)
  return out
}

const utf8Decode = (buf: ArrayBuffer | ArrayBufferView): string => new TextDecoder().decode(buf)

/** 把 RequestInit.body 归一化为后端可接收的字符串；不支持的类型显式报错。 */
async function bodyToString(body: BodyInit | null | undefined): Promise<string | undefined> {
  if (body === undefined || body === null) return undefined
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  if (typeof Blob !== 'undefined' && body instanceof Blob) return utf8Decode(await body.arrayBuffer())
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return utf8Decode(body)
  throw new TypeError(`nativeHttp: unsupported request body type: ${Object.prototype.toString.call(body)}`)
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** 生成符合后端事件名约束（[A-Za-z0-9._-]）的流式请求 id。 */
function createRequestId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `nh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

async function abortUpstream(requestId: string): Promise<void> {
  try {
    await resolveInvoke()('native_http_stream_abort', { requestId })
  } catch { /* 任务可能已自然结束 */ }
}

/** 两个命令共用的请求参数（requestId 仅流式需要，undefined 不会进 JSON）。 */
async function buildRequest(url: string, init: RequestInit, requestId?: string): Promise<Record<string, unknown>> {
  return {
    url,
    method: init.method ?? 'GET',
    headers: headerRecord(init.headers),
    body: await bodyToString(init.body),
    requestId,
  }
}

/** 非流式：单次 invoke，封装为标准 Response。 */
async function runNativeFetch(url: string, init: RequestInit): Promise<Response> {
  const payload = (await resolveInvoke()('native_http_fetch', {
    req: await buildRequest(url, init),
  })) as NativeHttpResponsePayload
  return new Response(payload.body, {
    status: payload.status,
    statusText: payload.statusText,
    headers: payload.headers,
  })
}

/**
 * 流式：先订阅 `native-http-chunk:<id>`，再启动后台任务；
 * 收到 headers 事件后才构造 Response，chunk 经 base64 解码进入 ReadableStream。
 */
async function startNativeStream(url: string, init: RequestInit): Promise<Response> {
  const invoke = resolveInvoke()
  const requestId = createRequestId()
  const eventName = `native-http-chunk:${requestId}`

  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let meta: { status: number; statusText: string; headers: Record<string, string> } | null = null
  let resolveHeaders = () => {}
  let rejectHeaders = (_err: Error) => {}
  const headersReady = new Promise<void>((resolve, reject) => {
    resolveHeaders = resolve
    rejectHeaders = reject
  })

  let unlisten: () => void | Promise<void> = async () => {}
  const closeQuietly = () => {
    try {
      controller?.close()
    } catch { /* 流已关闭 */ }
  }
  const failStream = (err: Error) => {
    rejectHeaders(err)
    try {
      controller?.error(err)
    } catch { /* 流已关闭 */ }
  }

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
    cancel() {
      // 读取方主动取消：同步掐断上游任务并退订。
      void abortUpstream(requestId)
      void safeUnlisten(unlisten)
    },
  })

  unlisten = await tauriListen(eventName, (raw) => {
    const event = raw as NativeHttpStreamEvent | undefined
    if (!event || typeof event !== 'object' || typeof event.kind !== 'string') return
    switch (event.kind) {
      case 'headers':
        meta = { status: event.status, statusText: event.statusText, headers: event.headers ?? {} }
        resolveHeaders()
        break
      case 'chunk':
        try {
          controller?.enqueue(decodeBase64(typeof event.data === 'string' ? event.data : ''))
        } catch { /* 流已关闭 */ }
        break
      case 'end':
        closeQuietly()
        void safeUnlisten(unlisten)
        break
      case 'error':
        failStream(new Error(event.message || 'native http stream failed'))
        void safeUnlisten(unlisten)
        break
    }
  })

  try {
    await invoke('native_http_stream_start', { req: await buildRequest(url, init, requestId) })
  } catch (err) {
    await safeUnlisten(unlisten)
    throw err
  }

  await headersReady

  const signal = init.signal ?? null
  if (signal) {
    const onAbort = () => {
      void abortUpstream(requestId)
      const reason = signal.reason instanceof Error ? signal.reason : undefined
      failStream(reason ?? new DOMException('Aborted', 'AbortError'))
      void safeUnlisten(unlisten)
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }

  if (!meta) throw new Error('native http stream: headers event missing')
  const responseMeta = meta as { status: number; statusText: string; headers: Record<string, string> }
  return new Response(stream, {
    status: responseMeta.status,
    statusText: responseMeta.statusText,
    headers: responseMeta.headers,
  })
}

/**
 * 原生 HTTP fetch：Tauri 环境走 Rust reqwest 底座（绕过 WebView CORS 预检），其余环境透明回退全局 `fetch`。
 * `init.stream: true` 时返回带 ReadableStream 的流式响应。
 */
export async function nativeFetch(url: string, init: NativeFetchInit = {}): Promise<Response> {
  const { stream, ...rest } = init
  // 相对路径（如 /__llm_proxy）仍交由当前 WebView / dev server 处理
  if (!isNativeHttpAvailable() || !/^https?:\/\//i.test(url)) return fetch(url, rest)
  return stream ? startNativeStream(url, rest) : runNativeFetch(url, rest)
}
