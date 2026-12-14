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
