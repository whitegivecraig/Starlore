/**
 * 星语剧场 · 多端同步中转 Cloudflare Worker（零依赖，端到端密文存储）
 *
 * 部署方式：
 * 1. 在 Cloudflare Dashboard 创建 KV Namespace，命名为 SYNC_KV
 * 2. 将本文件部署为 Worker，并绑定变量名 SYNC_KV
 * 3. 将 Worker 地址填入应用的「设置 → 模型与数据 → 同步中转地址」
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TTL_SECONDS = 7 * 24 * 60 * 60; // 7 天有效期
const MAX_PAYLOAD_CHARS = 12 * 1024 * 1024; // 单包最大约 12MB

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
      ...CORS_HEADERS,
    },
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '');

    if (request.method === 'POST' && path === '/sync') {
      let data;
      try {
        data = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON' }, 400);
      }
      const payload = typeof data?.payload === 'string' ? data.payload : '';
      if (!payload || payload.length > MAX_PAYLOAD_CHARS) {
        return jsonResponse({ error: 'Payload missing or too large' }, 400);
      }

      const id = randomId(8);
      await env.SYNC_KV.put(`sync:${id}`, payload, { expirationTtl: TTL_SECONDS });
      const expiresAt = Date.now() + TTL_SECONDS * 1000;
      return jsonResponse({ id, expiresAt }, 201);
    }

    if (request.method === 'GET' && path.startsWith('/sync/')) {
      const id = decodeURIComponent(path.slice('/sync/'.length)).trim();
      if (!id || id.length > 32) {
        return jsonResponse({ error: 'Invalid id' }, 400);
      }
      const payload = await env.SYNC_KV.get(`sync:${id}`);
      if (!payload) {
        return jsonResponse({ error: 'Not found or expired' }, 404);
      }
      return jsonResponse({ payload });
    }

    return jsonResponse({ ok: true, service: 'starlore-sync-relay' });
  },
};
