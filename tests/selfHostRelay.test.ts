import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../workers/all-in-one-worker.js';
import {
  buildSyncShareUrl,
  extractSyncCodeFromUrl,
  extractSyncInviteFromUrl,
} from '../src/utils/syncUrl.ts';
import { pingRelay } from '../src/utils/syncClient.ts';

function createMockKv() {
  const store = new Map<string, string>();
  return {
    store,
    async put(key: string, value: string) {
      store.set(key, value);
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async list({ prefix }: { prefix: string }) {
      const keys = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix))
        .map((name) => ({ name }));
      return { keys };
    },
  };
}

test('all-in-one-worker: 健康检查按绑定回传 capabilities，未绑 SYNC_KV 时同步接口返回 503', async () => {
  const health = await worker.fetch(new Request('https://relay.example.com/'), {});
  assert.equal(health.status, 200);
  const body = (await health.json()) as {
    ok: boolean;
    capabilities: { sync: boolean; room: boolean; llmProxy: boolean };
  };
  assert.equal(body.ok, true);
  assert.deepEqual(body.capabilities, { sync: false, room: false, llmProxy: false });

  const post = await worker.fetch(
    new Request('https://relay.example.com/sync', {
      method: 'POST',
      body: JSON.stringify({ payload: 'cipher' }),
    }),
    {}
  );
  assert.equal(post.status, 503);
});

test('all-in-one-worker: 同步上传/下载、房间 PUT/索引列举与路径穿越拦截', async () => {
  const kv = createMockKv();
  const env = { SYNC_KV: kv, PROXY_AUTH_TOKEN: 'secret-token-123' };

  const health = await worker.fetch(new Request('https://relay.example.com/sync-relay/'), env);
  const healthJson = (await health.json()) as {
    capabilities: { sync: boolean; room: boolean; llmProxy: boolean };
  };
  assert.deepEqual(healthJson.capabilities, { sync: true, room: true, llmProxy: true });

  // POST /sync -> GET /sync/:id
  const upload = await worker.fetch(
    new Request('https://relay.example.com/sync', {
      method: 'POST',
      body: JSON.stringify({ payload: 'encrypted-blob-1' }),
    }),
    env
  );
  assert.equal(upload.status, 201);
  const { id } = (await upload.json()) as { id: string };
  assert.ok(id.length >= 4);

  const fetched = await worker.fetch(new Request(`https://relay.example.com/sync/${id}`), env);
  assert.equal(fetched.status, 200);
  assert.deepEqual(await fetched.json(), { payload: 'encrypted-blob-1' });

  // 房间 PUT + 前缀列举
  const putRoom = await worker.fetch(
    new Request('https://relay.example.com/sync/RROOM01%23u%2Fpeer1', {
      method: 'PUT',
      body: JSON.stringify({ payload: 'member-frame' }),
    }),
    env
  );
  assert.equal(putRoom.status, 200);

  const listed = await worker.fetch(
    new Request('https://relay.example.com/index?prefix=RROOM01%23u%2F'),
    env
  );
  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), { ids: ['RROOM01#u/peer1'] });

  // 非法编码穿越直接 400
  const bad = await worker.fetch(new Request('https://relay.example.com/sync/%2e%2e%2fsecret'), env);
  assert.equal(bad.status, 400);
});

test('all-in-one-worker: /llm-proxy 强制令牌鉴权并拦截私网 SSRF', async () => {
  const noToken = await worker.fetch(
    new Request('https://relay.example.com/llm-proxy/v1/models'),
    {}
  );
  assert.equal(noToken.status, 503);

  const env = { PROXY_AUTH_TOKEN: 'secret-token-123' };
  const wrongToken = await worker.fetch(
    new Request('https://relay.example.com/llm-proxy/v1/models', {
      headers: { 'X-Proxy-Token': 'wrong', 'X-Target-Base': 'https://api.deepseek.com' },
    }),
    env
  );
  assert.equal(wrongToken.status, 401);

  const ssrf = await worker.fetch(
    new Request('https://relay.example.com/llm-proxy/v1/models', {
      headers: {
        'X-Proxy-Token': 'secret-token-123',
        'X-Target-Base': 'http://127.0.0.1:8080',
      },
    }),
    env
  );
  assert.equal(ssrf.status, 403);
});

test('syncUrl: 同步分享链接支持附带自定义中转并完整回读', () => {
  const url = buildSyncShareUrl(
    'https://site.example.com',
    '/rp/',
    'SL-ABCD1234.secretkey',
    'https://my-relay.workers.dev/'
  );
  assert.ok(url.includes('#sync=SL-ABCD1234.secretkey&relay=https%3A%2F%2Fmy-relay.workers.dev'));
  assert.deepEqual(extractSyncInviteFromUrl(url), {
    code: 'SL-ABCD1234.secretkey',
    relayUrl: 'https://my-relay.workers.dev',
  });
  assert.equal(extractSyncCodeFromUrl(url), 'SL-ABCD1234.secretkey');

  // 不传 relay 时与旧链接格式完全一致
  const plain = buildSyncShareUrl('https://site.example.com', '/rp/', 'SL-ABCD1234.secretkey');
  assert.equal(plain, 'https://site.example.com/rp/#sync=SL-ABCD1234.secretkey');
});

test('pingRelay: 能识别二合一 Worker 的 KV 缺失告警与跨域代理能力', async () => {
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          service: 'starlore-sync-relay',
          ttl: 604800,
          capabilities: { sync: false, room: false, llmProxy: false },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const missingKv = await pingRelay('https://relay.example.com');
    assert.equal(missingKv.ok, false);
    assert.match(missingKv.detail, /SYNC_KV/);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          service: 'starlore-sync-relay',
          ttl: 604800,
          capabilities: { sync: true, room: true, llmProxy: true },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const ready = await pingRelay('https://relay.example.com');
    assert.equal(ready.ok, true);
    assert.match(ready.detail, /支持跨域代理/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
