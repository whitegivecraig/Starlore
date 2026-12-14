import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createLocalProxyMiddleware,
  isAllowedProxyTarget,
  proxyCorsHeaders,
} from '../scripts/devProxyPlugin.ts'

function corsRequest(options: {
  origin?: string
  host?: string
  remoteAddress?: string
}): { headers: Record<string, string | undefined>; socket: { remoteAddress?: string } } {
  return {
    headers: {
      host: options.host ?? 'localhost:5173',
      ...(options.origin ? { origin: options.origin } : {}),
    },
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
  }
}

function makeRequest(options: {
  method: string
  url?: string
  headers?: Record<string, string>
  remoteAddress?: string
  body?: string
}): IncomingMessage {
  const req = Readable.from(options.body ? [Buffer.from(options.body)] : []) as IncomingMessage
  Object.assign(req, {
    method: options.method,
    url: options.url ?? '/__llm_proxy/v1/chat/completions',
    headers: {
      host: 'localhost:5173',
      'x-target-base': 'https://api.example.com/v1',
      ...(options.headers ?? {}),
    },
  })
  Object.defineProperty(req, 'socket', {
    value: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
  })
  return req
}

function makeResponse() {
  const result = {
    status: 0,
    headers: {} as Record<string, string>,
    body: '',
    writeHead(status: number, headers: Record<string, string>) {
      result.status = status
      result.headers = headers
      return this
    },
    end(body?: string | Buffer) {
      result.body = body ? String(body) : ''
      return this
    },
  }
  return { result, response: result as unknown as ServerResponse }
}

test('devProxyPlugin: isAllowedProxyTarget blocks private / link-local IPv4 ranges', () => {
  const blocked = [
    'http://10.0.0.5/v1',
    'http://10.255.255.255/',
    // 注意：127.x 属 loopback，按设计放行（本机推理服务 127.0.0.1:11434 需要走代理）
    'http://169.254.169.254/latest/meta-data',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.1/',
    'http://100.64.0.1/', // CGNAT 100.64/10
    'http://0.0.0.0/',
    'http://224.0.0.1/', // 组播
  ]
  for (const url of blocked) {
    assert.equal(isAllowedProxyTarget(url), false, `should block ${url}`)
  }
})

test('devProxyPlugin: isAllowedProxyTarget allows public IPv4 and boundary neighbours', () => {
  const allowed = [
    'https://api.example.com/v1',
    'http://8.8.8.8/',
    'http://127.0.0.1:11434/v1',
    'http://localhost:11434/v1',
    'http://172.15.255.255/', // 私有区间之前
    'http://172.32.0.0/', // 私有区间之后
    'http://192.167.0.1/',
    'http://192.169.0.1/',
    'http://169.253.0.1/',
  ]
  for (const url of allowed) {
    assert.equal(isAllowedProxyTarget(url), true, `should allow ${url}`)
  }
})

test('devProxyPlugin: isAllowedProxyTarget blocks IPv6 ULA / link-local but allows loopback & public', () => {
  assert.equal(isAllowedProxyTarget('http://[fc00::1]/'), false)
  assert.equal(isAllowedProxyTarget('http://[fd12:3456:789a::1]/'), false)
  assert.equal(isAllowedProxyTarget('http://[fe80::1]/'), false)
  assert.equal(isAllowedProxyTarget('http://[::]/'), false)
  assert.equal(isAllowedProxyTarget('http://[::1]/'), true)
  assert.equal(isAllowedProxyTarget('http://[2001:4860:4860::8888]/'), true)
})

test('devProxyPlugin: isAllowedProxyTarget blocks mDNS / internal names and credentials or odd schemes', () => {
  assert.equal(isAllowedProxyTarget('http://printer.local/v1'), false)
  assert.equal(isAllowedProxyTarget('http://service.internal/v1'), false)
  assert.equal(isAllowedProxyTarget('http://host.docker.internal/'), false)
  assert.equal(isAllowedProxyTarget('http://user:pass@api.example.com/'), false)
  assert.equal(isAllowedProxyTarget('ftp://api.example.com/'), false)
  assert.equal(isAllowedProxyTarget('file:///etc/passwd'), false)
  assert.equal(isAllowedProxyTarget('not a url'), false)
})

test('devProxyPlugin: proxyCorsHeaders only reflects same-origin loopback requests', () => {
  const reflected = proxyCorsHeaders(
    corsRequest({ origin: 'http://localhost:5173' }) as unknown as IncomingMessage
  )
  assert.ok(reflected)
  assert.equal(reflected?.['Access-Control-Allow-Origin'], 'http://localhost:5173')
  assert.equal(reflected?.Vary, 'Origin')

  assert.equal(
    proxyCorsHeaders(
      corsRequest({ origin: 'http://127.0.0.1:5173', host: '127.0.0.1:5173' }) as unknown as IncomingMessage
    )?.['Access-Control-Allow-Origin'],
    'http://127.0.0.1:5173'
  )

  // 无 Origin 的命令行调试在本机可用
  const noOrigin = proxyCorsHeaders(corsRequest({}) as unknown as IncomingMessage)
  assert.deepEqual(noOrigin, {})

  // 跨源 / Host 不匹配 / 非法 Origin 一律拒绝
  const rejected: Array<Record<string, string | undefined>> = [
    { host: 'localhost:5173', origin: 'https://evil.example' },
    { host: 'evil.example', origin: 'http://localhost:5173' },
    { host: 'localhost:5173', origin: 'null' },
  ]
  for (const headers of rejected) {
    const req = {
      headers,
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage
    assert.equal(proxyCorsHeaders(req), null, `should reject ${JSON.stringify(headers)}`)
  }
})

test('devProxyPlugin: rejects non-loopback callers and invalid proxy paths', async () => {
  const originalFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = async () => {
    fetchCalls += 1
    return new Response('unexpected')
  }
  try {
    const nexted: string[] = []
    const middleware = createLocalProxyMiddleware()

    // 非本机请求在默认配置下被 LAN 开关拦下（不得转发）
    const remote = makeResponse()
    await middleware(
      makeRequest({
        method: 'GET',
        remoteAddress: '192.168.1.20',
        headers: { origin: 'http://192.168.1.20:5173' },
      }),
      remote.response,
      () => undefined
    )
    assert.equal(remote.result.status, 403)

    // 路径必须以单个 / 开头：// 会被当成协议相对地址，禁止
    const doubleSlash = makeResponse()
    await middleware(
      makeRequest({ method: 'GET', url: '/__llm_proxy//evil' }),
      doubleSlash.response,
      () => undefined
    )
    assert.equal(doubleSlash.result.status, 400)
    assert.match(doubleSlash.result.body, /Invalid proxy path/)

    // 缺少 X-Target-Base 也不能转发
    const missingBase = makeResponse()
    await middleware(
      makeRequest({ method: 'GET', headers: { 'x-target-base': '' } }),
      missingBase.response,
      () => undefined
    )
    assert.equal(missingBase.result.status, 400)

    // 与代理前缀无关的请求直接放行给后续中间件
    await middleware(makeRequest({ method: 'GET', url: '/api/health' }), makeResponse().response, () =>
      nexted.push('next')
    )
    assert.deepEqual(nexted, ['next'])
    assert.equal(fetchCalls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})
