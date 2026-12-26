import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import worker from '../workers/all-in-one-worker.js';
import syncWorker from '../workers/sync-worker.js';
import proxyWorker from '../workers/llm-proxy.js';
import {
  createLocalProxyMiddleware,
  isAllowedProxyTarget,
  isSafeProxySubPath,
} from '../scripts/devProxyPlugin.ts';

const PROXY_TOKEN = 'proxy-token-123';

function proxyHeaders(target: string, token = PROXY_TOKEN): Record<string, string> {
  return {
    'X-Proxy-Token': token,
    'X-Target-Base': target,
    'Content-Type': 'application/json',
  };
}

function makeFakeKv() {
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
      return {
        keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
      };
    },
  };
}

/* ── Cloudflare Worker 二合一：SSRF 边界 / 令牌 / 路径 / 大小限制 ─────────── */

test('all-in-one-worker: LLM 代理补齐私网与 IPv4 映射地址拦截（SSRF 边界）', async () => {
  const env = { PROXY_AUTH_TOKEN: PROXY_TOKEN };
  const blocked = [
    'http://127.0.0.1:11434/v1',
    'http://127.0.0.2/v1',
    'http://localhost./v1',
    'http://[::ffff:127.0.0.1]/v1',
    'http://[::ffff:7f00:1]/v1',
    'http://[::]/v1',
    'http://100.64.0.1/v1',
    'http://[fc00::1]/v1',
    'https://api.example.com/v1?x=1',
    'https://user:pass@8.8.8.8/v1',
  ];
  for (const target of blocked) {
    const res = await worker.fetch(
      new Request('https://relay.example.com/llm-proxy/v1/models', {
        headers: proxyHeaders(target),
      }),
      env
    );
    assert.equal(res.status, 403, `应拒绝目标 ${target}，实际 ${res.status}`);
  }
});

test('all-in-one-worker: 代理令牌错误 401，正确时剥离 set-cookie 并追加 nosniff', async () => {
  const env = { PROXY_AUTH_TOKEN: PROXY_TOKEN };
  const unauthorized = await worker.fetch(
    new Request('https://relay.example.com/llm-proxy/v1/models', {
      headers: proxyHeaders('https://8.8.8.8/v1', 'wrong-token'),
    }),
    env
  );
  assert.equal(unauthorized.status, 401);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('{"ok":true}', {
      status: 200,
      headers: { 'content-type': 'application/json', 'set-cookie': 'sid=abc; Path=/' },
    })) as typeof fetch;
  try {
    const res = await worker.fetch(
      new Request('https://relay.example.com/llm-proxy/v1/chat/completions', {
        method: 'POST',
        headers: proxyHeaders('https://8.8.8.8/v1'),
        body: '{}',
      }),
      env
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('set-cookie'), null);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('all-in-one-worker: 代理拒绝编码路径穿越（..%2f）且不触发上游请求', async () => {
  const env = { PROXY_AUTH_TOKEN: PROXY_TOKEN };
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response('should not happen');
  }) as typeof fetch;
  try {
    const res = await worker.fetch(
      new Request('https://relay.example.com/llm-proxy/v1/..%2fsecret', {
        headers: proxyHeaders('https://8.8.8.8/v1'),
      }),
      env
    );
    assert.equal(res.status, 400);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('all-in-one-worker: 同步端点不回缓存、Content-Length 超限提前 413', async () => {
  const kv = makeFakeKv();
  const env = { SYNC_KV: kv, PROXY_AUTH_TOKEN: PROXY_TOKEN };

  const created = await worker.fetch(
    new Request('https://relay.example.com/sync', {
      method: 'POST',
      body: JSON.stringify({ payload: 'cipher-text' }),
    }),
    env
  );
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  assert.equal(created.headers.get('x-content-type-options'), 'nosniff');

  // 不真的准备 24MB 请求体：用声明超长 Content-Length 的请求对象验证前置拦截
  const fakeOversized = {
    method: 'POST',
    url: 'https://relay.example.com/sync',
    headers: new Headers({ 'content-length': String(30 * 1024 * 1024) }),
    json: async () => ({ payload: 'never-read' }),
  };
  const tooLarge = await worker.fetch(fakeOversized as unknown as Request, env);
  assert.equal(tooLarge.status, 413);
});

test('sync-worker / llm-proxy worker: 同样拒绝 IPv4 映射地址与超长 Content-Length', async () => {
  const syncEnv = { SYNC_KV: makeFakeKv() };
  const root = await syncWorker.fetch(new Request('https://relay.example.com/'), syncEnv);
  assert.equal(root.headers.get('cache-control'), 'no-store');

  const fakeOversized = {
    method: 'POST',
    url: 'https://relay.example.com/sync',
    headers: new Headers({ 'content-length': String(30 * 1024 * 1024) }),
    json: async () => ({ payload: 'never-read' }),
  };
  const syncTooLarge = await syncWorker.fetch(fakeOversized as unknown as Request, syncEnv);
  assert.equal(syncTooLarge.status, 413);

  const proxyEnv = { PROXY_AUTH_TOKEN: PROXY_TOKEN };
  const blocked = await proxyWorker.fetch(
    new Request('https://relay.example.com/v1/models', {
      headers: proxyHeaders('http://[::ffff:127.0.0.1]/v1'),
    }),
    proxyEnv
  );
  assert.equal(blocked.status, 403);

  const wrongToken = await proxyWorker.fetch(
    new Request('https://relay.example.com/v1/models', {
      headers: proxyHeaders('https://8.8.8.8/v1', 'nope'),
    }),
    proxyEnv
  );
  assert.equal(wrongToken.status, 401);
});

/* ── Vite dev / preview 代理：路径与目标校验 ─────────────────────────────── */

test('devProxyPlugin: 子路径校验拒绝穿越 / 编码穿越 / 反斜杠，放行正常路径', () => {
  for (const ok of ['/', '/v1/chat/completions', '/v1/models', '/v1/%E4%B8%AD%E6%96%87']) {
    assert.equal(isSafeProxySubPath(ok), true, `应放行 ${ok}`);
  }
  for (const bad of [
    '',
    'v1/models',
    '//evil.example/x',
    '/../secret',
    '/v1/../../secret',
    '/v1/%2e%2e/secret',
    '/v1/..%2fsecret',
    '/v1\\..\\secret',
    '/v1/%ZZ',
  ]) {
    assert.equal(isSafeProxySubPath(bad), false, `应拒绝 ${JSON.stringify(bad)}`);
  }
});

test('devProxyPlugin: 目标校验拒绝 IPv4 映射地址、带查询参数与尾点伪装', () => {
  assert.equal(isAllowedProxyTarget('http://[::ffff:127.0.0.1]/v1'), false);
  assert.equal(isAllowedProxyTarget('http://[::ffff:7f00:1]/v1'), false);
  assert.equal(isAllowedProxyTarget('https://api.example.com/v1?trace=1'), false);
  assert.equal(isAllowedProxyTarget('https://api.example.com/v1#frag'), false);
  assert.equal(isAllowedProxyTarget('https://api.example.com/v1'), true);
  // 环回仍按设计放行（本机推理服务）
  assert.equal(isAllowedProxyTarget('http://localhost.:11434/v1'), true);
  assert.equal(isAllowedProxyTarget('http://127.0.0.1:11434/v1'), true);
});

test('devProxyPlugin: 中间件对编码路径穿越直接 400，不转发上游', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response('unexpected');
  }) as typeof fetch;
  try {
    const req = Readable.from([]) as IncomingMessage;
    Object.assign(req, {
      method: 'GET',
      url: '/__llm_proxy/v1/..%2fsecret',
      headers: { host: 'localhost:5173', 'x-target-base': 'https://api.example.com/v1' },
    });
    Object.defineProperty(req, 'socket', { value: { remoteAddress: '127.0.0.1' } });
    const result = { status: 0, headers: {} as Record<string, string>, body: '' };
    const res = {
      writeHead(status: number, headers: Record<string, string>) {
        result.status = status;
        result.headers = headers;
        return this;
      },
      end(body?: string | Buffer) {
        result.body = body ? String(body) : '';
        return this;
      },
    } as unknown as ServerResponse;
    const middleware = createLocalProxyMiddleware();
    await middleware(req, res, () => undefined);
    assert.equal(result.status, 400);
    assert.match(result.body, /Invalid proxy path/);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/* ── Python 自托管中转：同口径边界校验 ───────────────────────────────────── */

test('sync-relay.py: 上游与子路径校验与 Worker / dev 代理同口径', () => {
  const relayPy = fileURLToPath(new URL('../server/sync-relay.py', import.meta.url));
  const script = `
import importlib.util, json
spec = importlib.util.spec_from_file_location('relay', r'${relayPy.replace(/\\/g, '/')}')
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
out = {
  'allow_public': mod.is_allowed_upstream('https://8.8.8.8/v1'),
  'block_loopback': mod.is_allowed_upstream('http://127.0.0.1/v1'),
  'block_mapped': mod.is_allowed_upstream('http://[::ffff:127.0.0.1]/v1'),
  'block_creds': mod.is_allowed_upstream('https://user:pass@8.8.8.8/v1'),
  'block_query': mod.is_allowed_upstream('https://8.8.8.8/v1?x=1'),
  'block_ftp': mod.is_allowed_upstream('ftp://8.8.8.8/v1'),
  'ok_path': mod.is_safe_sub_path('/v1/chat/completions'),
  'bad_dotdot': mod.is_safe_sub_path('/v1/../admin'),
  'bad_encoded': mod.is_safe_sub_path('/v1/%2e%2e/admin'),
  'bad_slash': mod.is_safe_sub_path('//evil.example/x'),
  'bad_backslash': mod.is_safe_sub_path('/v1\\\\admin'),
}
print(json.dumps(out))
`;
  let stdout = '';
  let pythonBin = '';
  for (const candidate of ['python3', 'python']) {
    try {
      stdout = execFileSync(candidate, ['-c', script], { encoding: 'utf8', timeout: 15000 });
      pythonBin = candidate;
      break;
    } catch {
      // 尝试下一个解释器
    }
  }
  if (!pythonBin) return; // 与 relayContract 一致：无 Python 环境时跳过
  const out = JSON.parse(stdout) as Record<string, boolean>;
  assert.equal(out.allow_public, true);
  assert.equal(out.block_loopback, false);
  assert.equal(out.block_mapped, false);
  assert.equal(out.block_creds, false);
  assert.equal(out.block_query, false);
  assert.equal(out.block_ftp, false);
  assert.equal(out.ok_path, true);
  assert.equal(out.bad_dotdot, false);
  assert.equal(out.bad_encoded, false);
  assert.equal(out.bad_slash, false);
  assert.equal(out.bad_backslash, false);
});