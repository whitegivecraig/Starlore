import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Connect, type Plugin } from 'vite'
import { readFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import type { ServerResponse } from 'node:http'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version?: string
}
const appVersion = pkg.version || '0.2.0'

// 部署到子路径时：VITE_BASE=rp npm run build  →  base 变成 /rp/
// 不传或传 / 则按根路径构建，方便本地 dev / preview
const rawBase = process.env.VITE_BASE?.trim() || '/'
const base =
  rawBase === '/' ? '/' : `/${rawBase.replace(/^\/+|\/+$/g, '')}/`
const lanSyncEnabled = process.env.VITE_LAN_SYNC === '1'
const lanLlmProxyEnabled = process.env.VITE_LAN_LLM_PROXY === '1'
const devProxyToken = process.env.VITE_DEV_PROXY_TOKEN?.trim() || ''
const exposeLan = lanSyncEnabled || lanLlmProxyEnabled
const MAX_PROXY_BODY_BYTES = 32 * 1024 * 1024

function isLoopbackRequest(req: Connect.IncomingMessage): boolean {
  const address = req.socket.remoteAddress?.replace(/^::ffff:/, '') || ''
  return address === '127.0.0.1' || address === '::1'
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '::1' || host.startsWith('127.')
}

function isAllowedProxyTarget(rawUrl: string): boolean {
  try {
    const target = new URL(rawUrl)
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
      return false
    }
    const host = target.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (!host) return false
    if (isLoopbackHostname(host)) return true

    // 仅允许公网地址或本机推理服务；其他内网/链路本地地址应直连，禁止借代理访问。
    if (isIP(host) === 4) {
      const parts = host.split('.').map(Number)
      return !(
        parts[0] === 0 ||
        parts[0] === 10 ||
        parts[0] === 127 ||
        (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
        (parts[0] === 169 && parts[1] === 254) ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
        (parts[0] === 192 && parts[1] === 168) ||
        parts[0] >= 224
      )
    }
    if (isIP(host) === 6) {
      return !(
        host === '::' ||
        host.startsWith('fc') ||
        host.startsWith('fd') ||
        host.startsWith('fe80:')
      )
    }
    return !(
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'host.docker.internal'
    )
  } catch {
    return false
  }
}

/** 只反射同源 Origin；本机无 Origin 的命令行调试可用，远程浏览器必须通过同源校验。 */
function proxyCorsHeaders(req: Connect.IncomingMessage): Record<string, string> | null {
  const loopback = isLoopbackRequest(req)
  const origin = req.headers.origin
  if (!origin) return loopback ? {} : null
  if (!loopback && !lanLlmProxyEnabled) return null
  try {
    const parsed = new URL(origin)
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
    const localOrigin = isLoopbackHostname(hostname)
    const lanOrigin = isIP(hostname) !== 0
    if (
      parsed.origin !== origin ||
      parsed.host !== req.headers.host ||
      (loopback ? !localOrigin : !lanOrigin)
    ) {
      return null
    }
    return {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
    }
  } catch {
    return null
  }
}

function sendProxyError(
  res: ServerResponse,
  status: number,
  message: string,
  cors: Record<string, string> = {}
): void {
  res.writeHead(status, {
    ...cors,
    'Content-Type': 'text/plain; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(message)
}

/**
 * 本地 CORS 代理：默认只服务本机同源页面。显式开启局域网后仍要求同源 Origin，
 * 且必须配置访问令牌；禁止重定向并限制请求体，避免形成开放代理/SSRF 入口。
 */
export function createLocalProxyMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const reqUrl = req.url || ''
    const proxyPrefix = '/__llm_proxy'
    const idx = reqUrl.indexOf(proxyPrefix)
    if (idx === -1) {
      next()
      return
    }

    const cors = proxyCorsHeaders(req)
    if (!cors) {
      sendProxyError(res, 403, 'Proxy origin is not allowed')
      return
    }
    const loopback = isLoopbackRequest(req)
    if (!loopback && !lanLlmProxyEnabled) {
      sendProxyError(res, 403, 'LAN proxy is disabled', cors)
      return
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...cors,
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers':
          'Authorization,Content-Type,X-Target-Base,X-Proxy-Token,x-api-key,anthropic-version,x-goog-api-key',
        'Referrer-Policy': 'no-referrer',
      })
      res.end()
      return
    }

    const providedToken = String(req.headers['x-proxy-token'] || '').trim()
    if ((!loopback && !devProxyToken) || (devProxyToken && providedToken !== devProxyToken)) {
      sendProxyError(
        res,
        !loopback && !devProxyToken ? 503 : 401,
        'Proxy requires a valid X-Proxy-Token',
        cors
      )
      return
    }

    if (!['GET', 'HEAD', 'POST'].includes(req.method || '')) {
      sendProxyError(res, 405, 'Method not allowed', cors)
      return
    }

    const targetBase = String(req.headers['x-target-base'] || '').trim().replace(/\/+$/, '')
    if (!isAllowedProxyTarget(targetBase)) {
      sendProxyError(res, 400, 'Missing or disallowed X-Target-Base header', cors)
      return
    }

    const subPath = reqUrl.slice(idx + proxyPrefix.length) || '/'
    if (!subPath.startsWith('/') || subPath.startsWith('//')) {
      sendProxyError(res, 400, 'Invalid proxy path', cors)
      return
    }
    const targetUrl = `${targetBase}${subPath}`

    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase()
      if (
        ['host', 'origin', 'referer', 'connection', 'content-length', 'cookie'].includes(lower) ||
        lower === 'x-target-base' ||
        lower === 'x-proxy-token' ||
        lower.startsWith('x-forwarded-') ||
        lower.startsWith('sec-') ||
        lower.startsWith('proxy-')
      ) {
        continue
      }
      if (typeof v === 'string') headers.set(k, v)
      else if (Array.isArray(v)) headers.set(k, v.join(', '))
    }

    const declaredLength = Number(req.headers['content-length'] || 0)
    if (Number.isFinite(declaredLength) && declaredLength > MAX_PROXY_BODY_BYTES) {
      sendProxyError(res, 413, 'Proxy request body too large', cors)
      return
    }

    const isBodyless = req.method === 'GET' || req.method === 'HEAD'
    const chunks: Buffer[] = []
    let totalBytes = 0
    if (!isBodyless) {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        totalBytes += buf.length
        if (totalBytes > MAX_PROXY_BODY_BYTES) {
          sendProxyError(res, 413, 'Proxy request body too large', cors)
          return
        }
        chunks.push(buf)
      }
    }

    try {
      const upstream = await fetch(targetUrl, {
        method: req.method,
        headers,
        body: isBodyless ? undefined : Buffer.concat(chunks),
        redirect: 'manual',
        signal: AbortSignal.timeout(120_000),
      })

      const outHeaders: Record<string, string> = {
        ...cors,
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      }
      upstream.headers.forEach((value, key) => {
        const lower = key.toLowerCase()
        if (['content-encoding', 'transfer-encoding', 'set-cookie'].includes(lower)) return
        if (lower === 'content-length' && (upstream.headers.get('content-type') || '').includes('text/event-stream')) {
          return
        }
        outHeaders[key] = value
      })

      res.writeHead(upstream.status, outHeaders)
      if (upstream.body) {
        Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res)
      } else {
        res.end()
      }
    } catch {
      sendProxyError(res, 502, 'Proxy upstream failed', cors)
    }
  }
}

function getLanIpv4Hosts(): string[] {
  const nets = networkInterfaces()
  const hosts: string[] = []
  for (const list of Object.values(nets)) {
    if (!list) continue
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal && info.address) {
        hosts.push(info.address)
      }
    }
  }
  return hosts
}

/**
 * 本地 dev / preview 零配置局域网同步中转（仅存密文，默认保留 24 小时）：
 * 手机与电脑在同一局域网下，无需部署 Cloudflare Worker 或 Python 中转即可直接同步。
 */
function createLanSyncMiddleware(): Connect.NextHandleFunction {
  const store = new Map<string, { payload: string; expiresAt: number }>()
  const TTL_MS = 24 * 3600 * 1000
  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

  const genId = () => {
    let id = ''
    for (let i = 0; i < 8; i += 1) {
      id += ALPHABET[Math.floor(Math.random() * ALPHABET.length)]
    }
    return id
  }

  const prune = () => {
    const now = Date.now()
    for (const [k, v] of store.entries()) {
      if (v.expiresAt <= now) store.delete(k)
    }
  }

  /** 读取 {"payload": "<密文>"} 请求体；超限 / 缺字段统一走 4xx 文本响应 */
  const readPayloadBody = async (
    request: Connect.IncomingMessage
  ): Promise<{ ok: true; payload: string } | { ok: false; status: number; message: string }> => {
    const chunks: Buffer[] = []
    let total = 0
    const MAX_BYTES = 24 * 1024 * 1024
    for await (const chunk of request) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.length
      if (total > MAX_BYTES) {
        return { ok: false, status: 413, message: 'Payload too large' }
      }
      chunks.push(buf)
    }
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { payload?: unknown }
      if (!body || typeof body.payload !== 'string' || !body.payload) {
        return { ok: false, status: 400, message: 'Missing payload' }
      }
      return { ok: true, payload: body.payload }
    } catch {
      return { ok: false, status: 400, message: 'Invalid JSON' }
    }
  }

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  }

  return async (req, res, next) => {
    const reqUrl = (req.url || '').split('?')[0]
    const prefix = '/__lan_sync'
    const idx = reqUrl.indexOf(prefix)
    if (idx === -1) {
      next()
      return
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders)
      res.end()
      return
    }

    prune()
    // 房间通道键含 `#u/<peerId>`，客户端会 encodeURIComponent，这里解回来再匹配
    let subPath = reqUrl.slice(idx + prefix.length) || '/'
    try {
      subPath = decodeURIComponent(subPath) || '/'
    } catch {
      // 非法转义序列保留原样，交给后续正则拒绝
    }

    if (req.method === 'GET' && (subPath === '/sync' || subPath === '/')) {
      res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' })
      res.end(
        JSON.stringify({
          ok: true,
          service: '星语剧场 · 局域网同步中转',
          ttl: Math.round(TTL_MS / 1000),
          lanHosts: getLanIpv4Hosts(),
        })
      )
      return
    }

    if (req.method === 'POST' && subPath === '/sync') {
      const body = await readPayloadBody(req)
      if (!body.ok) {
        res.writeHead(body.status, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(body.message)
        return
      }
      let id = genId()
      while (store.has(id)) id = genId()
      const expiresAt = Date.now() + TTL_MS
      store.set(id, { payload: body.payload, expiresAt })
      res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ id, expiresAt }))
      return
    }

    // 房间成员发现：列出同前缀的所有槽位键（host 快照键 + 各 guest 上行键）
    if (req.method === 'GET' && subPath === '/index') {
      const query = new URL(req.url || '/', 'http://localhost').searchParams
      const prefixParam = (query.get('prefix') || '').trim()
      if (!/^R[A-Za-z0-9_#./@-]{1,80}$/.test(prefixParam)) {
        res.writeHead(400, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Invalid prefix')
        return
      }
      const ids: string[] = []
      for (const key of store.keys()) {
        if (key.startsWith(prefixParam)) ids.push(key)
      }
      res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ids }))
      return
    }

    // 房间通道：host 覆盖写自己的快照键，guest 覆盖写自己的上行槽位键
    const roomKeyMatch = /^\/sync\/(R[A-Za-z0-9_#./@-]{1,80})$/.exec(subPath)
    if (req.method === 'PUT' && roomKeyMatch) {
      const body = await readPayloadBody(req)
      if (!body.ok) {
        res.writeHead(body.status, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(body.message)
        return
      }
      const expiresAt = Date.now() + TTL_MS
      store.set(roomKeyMatch[1], { payload: body.payload, expiresAt })
      res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ id: roomKeyMatch[1], expiresAt }))
      return
    }

    const roomKeyGet = /^\/sync\/(R[A-Za-z0-9_#./@-]{1,80})$/.exec(subPath)
    if (req.method === 'GET' && roomKeyGet) {
      const item = store.get(roomKeyGet[1])
      if (!item || item.expiresAt <= Date.now()) {
        res.writeHead(404, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not found or expired')
        return
      }
      res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ payload: item.payload }))
      return
    }

    const match = /^\/sync\/([A-Za-z0-9]{4,32})$/.exec(subPath)
    if (req.method === 'GET' && match) {
      const item = store.get(match[1].toUpperCase())
      if (!item || item.expiresAt <= Date.now()) {
        res.writeHead(404, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not found or expired')
        return
      }
      res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ payload: item.payload }))
      return
    }

    res.writeHead(404, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not found')
  }
}

function localLlmProxyPlugin(): Plugin {
  const llmMiddleware = createLocalProxyMiddleware()
  const lanSyncMiddleware = createLanSyncMiddleware()
  return {
    name: 'starlore-local-llm-proxy',
    configureServer(server) {
      server.middlewares.use(llmMiddleware)
      server.middlewares.use(lanSyncMiddleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(llmMiddleware)
      server.middlewares.use(lanSyncMiddleware)
    },
  }
}

export default defineConfig({
  base,
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  server: { host: exposeLan ? true : '127.0.0.1' },
  preview: { host: exposeLan ? true : '127.0.0.1' },
  plugins: [react(), tailwindcss(), localLlmProxyPlugin()],
  build: {
    // 主入口长期被「单个 500kB+ chunk」警告盯着；拆 vendor 后按真实首屏体积设阈值。
    // 当前主块 ~403kB（已含 appUpdater/反馈等必然静态引用的模块），留出迭代余量
    chunkSizeWarningLimit: 448,
    rollupOptions: {
      output: {
        /**
         * Rolldown 的分包配置（`output.manualChunks` 已 deprecated，且只接受函数形式）。
         *
         * 目标不是「减少首屏字节」——静态引用该下的还是会下——而是把几乎不变的运行时
         * 与天天在改的业务代码分开：react / 图标库单独成块后可以长期缓存，
         * 业务迭代时用户只需重新下载 main 块。
         *
         * 真正减少首屏字节要靠动态 import：见 SessionsDrawer 里的 importAssets。
         */
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 3,
            },
            {
              name: 'icons',
              test: /node_modules[\\/]lucide-react[\\/]/,
              priority: 2,
            },
            {
              name: 'vendor',
              test: /node_modules[\\/]/,
              priority: 1,
            },
          ],
        },
      },
    },
  },
})
