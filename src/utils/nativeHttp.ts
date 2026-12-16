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
  /** `base64` 表示 body 是原始字节的 base64（二进制响应），缺省/`utf8` 为文本 */
  bodyEncoding?: 'utf8' | 'base64'
}

/** 流式事件负载（对齐 Rust `StreamEvent`）。 */
export type NativeHttpStreamEvent =
  | { kind: 'headers'; status: number; statusText: string; headers: Record<string, string> }
  | { kind: 'chunk'; data: string }
  | { kind: 'end' }
  | { kind: 'error'; message: string }

export type NativeFetchInit = RequestInit & {
  stream?: boolean
  /** 非流式请求总超时（毫秒）；缺省由 Rust 侧按 30s 处理，后台长任务应显式给足 */
  timeoutMs?: number
}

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

const MULTIPART_CRLF = '\r\n'

type BodyEncoding = 'utf8' | 'base64'

interface PreparedBody {
  /** 实际发给 Rust 的 body 文本 */
  body?: string
  /** 缺省按 utf8 解释；二进制与 FormData 走 base64 */
  bodyEncoding?: BodyEncoding
}

/** 随机 boundary：crypto 可用时取 8 字节随机数，否则退回 Math.random。 */
function createBoundary(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')
      : Math.random().toString(16).slice(2, 18)
  return `----StarloreBoundary${rand}`
}

/** RFC 7578：字段名/文件名里的引号与换行必须转义，否则 multipart 结构会被截断。 */
function escapeFormName(value: string): string {
  return value.replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/** 纯 JS 组装标准 multipart/form-data 字节流：boundary 由前端算好并同步写进 Content-Type，两端才能对上。 */
async function buildMultipart(form: FormData): Promise<{ bytes: Uint8Array; contentType: string }> {
  const boundary = createBoundary()
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []
  const fields: Array<[string, FormDataEntryValue]> = []
  form.forEach((value, name) => { fields.push([name, value]) })
  for (const [name, value] of fields) {
    const disposition = `Content-Disposition: form-data; name="${escapeFormName(name)}"`
    if (typeof value === 'string') {
      chunks.push(
        encoder.encode(`--${boundary}${MULTIPART_CRLF}${disposition}${MULTIPART_CRLF}${MULTIPART_CRLF}`),
        encoder.encode(value),
        encoder.encode(MULTIPART_CRLF)
      )
      continue
    }
    const filename = escapeFormName(value.name || 'blob')
    const type = value.type ? `${MULTIPART_CRLF}Content-Type: ${value.type}` : ''
    chunks.push(
      encoder.encode(
        `--${boundary}${MULTIPART_CRLF}${disposition}; filename="${filename}"${type}${MULTIPART_CRLF}${MULTIPART_CRLF}`
      ),
      new Uint8Array(await value.arrayBuffer()),
      encoder.encode(MULTIPART_CRLF)
    )
  }
  chunks.push(encoder.encode(`--${boundary}--${MULTIPART_CRLF}`))
  return { bytes: concatBytes(chunks), contentType: `multipart/form-data; boundary=${boundary}` }
}

/** 分块编码，避免 `String.fromCharCode(...)` 在几十万字节的图片/音频上爆栈。 */
function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const lowered = name.toLowerCase()
  return Object.keys(headers).some((key) => key.toLowerCase() === lowered)
}

/** 把 RequestInit.body 归一化为「文本 + 编码」：文本类走 utf8，FormData/Blob/字节走 base64，并按需补 Content-Type。 */
async function prepareBody(
  body: BodyInit | null | undefined,
  headers: Record<string, string>
): Promise<PreparedBody> {
  if (body === undefined || body === null) return {}
  if (typeof body === 'string') return { body }
  if (body instanceof URLSearchParams) return { body: body.toString() }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const { bytes, contentType } = await buildMultipart(body)
    if (!hasHeader(headers, 'content-type')) headers['Content-Type'] = contentType
    return { body: encodeBase64(bytes), bodyEncoding: 'base64' }
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    if (body.type && !hasHeader(headers, 'content-type')) headers['Content-Type'] = body.type
    return { body: encodeBase64(new Uint8Array(await body.arrayBuffer())), bodyEncoding: 'base64' }
  }
  if (body instanceof ArrayBuffer) return { body: encodeBase64(new Uint8Array(body)), bodyEncoding: 'base64' }
  if (ArrayBuffer.isView(body)) {
    const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
    return { body: encodeBase64(bytes), bodyEncoding: 'base64' }
  }
  throw new TypeError(`nativeHttp: unsupported request body type: ${Object.prototype.toString.call(body)}`)
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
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
async function buildRequest(
  url: string,
  init: RequestInit & { timeoutMs?: number },
  requestId?: string
): Promise<Record<string, unknown>> {
  const headers = headerRecord(init.headers) ?? {}
  const prepared = await prepareBody(init.body, headers)
  const req: Record<string, unknown> = {
    url,
    method: init.method ?? 'GET',
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: prepared.body,
    requestId,
  }
  if (prepared.bodyEncoding) req.bodyEncoding = prepared.bodyEncoding
  // 后台任务（摘要 / 建卡等）需要更长总超时，由调用方显式给出；缺省仍是 Rust 侧的 30s。
  if (typeof init.timeoutMs === 'number' && Number.isFinite(init.timeoutMs)) {
    req.timeoutMs = Math.max(1, Math.floor(init.timeoutMs))
  }
  return req
}

/** 把 payload 还原成标准 Response；base64 响应先解码为字节，保证 blob / arrayBuffer 无损。 */
function toResponse(payload: NativeHttpResponsePayload): Response {
  const headers = payload.headers ?? {}
  const init: ResponseInit = { status: payload.status, statusText: payload.statusText, headers }
  const raw = typeof payload.body === 'string' ? payload.body : ''
  if (payload.bodyEncoding === 'base64') return new Response(decodeBase64(raw), init)
  return new Response(raw, init)
}

function abortErrorOf(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  return new DOMException('Aborted', 'AbortError')
}

/** 把任意 Promise 与 AbortSignal 竞速：超时或手动中止立刻退出，绝不永久转圈。 */
function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(abortErrorOf(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortErrorOf(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

/** 非流式：单次 invoke，封装为标准 Response，支持 AbortSignal 超时 / 中断。 */
async function runNativeFetch(url: string, init: RequestInit): Promise<Response> {
  const signal = init.signal ?? null
  if (signal?.aborted) throw abortErrorOf(signal)
  const req = await raceWithSignal(buildRequest(url, init), signal)
  const payload = (await raceWithSignal(
    resolveInvoke()('native_http_fetch', { req }),
    signal
  )) as NativeHttpResponsePayload
  return toResponse(payload)
}

/**
 * 流式：先订阅 `native-http-chunk:<id>` 与 abort 信号，再启动后台任务；
 * 即使在等待响应头阶段点击停止，也能立刻取消并退出。
 */
async function startNativeStream(url: string, init: RequestInit): Promise<Response> {
  const signal = init.signal ?? null
  if (signal?.aborted) throw abortErrorOf(signal)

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
  let cleaned = false
  const detachSignal = () => {
    if (signal && onAbortRef) signal.removeEventListener('abort', onAbortRef)
  }
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    detachSignal()
    void safeUnlisten(unlisten)
  }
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
  const onAbortRef = () => {
    void abortUpstream(requestId)
    failStream(signal ? abortErrorOf(signal) : new DOMException('Aborted', 'AbortError'))
    cleanup()
  }

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
    cancel() {
      // 读取方主动取消：同步掐断上游任务并退订。
      void abortUpstream(requestId)
      cleanup()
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
        cleanup()
        break
      case 'error':
        failStream(new Error(event.message || 'native http stream failed'))
        cleanup()
        break
    }
  })

  // 在启动命令和等待响应头之前就绑定 abort，确保连接阶段点「停止」也能秒停。
  if (signal) {
    if (signal.aborted) {
      onAbortRef()
      throw abortErrorOf(signal)
    }
    signal.addEventListener('abort', onAbortRef, { once: true })
  }

  try {
    await invoke('native_http_stream_start', { req: await buildRequest(url, init, requestId) })
  } catch (err) {
    cleanup()
    throw err
  }

  await headersReady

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
