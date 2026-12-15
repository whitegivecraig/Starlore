import assert from 'node:assert/strict'
import test from 'node:test'
import {
  __setNativeHttpRuntimeForTests,
  isNativeHttpAvailable,
  nativeFetch,
} from '../src/utils/nativeHttp.ts'

/** 捕获到的流式事件监听回调（按事件名）。 */
type Listener = (payload: unknown) => void

interface MockRuntime {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
  listen: (event: string, handler: Listener) => Promise<() => void>
}

/** 组装一套可调度的 mock 运行时：记录调用、允许测试手动派发流式事件。 */
function createMockRuntime(options?: {
  fetchImpl?: typeof fetch
}): {
  runtime: MockRuntime
  calls: Array<{ cmd: string; args?: Record<string, unknown> }>
  listeners: Map<string, Listener>
  dispatch: (event: string, payload: unknown) => void
} {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = []
  const listeners = new Map<string, Listener>()
  const runtime: MockRuntime = {
    invoke: async (cmd, args) => {
      calls.push({ cmd, args })
      if (cmd === 'native_http_stream_start') {
        return 'mock-request-id'
      }
      if (cmd === 'native_http_stream_abort') {
        return null
      }
      throw new Error(`unexpected invoke: ${cmd}`)
    },
    listen: async (event, handler) => {
      listeners.set(event, handler)
      return async () => {
        listeners.delete(event)
      }
    },
  }
  // fetchImpl 仅用于占位说明回退路径由全局 fetch 决定，此处不参与 mock 运行时。
  void options
  return {
    runtime,
    calls,
    listeners,
    dispatch: (event, payload) => {
      const handler = listeners.get(event)
      assert.ok(handler, `missing listener for ${event}`)
      handler(payload)
    },
  }
}

/** 等待条件成立（node:test 环境下模拟异步编排，避免依赖真实定时器抖动）。 */
async function waitFor(cond: () => boolean, steps = 50): Promise<void> {
  for (let i = 0; i < steps && !cond(); i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.ok(cond(), 'waitFor timed out')
}

function encodeBase64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

test('非 Tauri 环境：isNativeHttpAvailable 为 false 且透明回退全局 fetch', async () => {
  __setNativeHttpRuntimeForTests(null)
  let calledWith: { url: string; init?: RequestInit } | null = null
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calledWith = { url: String(url), init }
    return new Response('{"ok":true}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  try {
    assert.equal(isNativeHttpAvailable(), false)
    const res = await nativeFetch('https://relay.example/v1/models', {
      method: 'POST',
      stream: true,
    })
    assert.ok(calledWith, '应调用全局 fetch')
    assert.equal(calledWith?.url, 'https://relay.example/v1/models')
    assert.equal(calledWith?.init?.method, 'POST')
    assert.equal(await res.text(), '{"ok":true}')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('非流式：200 JSON 响应封装为标准 Response', async () => {
  const mock = createMockRuntime()
  mock.runtime.invoke = async (cmd) => {
    if (cmd !== 'native_http_fetch') throw new Error(`unexpected invoke: ${cmd}`)
    return {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      body: '{"data":[{"id":"gpt-x"}]}',
    }
  }
  __setNativeHttpRuntimeForTests(mock.runtime)
  try {
    assert.equal(isNativeHttpAvailable(), true)
    const res = await nativeFetch('https://relay.example/v1/models', {
      headers: { authorization: 'Bearer sk-test' },
    })
    assert.equal(res.status, 200)
    assert.equal(res.ok, true)
    assert.equal(res.headers.get('content-type'), 'application/json')
    assert.deepEqual(await res.json(), { data: [{ id: 'gpt-x' }] })
  } finally {
    __setNativeHttpRuntimeForTests(null)
  }
})

test('非流式：401 / 404 错误响应原样透出状态与文本', async () => {
  const mock = createMockRuntime()
  const payloads: Record<string, unknown> = {
    a: { status: 401, statusText: 'Unauthorized', headers: {}, body: '{"error":"bad key"}' },
    b: { status: 404, statusText: 'Not Found', headers: {}, body: 'model not found' },
  }
  let turn = 0
  mock.runtime.invoke = async () => payloads[turn++ === 0 ? 'a' : 'b']
  __setNativeHttpRuntimeForTests(mock.runtime)
  try {
    const unauthorized = await nativeFetch('https://relay.example/a')
    assert.equal(unauthorized.status, 401)
    assert.equal(unauthorized.ok, false)
    assert.deepEqual(await unauthorized.json(), { error: 'bad key' })

    const missing = await nativeFetch('https://relay.example/b')
    assert.equal(missing.status, 404)
    assert.equal(missing.statusText, 'Not Found')
    assert.equal(await missing.text(), 'model not found')
  } finally {
    __setNativeHttpRuntimeForTests(null)
  }
})

test('流式：headers/chunk/end 事件经 ReadableStream 正确拼装为完整文本', async () => {
  const mock = createMockRuntime()
  __setNativeHttpRuntimeForTests(mock.runtime)
  try {
    const pending = nativeFetch('https://relay.example/v1/chat/completions', {
      method: 'POST',
      body: '{"model":"gpt-x","stream":true}',
      stream: true,
    })
    // 先订阅后启动：等 invoke 出现再派发事件，模拟「headers 先行」的后端顺序。
    await waitFor(() => mock.calls.some((c) => c.cmd === 'native_http_stream_start'))
    const event = mock.calls.find((c) => c.cmd === 'native_http_stream_start')
    assert.ok(event && event.args)
    const requestId = (event.args.req as { requestId: string }).requestId
    const eventName = `native-http-chunk:${requestId}`
    assert.ok(mock.listeners.has(eventName), '启动前必须先订阅事件')

    mock.dispatch(eventName, {
      kind: 'headers',
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/event-stream' },
    })
    // 多字节 UTF-8 跨片：把「你好」拆成两片 base64，验证重组后无乱码。
    mock.dispatch(eventName, { kind: 'chunk', data: encodeBase64('data: 你') })
    mock.dispatch(eventName, { kind: 'chunk', data: encodeBase64('好\n') })
    mock.dispatch(eventName, { kind: 'end' })

    const res = await pending
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'text/event-stream')
    assert.ok(res.body instanceof ReadableStream)
    const text = await new Response(res.body).text()
    assert.equal(text, 'data: 你好\n')
  } finally {
    __setNativeHttpRuntimeForTests(null)
  }
})

test('流式：AbortSignal 触发 native_http_stream_abort 并中断读取', async () => {
  const mock = createMockRuntime()
  __setNativeHttpRuntimeForTests(mock.runtime)
  try {
    const controller = new AbortController()
    const pending = nativeFetch('https://relay.example/v1/chat/completions', {
      method: 'POST',
      stream: true,
      signal: controller.signal,
    })
    await waitFor(() => mock.calls.some((c) => c.cmd === 'native_http_stream_start'))
    const startCall = mock.calls.find((c) => c.cmd === 'native_http_stream_start')
    assert.ok(startCall && startCall.args)
    const requestId = (startCall.args.req as { requestId: string }).requestId
    const eventName = `native-http-chunk:${requestId}`
    mock.dispatch(eventName, { kind: 'headers', status: 200, statusText: 'OK', headers: {} })

    const res = await pending
    assert.equal(res.status, 200)

    controller.abort()
    await waitFor(() =>
      mock.calls.some(
        (c) => c.cmd === 'native_http_stream_abort' && (c.args?.requestId as string) === requestId
      )
    )
    // abort 后读取 body 应以错误结束，而不是悬挂。
    await assert.rejects(new Response(res.body).text())
  } finally {
    __setNativeHttpRuntimeForTests(null)
  }
})

test('非流式：bodyEncoding=base64 的二进制响应经 arrayBuffer / blob 无损还原', async () => {
  // 含 0x00 / 0xff 的 PNG 头，刻意构造非法 UTF-8 字节，确认不会被文本解码破坏。
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x10, 0x7f])
  const mock = createMockRuntime()
  mock.runtime.invoke = async (cmd) => {
    if (cmd !== 'native_http_fetch') throw new Error(`unexpected invoke: ${cmd}`)
    return {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'image/png' },
      body: Buffer.from(bytes).toString('base64'),
      bodyEncoding: 'base64',
    }
  }
  __setNativeHttpRuntimeForTests(mock.runtime)
  try {
    const res = await nativeFetch('https://relay.example/v1/images/1.png')
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes)

    // blob 路径同样字节级还原，且 type 取自上游 content-type
    const res2 = await nativeFetch('https://relay.example/v1/images/2.png')
    const blob = await res2.blob()
    assert.equal(blob.type, 'image/png')
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes)
  } finally {
    __setNativeHttpRuntimeForTests(null)
  }
})

test('非流式：FormData 打包为合法 multipart 字节流并透传 boundary 与二进制文件', async () => {
  const fileBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0xfe, 0xff, 0x42])
  const captured: { req?: Record<string, unknown> } = {}
  const mock = createMockRuntime()
  mock.runtime.invoke = async (cmd, args) => {
    if (cmd !== 'native_http_fetch') throw new Error(`unexpected invoke: ${cmd}`)
    captured.req = (args as { req?: Record<string, unknown> }).req
    return {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      body: '{"text":"ok"}',
    }
  }
  __setNativeHttpRuntimeForTests(mock.runtime)
  try {
    const form = new FormData()
    form.append('model', 'whisper-1')
    form.append('language', 'zh')
    form.append('file', new Blob([fileBytes], { type: 'audio/webm' }), 'speech.webm')

    const res = await nativeFetch('https://relay.example/v1/audio/transcriptions', {
      method: 'POST',
      headers: { authorization: 'Bearer sk-test' },
      body: form,
    })
    assert.deepEqual(await res.json(), { text: 'ok' })

    const req = captured.req as { body?: string; bodyEncoding?: string; headers?: Record<string, string> }
    assert.equal(req.bodyEncoding, 'base64', 'FormData 必须走 base64 传字节')
    const headers = req.headers ?? {}
    assert.equal(headers.authorization, 'Bearer sk-test', '调用方原有 header 不能被覆盖')
    const contentType = headers['Content-Type'] ?? headers['content-type'] ?? ''
    const match = /^multipart\/form-data; boundary=(.+)$/.exec(contentType)
    assert.ok(match, `Content-Type 应带 boundary，实际：${contentType}`)
    const boundary = match[1]

    const raw = Buffer.from(String(req.body), 'base64')
    const text = raw.toString('latin1')
    assert.ok(text.startsWith(`--${boundary}\r\n`), '首个分隔符应使用同一 boundary')
    assert.ok(text.endsWith(`--${boundary}--\r\n`), '结尾应有闭合分隔符')
    assert.ok(text.includes('Content-Disposition: form-data; name="model"\r\n\r\nwhisper-1'))
    assert.ok(text.includes('Content-Disposition: form-data; name="language"\r\n\r\nzh'))
    assert.ok(text.includes('Content-Disposition: form-data; name="file"; filename="speech.webm"'))
    assert.ok(text.includes('Content-Type: audio/webm'), '文件字段应带上自己的 content-type')
    assert.ok(raw.includes(Buffer.from(fileBytes)), '文件字段字节必须原样保留')
  } finally {
    __setNativeHttpRuntimeForTests(null)
  }
})

test('非 Tauri 环境：FormData / 二进制 body 原样透传全局 fetch', async () => {
  __setNativeHttpRuntimeForTests(null)
  const seen: Array<RequestInit | undefined> = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    seen.push(init)
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  try {
    const form = new FormData()
    form.append('model', 'whisper-1')
    form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }), 'a.webm')
    await nativeFetch('https://relay.example/v1/audio/transcriptions', { method: 'POST', body: form })
    assert.ok(seen[0]?.body instanceof FormData, 'FormData 应原样交给浏览器，不自行编码')

    const bytes = new Uint8Array([0, 255, 1])
    await nativeFetch('https://relay.example/v1/blob', { method: 'POST', body: bytes })
    const passed = seen[1]?.body as Uint8Array
    assert.ok(passed instanceof Uint8Array)
    assert.deepEqual(Array.from(passed), [0, 255, 1])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('原生非流式请求在 invoke 挂起时响应 AbortSignal 立即中断', async () => {
  __setNativeHttpRuntimeForTests({
    invoke: () => new Promise(() => {}),
  })
  try {
    const controller = new AbortController()
    const pending = nativeFetch('https://api.deepseek.com/v1/models', { signal: controller.signal })
    controller.abort()
    await assert.rejects(pending, (err: unknown) => err instanceof DOMException && err.name === 'AbortError')
  } finally {
    __setNativeHttpRuntimeForTests(null)
  }
})

test('原生流式请求在等待 headers 阶段点击停止也能立即中止并清理订阅', async () => {
  const abortedIds: string[] = []
  let unlistened = false
  __setNativeHttpRuntimeForTests({
    listen: async () => async () => {
      unlistened = true
    },
    invoke: async (cmd, args) => {
      if (cmd === 'native_http_stream_start') {
        const req = args?.req as { requestId?: string } | undefined
        return req?.requestId ?? ''
      }
      if (cmd === 'native_http_stream_abort') {
        abortedIds.push(String(args?.requestId ?? ''))
        return null
      }
      return null
    },
  })
  try {
    const controller = new AbortController()
    const pending = nativeFetch('https://api.deepseek.com/v1/chat/completions', {
      method: 'POST',
      body: '{}',
      stream: true,
      signal: controller.signal,
    })
    await new Promise((r) => setTimeout(r, 15))
    controller.abort()
    await assert.rejects(pending, (err: unknown) => err instanceof DOMException && err.name === 'AbortError')
    assert.equal(abortedIds.length, 1, '应通知 Rust 侧 abort 正在连接的流式任务')
    assert.equal(unlistened, true, '应清理 Tauri 事件监听防止泄漏')
  } finally {
    __setNativeHttpRuntimeForTests(null)
  }
})
