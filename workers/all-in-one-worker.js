/**
 * 星语剧场（Starlore）· 二合一自建中转 Cloudflare Worker（零依赖）
 *
 * 一个 Worker 同时提供两项能力（按绑定按需启用）：
 * 1. 多端加密同步 + 联机同房跑团（绑定 KV Namespace：SYNC_KV）
 *    - 客户端使用端到端加密，服务端仅暂存密文，无法解密剧情与设置。
 *    - 普通同步码保留 7 天，联机房间通道 12 小时自动过期清理。
 * 2. Web 端 CORS 跨域模型代理（配置密钥环境变量：PROXY_AUTH_TOKEN）
 *    - 路径 `/llm-proxy/*` 或 `/proxy/*`，需请求头 `X-Proxy-Token` 匹配口令。
 *    - 支持动态上游 `X-Target-Base`（拦截私网/环回地址防 SSRF）与 SSE 流式透传。
 *
 * 使用方式：
 * - 多端同步 / 联机中转地址填入：`https://<你的子域>.workers.dev`（或自定义域名）
 * - Web 端 CORS 代理地址填入：`https://<你的子域>.workers.dev/llm-proxy`
 */

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TTL_SECONDS = 7 * 24 * 60 * 60; // 普通同步码 7 天
const ROOM_TTL_SECONDS = 12 * 60 * 60; // 联机房间通道 12 小时
const MAX_PAYLOAD_CHARS = 12 * 1024 * 1024; // 单包最大约 12MB
const ID_RE = /^[A-Za-z0-9]{4,32}$/;
const ROOM_KEY_RE = /^R[A-Za-z0-9_#./@-]{1,80}$/;

function getCorsHeaders(env) {
  const origin = String((env && (env.ALLOWED_ORIGIN || env.SYNC_ALLOWED_ORIGIN)) || '*').trim() || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers':
      'Authorization, Content-Type, X-Target-Base, X-Proxy-Token, x-api-key, anthropic-version, x-goog-api-key',
  };
}

function jsonResponse(body, status, env) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getCorsHeaders(env),
    },
  });
}

function randomId(length = 8) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  }
  return out;
}

function isAllowedUpstream(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function handleLlmProxy(request, env, incomingUrl) {
  const cors = getCorsHeaders(env);
  const requiredToken = String((env && env.PROXY_AUTH_TOKEN) || '').trim();
  if (!requiredToken) {
    return new Response('代理未启用：请在 Worker 环境变量中配置 PROXY_AUTH_TOKEN', {
      status: 503,
      headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  const providedToken = String(request.headers.get('x-proxy-token') || '').trim();
  if (providedToken !== requiredToken) {
    return new Response('未授权的代理请求（缺少或无效的 X-Proxy-Token）', {
      status: 401,
      headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  const headerTarget = (request.headers.get('x-target-base') || '').trim().replace(/\/+$/, '');
  const envTarget = String((env && env.UPSTREAM_BASE) || '').trim().replace(/\/+$/, '');
  const upstream = headerTarget || envTarget;
  if (!upstream) {
    return new Response('缺少上游地址：请配置 UPSTREAM_BASE 或通过 X-Target-Base 请求头指定', {
      status: 400,
      headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  if (headerTarget && !isAllowedUpstream(headerTarget)) {
    return new Response('不允许转发到该目标地址', {
      status: 403,
      headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  const strippedPath = incomingUrl.pathname.replace(/^\/(sync-relay\/)?(llm-proxy|proxy)/, '');
  const target = `${upstream}${strippedPath}${incomingUrl.search}`;

  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('origin');
  headers.delete('referer');
  headers.delete('x-target-base');
  headers.delete('x-proxy-token');
  if (!headers.get('authorization') && env && env.UPSTREAM_KEY) {
    headers.set('authorization', `Bearer ${env.UPSTREAM_KEY}`);
  }

  const isBodyless = request.method === 'GET' || request.method === 'HEAD';
  let upstreamResponse;
  try {
    upstreamResponse = await fetch(target, {
      method: request.method,
      headers,
      body: isBodyless ? undefined : request.body,
      redirect: 'manual',
    });
  } catch (err) {
    return new Response(`上游请求失败：${err && err.message ? err.message : err}`, {
      status: 502,
      headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  const outHeaders = new Headers(upstreamResponse.headers);
  for (const [k, v] of Object.entries(cors)) outHeaders.set(k, v);
  if ((outHeaders.get('content-type') || '').includes('text/event-stream')) {
    outHeaders.delete('content-length');
  }
  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    headers: outHeaders,
  });
}

export default {
  async fetch(request, env) {
    const cors = getCorsHeaders(env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    // 用未做点段规范化的原始路径路由，防止 %2e%2e 等路径穿越绕过校验
    const rawPath = request.url.startsWith(url.origin)
      ? request.url.slice(url.origin.length).split('?')[0]
      : url.pathname;
    const normalized = rawPath.replace(/^\/sync-relay(?=\/|$)/, '').replace(/\/+$/, '');

    // 1. Web CORS 跨域代理（/llm-proxy/* 或 /proxy/*）
    if (
      normalized === '/llm-proxy' ||
      normalized.startsWith('/llm-proxy/') ||
      normalized === '/proxy' ||
      normalized.startsWith('/proxy/')
    ) {
      return handleLlmProxy(request, env, url);
    }

    // 2. 同步 & 联机房间密文中转
    const kv = env && env.SYNC_KV;
    if (request.method === 'POST' && normalized === '/sync') {
      if (!kv) {
        return jsonResponse({ error: '未绑定 KV 命名空间 SYNC_KV，请在 Worker 设置中添加绑定' }, 503, env);
      }
      let data;
      try {
        data = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON' }, 400, env);
      }
      const payload = typeof data?.payload === 'string' ? data.payload : '';
      if (!payload) return jsonResponse({ error: 'Payload missing' }, 400, env);
      if (payload.length > MAX_PAYLOAD_CHARS) return jsonResponse({ error: 'Payload too large' }, 413, env);

      const id = randomId(8);
      await kv.put(`sync:${id}`, payload, { expirationTtl: TTL_SECONDS });
      return jsonResponse({ id, expiresAt: Date.now() + TTL_SECONDS * 1000 }, 201, env);
    }

    if (request.method === 'GET' && normalized.startsWith('/sync/')) {
      if (!kv) {
        return jsonResponse({ error: '未绑定 KV 命名空间 SYNC_KV' }, 503, env);
      }
      let id = '';
      try {
        id = decodeURIComponent(normalized.slice('/sync/'.length)).trim();
      } catch {
        return jsonResponse({ error: 'Invalid id' }, 400, env);
      }
      if (!id || !(ID_RE.test(id) || ROOM_KEY_RE.test(id))) {
        return jsonResponse({ error: 'Invalid id' }, 400, env);
      }
      const payload = await kv.get(`sync:${id}`);
      if (!payload) return jsonResponse({ error: 'Not found or expired' }, 404, env);
      return jsonResponse({ payload }, 200, env);
    }

    if (request.method === 'PUT' && normalized.startsWith('/sync/')) {
      if (!kv) {
        return jsonResponse({ error: '未绑定 KV 命名空间 SYNC_KV' }, 503, env);
      }
      let id = '';
      try {
        id = decodeURIComponent(normalized.slice('/sync/'.length)).trim();
      } catch {
        return jsonResponse({ error: 'Invalid room key' }, 400, env);
      }
      if (!ROOM_KEY_RE.test(id)) return jsonResponse({ error: 'Invalid room key' }, 400, env);
      let data;
      try {
        data = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON' }, 400, env);
      }
      const payload = typeof data?.payload === 'string' ? data.payload : '';
      if (!payload) return jsonResponse({ error: 'Payload missing' }, 400, env);
      if (payload.length > MAX_PAYLOAD_CHARS) return jsonResponse({ error: 'Payload too large' }, 413, env);
      const ttl = id.includes('#d/') ? TTL_SECONDS : ROOM_TTL_SECONDS;
      await kv.put(`sync:${id}`, payload, { expirationTtl: ttl });
      return jsonResponse({ id, expiresAt: Date.now() + ttl * 1000 }, 200, env);
    }

    if (request.method === 'GET' && normalized === '/index') {
      if (!kv) {
        return jsonResponse({ error: '未绑定 KV 命名空间 SYNC_KV' }, 503, env);
      }
      const prefix = (url.searchParams.get('prefix') || '').trim();
      if (!prefix || !ROOM_KEY_RE.test(prefix) || prefix.length > 96) {
        return jsonResponse({ error: 'Invalid prefix' }, 400, env);
      }
      const listed = await kv.list({ prefix: `sync:${prefix}`, limit: 500 });
      return jsonResponse({ ids: listed.keys.map((key) => key.name.slice('sync:'.length)) }, 200, env);
    }

    return jsonResponse(
      {
        ok: true,
        service: 'starlore-sync-relay',
        ttl: TTL_SECONDS,
        roomTtl: ROOM_TTL_SECONDS,
        capabilities: {
          sync: Boolean(kv),
          room: Boolean(kv),
          llmProxy: Boolean(String((env && env.PROXY_AUTH_TOKEN) || '').trim()),
        },
      },
      200,
      env
    );
  },
};
