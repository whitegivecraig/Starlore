/**
 * 星语剧场 · 多端同步中转 Cloudflare Worker（零依赖，端到端密文存储）
 *
 * 部署方式：
 * 1. 在 Cloudflare Dashboard 创建 KV Namespace，命名为 SYNC_KV
 * 2. 将本文件部署为 Worker，并绑定变量名 SYNC_KV
 * 3. 将 Worker 地址填入应用的「设置 → 同步与关于 → 多端同步 → 同步中转服务地址」
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TTL_SECONDS = 7 * 24 * 60 * 60; // 普通同步码 7 天有效期
const ROOM_TTL_SECONDS = 12 * 60 * 60; // 联机房间通道 12 小时自动过期
const MAX_PAYLOAD_CHARS = 12 * 1024 * 1024; // 单包最大约 12MB
const MAX_SYNC_BODY_BYTES = MAX_PAYLOAD_CHARS * 2;
// 普通同步码：大写字母数字，4~32 位
const ID_RE = /^[A-Za-z0-9]{4,32}$/;
// 房间命名空间：以 R 开头的通道键（房间快照 / 成员上行槽位），与普通同步码隔离
const ROOM_KEY_RE = /^R[A-Za-z0-9_#./@-]{1,80}$/;

function randomId(length = 8) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  }
  return out;
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...CORS_HEADERS,
    },
  });
}

/** Content-Length 申明超限时提前 413，不把超大请求体读进内存 */
function declaredBodyTooLarge(request) {
  const raw = request.headers.get('content-length');
  if (raw === null) return false;
  const length = Number(raw);
  return Number.isFinite(length) && length > MAX_SYNC_BODY_BYTES;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    // 用未做点段规范化的原始路径路由：%2e%2e 之类的编码穿越不能先被 URL 解析
    // 折叠掉，否则会绕过 id/prefix 校验直接落到默认响应。
    const rawPath = request.url.startsWith(url.origin)
      ? request.url.slice(url.origin.length).split('?')[0]
      : url.pathname;
    const path = rawPath.replace(/\/+$/, '');

    if (request.method === 'POST' && path === '/sync') {
      if (declaredBodyTooLarge(request)) {
        return jsonResponse({ error: 'Payload too large' }, 413);
      }
      let data;
      try {
        data = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON' }, 400);
      }
      const payload = typeof data?.payload === 'string' ? data.payload : '';
      if (!payload) {
        return jsonResponse({ error: 'Payload missing' }, 400);
      }
      if (payload.length > MAX_PAYLOAD_CHARS) {
        return jsonResponse({ error: 'Payload too large' }, 413);
      }

      const id = randomId(8);
      await env.SYNC_KV.put(`sync:${id}`, payload, { expirationTtl: TTL_SECONDS });
      const expiresAt = Date.now() + TTL_SECONDS * 1000;
      return jsonResponse({ id, expiresAt }, 201);
    }

    if (request.method === 'GET' && path.startsWith('/sync/')) {
      let id = '';
      try {
        id = decodeURIComponent(path.slice('/sync/'.length)).trim();
      } catch {
        return jsonResponse({ error: 'Invalid id' }, 400);
      }
      // 房间通道键（含 #u/<peerId>）与普通同步码都必须在合法字符集内，
      // 非法 id 一律 400，而不是落到 KV 查询后返回 404。
      if (!id || !(ID_RE.test(id) || ROOM_KEY_RE.test(id))) {
        return jsonResponse({ error: 'Invalid id' }, 400);
      }
      const payload = await env.SYNC_KV.get(`sync:${id}`);
      if (!payload) {
        return jsonResponse({ error: 'Not found or expired' }, 404);
      }
      return jsonResponse({ payload });
    }

    // 房间快照覆盖写：host 周期性 PUT 同一键（KV 原生覆盖并续期 TTL）
    if (request.method === 'PUT' && path.startsWith('/sync/')) {
      let id = '';
      try {
        id = decodeURIComponent(path.slice('/sync/'.length)).trim();
      } catch {
        return jsonResponse({ error: 'Invalid room key' }, 400);
      }
      if (!ROOM_KEY_RE.test(id)) {
        return jsonResponse({ error: 'Invalid room key' }, 400);
      }
      if (declaredBodyTooLarge(request)) {
        return jsonResponse({ error: 'Payload too large' }, 413);
      }
      let data;
      try {
        data = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON' }, 400);
      }
      const payload = typeof data?.payload === 'string' ? data.payload : '';
      if (!payload) {
        return jsonResponse({ error: 'Payload missing' }, 400);
      }
      if (payload.length > MAX_PAYLOAD_CHARS) {
        return jsonResponse({ error: 'Payload too large' }, 413);
      }
      const ttl = id.includes('#d/') ? TTL_SECONDS : ROOM_TTL_SECONDS;
      await env.SYNC_KV.put(`sync:${id}`, payload, { expirationTtl: ttl });
      const expiresAt = Date.now() + ttl * 1000;
      return jsonResponse({ id, expiresAt }, 200);
    }

    // 前缀列举：host 用 `?prefix=R<roomId>#u/` 发现已加入的成员槽位
    if (request.method === 'GET' && path === '/index') {
      const prefix = (url.searchParams.get('prefix') || '').trim();
      if (!prefix || !ROOM_KEY_RE.test(prefix) || prefix.length > 96) {
        return jsonResponse({ error: 'Invalid prefix' }, 400);
      }
      const listed = await env.SYNC_KV.list({ prefix: `sync:${prefix}`, limit: 500 });
      return jsonResponse({ ids: listed.keys.map((key) => key.name.slice('sync:'.length)) });
    }

    return jsonResponse({ ok: true, service: 'starlore-sync-relay' });
  },
};
