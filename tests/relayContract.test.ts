/**
 * 三端密文中转 · 统一协议契约测试
 *
 * 以下三套实现必须对同一组「哑 KV」协议给出一致行为，防止改一端漏两端的协议漂移：
 * - workers/sync-worker.js       （Cloudflare Worker + KV）
 * - scripts/devProxyPlugin.ts    （Vite dev / preview 局域网中转中间件）
 * - server/sync-relay.py         （自托管 Python HTTP 服务）
 *
 * 契约要点：
 * - OPTIONS /sync                        -> 204 + CORS 预检头
 * - POST /sync {"payload": "<密文>"}      -> 201 { id, expiresAt }，随后可精确读回
 * - PUT  /sync/R<roomId>                 -> 200 { id, expiresAt }，支持覆盖更新
 * - PUT  /sync/R<roomId>#u/<peerId>      -> 200 { id, expiresAt }（# 与 / 编码兼容）
 * - GET  /index?prefix=R<roomId>#u/      -> 200 { ids }，仅列举同前缀槽位
 * - 非法 id / 非法 prefix（含 .. 穿越）    -> 400
 * - 合法但未命中的 key                     -> 404
 * - 缺 payload / 非字符串 payload          -> 400；超大载荷 -> 413
 */
import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { createServer as createProbeServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import workerEndpoint from '../workers/sync-worker.js'
import { createLanSyncMiddleware } from '../scripts/devProxyPlugin.ts'

const RELAY_PY = fileURLToPath(new URL('../server/sync-relay.py', import.meta.url))
const MAX_PAYLOAD_CHARS = 12 * 1024 * 1024

const ROOM_A = 'RCONTRACTA'
const ROOM_B = 'RCONTRACTB'
const ROOM_C = 'RCONTRACTC'

interface RelayResponse {
  status: number
  headers: Record<string, string | undefined>
  body: string
  json: unknown
}

interface RelayAdapter {
  (method: string, reqPath: string, body?: string): Promise<RelayResponse>
  close(): Promise<void>
}

interface MemoryKv {
  put(key: string, value: string): Promise<void>
  get(key: string): Promise<string | null>
  list(options: { prefix?: string; limit?: number }): Promise<{ keys: Array<{ name: string }> }>
}

interface WorkerEndpoint {
  fetch(request: Request, env: { SYNC_KV: MemoryKv }): Promise<Response>
}

type RawHeaders = Record<string, string | string[] | undefined>

function buildRelayResponse(status: number, headers: RawHeaders, body: string): RelayResponse {
  let json: unknown
  try {
    json = JSON.parse(body) as unknown
  } catch {
    json = undefined
  }
  const normalized: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value
  }
  return { status, headers: normalized, body, json }
}

async function toRelayResponse(res: Response): Promise<RelayResponse> {
  return buildRelayResponse(res.status, Object.fromEntries(res.headers), await res.text())
}

/**
 * 用底层 http.request 发送原始请求目标：URL 解析器会把 `/sync/..`、`/sync/%2e%2e`
 * 提前折叠掉，导致服务端收不到真实的路径穿越形态，契约断言必须绕过它。
 */
function requestViaHttp(
  port: number,
  method: string,
  reqPath: string,
  body?: string
): Promise<RelayResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = {}
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(body)
    }
    const req = httpRequest({ host: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      res.on('end', () => {
        resolve(
          buildRelayResponse(res.statusCode ?? 0, res.headers, Buffer.concat(chunks).toString('utf8'))
        )
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

function createMemoryKv(): MemoryKv {
  const store = new Map<string, string>()
  return {
    async put(key, value) {
      store.set(key, value)
    },
    async get(key) {
      return store.get(key) ?? null
    },
    async list(options) {
      const prefix = options.prefix ?? ''
      return {
        keys: [...store.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })),
      }
    },
  }
}

/** Cloudflare Worker 适配器：直接调用 default export 的 fetch，配内存 KV mock */
function createWorkerAdapter(): RelayAdapter {
  const kv = createMemoryKv()
  const endpoint = workerEndpoint as unknown as WorkerEndpoint
  const adapter = (async (method: string, reqPath: string, body?: string) => {
    const init: RequestInit = { method }
    if (body !== undefined) init.body = body
    // 直接给定原始请求 URL：Request 构造器会把 %2e%2e / .. 提前规范化，
    // 而 Worker 侧必须按线上真实收到的路径目标做校验。
    const request = new Request('https://relay.invalid/', init)
    Object.defineProperty(request, 'url', { value: `https://relay.invalid${reqPath}` })
    const res = await endpoint.fetch(request, { SYNC_KV: kv })
    return toRelayResponse(res)
  }) as RelayAdapter
  adapter.close = async () => {}
  return adapter
}

/** Vite 局域网中转适配器：命名导出中间件挂到临时 Node HTTP 服务上 */
async function createViteAdapter(): Promise<RelayAdapter> {
  const middleware = createLanSyncMiddleware()
  const handler = middleware as unknown as (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ) => void
  const server = createHttpServer((req, res) => {
    handler(req, res, () => {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not found')
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const base = `/__lan_sync`
  const adapter = (async (method: string, reqPath: string, body?: string) =>
    requestViaHttp(port, method, `${base}${reqPath}`, body)) as RelayAdapter
  adapter.close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
    })
  return adapter
}

const execFileAsync = promisify(execFile)

/** 探测可用的 Python 解释器；都不可用时显式跳过 Python 契约组 */
async function detectPython(): Promise<string> {
  for (const bin of ['python3', 'python']) {
    try {
      await execFileAsync(bin, ['--version'], { timeout: 5000 })
      return bin
    } catch {
      // 尝试下一个候选
    }
  }
  return ''
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createProbeServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

function stopChild(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, 2000)
    timer.unref?.()
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill()
  })
}

async function waitForRelay(baseUrl: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Python 中转进程提前退出')
    try {
      await fetch(`${baseUrl}/sync`, { signal: AbortSignal.timeout(1000) })
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  throw new Error('Python 中转启动超时')
}

/**
 * Python 中转适配器：临时数据目录 + 随机空闲端口拉起子进程，
 * SYNC_PREFIX 置空使路由落在根路径，与其他两端保持同一逻辑路径。
 */
async function createPythonAdapter(pythonBin: string): Promise<RelayAdapter> {
  const tmpDir = await mkdtemp(join(tmpdir(), 'relay-contract-'))
  const port = await findFreePort()
  const child = spawn(pythonBin, [RELAY_PY], {
    env: {
      ...process.env,
      SYNC_DATA_DIR: tmpDir,
      SYNC_HOST: '127.0.0.1',
      SYNC_PORT: String(port),
      SYNC_PREFIX: '',
    },
    stdio: 'ignore',
  })
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    await waitForRelay(baseUrl, child)
  } catch (error) {
    await stopChild(child)
    await rm(tmpDir, { recursive: true, force: true })
    throw error
  }
  const adapter = (async (method: string, reqPath: string, body?: string) =>
    requestViaHttp(port, method, reqPath, body)) as RelayAdapter
  adapter.close = async () => {
    await stopChild(child)
    await rm(tmpDir, { recursive: true, force: true })
  }
  return adapter
}

function payloadOf(res: RelayResponse): unknown {
  return (res.json as { payload?: unknown } | null)?.payload
}

function idOf(res: RelayResponse): unknown {
  return (res.json as { id?: unknown } | null)?.id
}

/** 公共契约断言：三端适配器都必须完整通过 */
async function runRelayContractSuite(
  t: TestContext,
  label: string,
  adapter: RelayAdapter
): Promise<void> {
  await t.test('OPTIONS 预检返回 204 与 CORS 头', async () => {
    const res = await adapter('OPTIONS', '/sync')
    assert.equal(res.status, 204)
    assert.ok(res.headers['access-control-allow-origin'])
    assert.match(res.headers['access-control-allow-methods'] || '', /PUT/i)
  })

  await t.test('POST /sync 写入并精确读回，返回 { id, expiresAt }', async () => {
    const payload = `ciphertext-${label}-密文-abcdef123456`
    const created = await adapter('POST', '/sync', JSON.stringify({ payload }))
    assert.equal(created.status, 201)
    assert.ok(created.headers['access-control-allow-origin'])
    const data = created.json as { id?: unknown; expiresAt?: unknown }
    assert.equal(typeof data.id, 'string')
    assert.match(data.id as string, /^[A-Z0-9]{4,32}$/)
    assert.equal(typeof data.expiresAt, 'number')

    const fetched = await adapter('GET', `/sync/${encodeURIComponent(data.id as string)}`)
    assert.equal(fetched.status, 200)
    assert.equal(payloadOf(fetched), payload)
  })

  await t.test('PUT 房间快照创建与覆盖更新', async () => {
    const key = ROOM_A
    const encoded = `/sync/${encodeURIComponent(key)}`
    const first = await adapter('PUT', encoded, JSON.stringify({ payload: 'host-snapshot-1' }))
    assert.equal(first.status, 200)
    assert.equal(idOf(first), key)
    assert.equal(typeof (first.json as { expiresAt?: unknown }).expiresAt, 'number')

    const firstRead = await adapter('GET', encoded)
    assert.equal(firstRead.status, 200)
    assert.equal(payloadOf(firstRead), 'host-snapshot-1')

    const second = await adapter('PUT', encoded, JSON.stringify({ payload: 'host-snapshot-2' }))
    assert.equal(second.status, 200)
    const reread = await adapter('GET', encoded)
    assert.equal(reread.status, 200)
    assert.equal(payloadOf(reread), 'host-snapshot-2')
  })

  await t.test('成员槽位 (#u/<peerId>) 支持 # 与 / 的 URL 编码', async () => {
    const slots = [`${ROOM_B}#u/peer-1`, `${ROOM_B}#u/peer-2`]
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]
      const encoded = `/sync/${encodeURIComponent(slot)}`
      const put = await adapter('PUT', encoded, JSON.stringify({ payload: `uplink-${i + 1}` }))
      assert.equal(put.status, 200)
      assert.equal(idOf(put), slot)
      const got = await adapter('GET', encoded)
      assert.equal(got.status, 200)
      assert.equal(payloadOf(got), `uplink-${i + 1}`)
    }
  })

  await t.test('GET /index?prefix= 精确列举成员槽位且不跨房间', async () => {
    const slots = [`${ROOM_C}#u/alpha`, `${ROOM_C}#u/beta`]
    const foreignKey = `${ROOM_B}#u/foreign`
    for (const slot of [...slots, foreignKey]) {
      const put = await adapter('PUT', `/sync/${encodeURIComponent(slot)}`, JSON.stringify({ payload: 'slot' }))
      assert.equal(put.status, 200)
    }
    const prefix = `${ROOM_C}#u/`
    const res = await adapter('GET', `/index?prefix=${encodeURIComponent(prefix)}`)
    assert.equal(res.status, 200)
    const ids = (res.json as { ids?: unknown }).ids
    assert.ok(Array.isArray(ids))
    const list = ids as string[]
    assert.deepEqual([...list].sort(), [...slots].sort())
    assert.ok(list.every((id) => id.startsWith(prefix)))
    assert.ok(!list.includes(foreignKey))
  })

  await t.test('非法 id / 非法 prefix（含 .. 穿越、非 R 前缀）稳定返回 400', async () => {
    const badIds = ['abc', 'ab!', 'hello-world', 'HELLO!', 'R bad', 'R!', '..', '...', 'a'.repeat(33)]
    for (const id of badIds) {
      const res = await adapter('GET', `/sync/${encodeURIComponent(id)}`)
      assert.equal(res.status, 400, `GET /sync/${id} 应为 400`)
    }
    const badPrefixes = ['', '..', '/etc/passwd', 'X123', 'rct', 'R bad', 'R']
    for (const prefix of badPrefixes) {
      const res = await adapter('GET', `/index?prefix=${encodeURIComponent(prefix)}`)
      assert.equal(res.status, 400, `GET /index?prefix=${prefix} 应为 400`)
    }
    const badPut = await adapter(
      'PUT',
      `/sync/${encodeURIComponent('bad-room')}`,
      JSON.stringify({ payload: 'x' })
    )
    assert.equal(badPut.status, 400)
  })

  await t.test('查询不存在的 key 返回 404', async () => {
    const missingPlain = await adapter('GET', `/sync/${encodeURIComponent('MISSING01')}`)
    assert.equal(missingPlain.status, 404)
    const missingRoom = await adapter('GET', `/sync/${encodeURIComponent('RMISSINGAAA')}`)
    assert.equal(missingRoom.status, 404)
    const emptyIndex = await adapter('GET', `/index?prefix=${encodeURIComponent('RNOROOMHERE#u/')}`)
    assert.equal(emptyIndex.status, 200)
    assert.deepEqual((emptyIndex.json as { ids?: unknown }).ids, [])
  })

  await t.test('缺 payload / 非字符串 payload 返回 400', async () => {
    const bodies = ['{}', '{"payload":123}', '{"payload":null}', '{"payload":""}', 'not-json']
    for (const body of bodies) {
      const res = await adapter('POST', '/sync', body)
      assert.equal(res.status, 400, `POST ${body} 应为 400`)
    }
    const putMissing = await adapter('PUT', `/sync/${encodeURIComponent(ROOM_A)}`, '{}')
    assert.equal(putMissing.status, 400)
    const putWrongType = await adapter(
      'PUT',
      `/sync/${encodeURIComponent(ROOM_A)}`,
      '{"payload":true}'
    )
    assert.equal(putWrongType.status, 400)
  })

  await t.test('超大载荷返回 413', async () => {
    const oversized = 'A'.repeat(MAX_PAYLOAD_CHARS + 1)
    const post = await adapter('POST', '/sync', JSON.stringify({ payload: oversized }))
    assert.equal(post.status, 413)
    const put = await adapter(
      'PUT',
      `/sync/${encodeURIComponent(ROOM_A)}`,
      JSON.stringify({ payload: oversized })
    )
    assert.equal(put.status, 413)
  })
}

test('中继协议契约 · Cloudflare Worker（workers/sync-worker.js）', async (t) => {
  const adapter = createWorkerAdapter()
  t.after(async () => {
    await adapter.close()
  })
  await runRelayContractSuite(t, 'cf-worker', adapter)
})

test('中继协议契约 · Vite 局域网中转（scripts/devProxyPlugin.ts）', async (t) => {
  const adapter = await createViteAdapter()
  t.after(async () => {
    await adapter.close()
  })
  await runRelayContractSuite(t, 'vite-lan', adapter)
})

const pythonBin = await detectPython()

test(
  '中继协议契约 · Python 自托管中转（server/sync-relay.py）',
  { skip: pythonBin ? false : '未探测到 python3/python，跳过 Python 契约组' },
  async (t) => {
    if (!pythonBin) return
    const adapter = await createPythonAdapter(pythonBin)
    t.after(async () => {
      await adapter.close()
    })
    await runRelayContractSuite(t, 'python-relay', adapter)
  }
)
