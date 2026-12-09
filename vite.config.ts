import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Connect, type Plugin } from 'vite'
import { readFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { Readable } from 'node:stream'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version?: string
}
const appVersion = pkg.version || '0.2.0'

// 部署到子路径时：VITE_BASE=rp npm run build  →  base 变成 /rp/
// 不传或传 / 则按根路径构建，方便本地 dev / preview
const rawBase = process.env.VITE_BASE?.trim() || '/'
const base =
  rawBase === '/' ? '/' : `/${rawBase.replace(/^\/+|\/+$/g, '')}/`

/**
 * 本地 dev / preview 零配置 CORS 代理中间件（仅在本地开发与预览服务生效）：
 * 前端请求 /__llm_proxy/<path> 并携带 X-Target-Base，中间件转发到上游并流式回传。
 */
function createLocalProxyMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const reqUrl = req.url || ''
    const proxyPrefix = '/__llm_proxy'
    const idx = reqUrl.indexOf(proxyPrefix)
    if (idx === -1) {
      next()
      return
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Target-Base',
      })
      res.end()
      return
    }

    const targetBase = String(req.headers['x-target-base'] || '').trim().replace(/\/+$/, '')
    if (!/^https?:\/\//i.test(targetBase)) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Missing or invalid X-Target-Base header')
      return
    }

    const subPath = reqUrl.slice(idx + proxyPrefix.length) || '/'
    const targetUrl = `${targetBase}${subPath}`

    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase()
      if (
        lower === 'host' ||
        lower === 'origin' ||
        lower === 'referer' ||
        lower === 'connection' ||
        lower === 'content-length' ||
        lower === 'x-target-base'
      ) {
        continue
      }
      if (typeof v === 'string') headers.set(k, v)
      else if (Array.isArray(v)) headers.set(k, v.join(', '))
    }

    const isBodyless = req.method === 'GET' || req.method === 'HEAD'
    const chunks: Buffer[] = []
    if (!isBodyless) {
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
    }

    try {
      const upstream = await fetch(targetUrl, {
        method: req.method,
        headers,
        body: isBodyless ? undefined : Buffer.concat(chunks),
        redirect: 'follow',
      })

      const outHeaders: Record<string, string> = {}
      upstream.headers.forEach((value, key) => {
        const lower = key.toLowerCase()
        if (lower === 'content-encoding' || lower === 'transfer-encoding') return
        if (lower === 'content-length' && (upstream.headers.get('content-type') || '').includes('text/event-stream')) {
          return
        }
        outHeaders[key] = value
      })
      outHeaders['Access-Control-Allow-Origin'] = '*'

      res.writeHead(upstream.status, outHeaders)
      if (upstream.body) {
        Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res)
      } else {
        res.end()
      }
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(`Proxy upstream failed: ${err instanceof Error ? err.message : String(err)}`)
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

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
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
    const subPath = reqUrl.slice(idx + prefix.length) || '/'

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
      const chunks: Buffer[] = []
      let total = 0
      const MAX_BYTES = 24 * 1024 * 1024
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buf.length
        if (total > MAX_BYTES) {
          res.writeHead(413, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Payload too large')
          return
        }
        chunks.push(buf)
      }
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { payload?: string }
        if (!body?.payload || typeof body.payload !== 'string') {
          res.writeHead(400, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Missing payload')
          return
        }
        let id = genId()
        while (store.has(id)) id = genId()
        const expiresAt = Date.now() + TTL_MS
        store.set(id, { payload: body.payload, expiresAt })
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ id, expiresAt }))
      } catch {
        res.writeHead(400, { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Invalid JSON')
      }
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
  server: { host: true },
  preview: { host: true },
  plugins: [react(), tailwindcss(), localLlmProxyPlugin()],
  build: {
    // 主入口长期被「单个 500kB+ chunk」警告盯着；拆 vendor 后按真实首屏体积设阈值
    chunkSizeWarningLimit: 400,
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
