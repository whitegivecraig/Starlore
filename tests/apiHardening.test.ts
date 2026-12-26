import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_API_ERROR_DETAIL_CHARS,
  MAX_SSE_LINE_CHARS,
  assertSafeApiBaseUrl,
  assertSafeProxyUrl,
  clipApiErrorDetail,
  createTimeoutSignal,
  guardSseLineBuffer,
  sanitizeHeaderValue,
  sanitizeRequestHeaders,
} from '../src/utils/apiRequestGuard.ts';
import { resolveProxiedRequest } from '../src/utils/llmClient.ts';
import { readApiErrorDetail } from '../src/utils/apiParamCompat.ts';

test('apiRequestGuard: 请求头值清除 CR/LF/控制字符，防止头注入', () => {
  assert.equal(sanitizeHeaderValue('sk-abc\r\nX-Evil: 1'), 'sk-abc  X-Evil: 1');
  assert.equal(sanitizeHeaderValue('  bearer  token  '), 'bearer  token');
  assert.equal(sanitizeHeaderValue('sk\u0000\u001fok'), 'sk  ok');
  const cleaned = sanitizeRequestHeaders({
    Authorization: 'Bearer sk-a\nb',
    'X-Proxy-Token': 'tok\r\n',
    '': 'drop-me',
  });
  assert.deepEqual(cleaned, { Authorization: 'Bearer sk-a b', 'X-Proxy-Token': 'tok' });
});

test('apiRequestGuard: assertSafeApiBaseUrl 只放行干净的 http/https 地址', () => {
  assert.equal(assertSafeApiBaseUrl(' https://api.example.com/v1 '), 'https://api.example.com/v1');
  assert.equal(assertSafeApiBaseUrl('http://127.0.0.1:1234/v1'), 'http://127.0.0.1:1234/v1');

  const rejected = [
    '',
    'ftp://api.example.com/v1',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@api.example.com/v1',
    'https://api.example.com/v1\nX-Evil: 1',
    'not a url',
  ];
  for (const raw of rejected) {
    assert.throws(() => assertSafeApiBaseUrl(raw), `应该拒绝 ${JSON.stringify(raw)}`);
  }
});

test('apiRequestGuard: assertSafeProxyUrl 允许同源相对路径与绝对地址，拒绝协议相对地址', () => {
  assert.equal(assertSafeProxyUrl(''), '');
  assert.equal(assertSafeProxyUrl('/__llm_proxy'), '/__llm_proxy');
  assert.equal(assertSafeProxyUrl('https://relay.example.com/llm-proxy/'), 'https://relay.example.com/llm-proxy');
  assert.throws(() => assertSafeProxyUrl('//evil.example/proxy'), /\/\//);
  assert.throws(() => assertSafeProxyUrl('ftp://relay.example.com'));
  assert.throws(() => assertSafeProxyUrl('/__llm_proxy\r\nX: y'));
});

test('resolveProxiedRequest: 净化上游凭据与代理令牌，并拒绝危险 Base URL', () => {
  const direct = resolveProxiedRequest(
    'https://api.example.com/v1/chat/completions?trace=1',
    '/models',
    { Authorization: 'Bearer sk-a\r\nX-Token-Leak: 1' },
    '',
    ''
  );
  assert.equal(direct.url, 'https://api.example.com/v1/models');
  assert.equal(direct.headers.Authorization, 'Bearer sk-a  X-Token-Leak: 1');

  const proxied = resolveProxiedRequest(
    'https://api.example.com/v1',
    '/models',
    { Authorization: 'Bearer sk-ok' },
    '/__llm_proxy',
    ' tok\r\nEvil '
  );
  assert.equal(proxied.url, '/__llm_proxy/models');
  assert.equal(proxied.headers['X-Target-Base'], 'https://api.example.com/v1');
  assert.equal(proxied.headers['X-Proxy-Token'], 'tok  Evil');

  assert.throws(() => resolveProxiedRequest('file:///etc/passwd', '/models', {}), /http/);
  assert.throws(
    () => resolveProxiedRequest('https://user:pass@api.example.com/v1', '/models', {}),
    /用户名|密码/
  );
});

test('apiRequestGuard: 错误详情与 SSE 缓冲有上限，不会把异常上游整段吃进内存/提示', () => {
  assert.equal(clipApiErrorDetail('short'), 'short');
  const huge = 'E'.repeat(MAX_API_ERROR_DETAIL_CHARS + 500);
  const clipped = clipApiErrorDetail(huge);
  assert.ok(clipped.length < huge.length);
  assert.ok(clipped.startsWith('E'.repeat(100)));
  assert.match(clipped, /已截断/);

  assert.equal(guardSseLineBuffer('data: {"x":1}'), 'data: {"x":1}');
  assert.equal(guardSseLineBuffer('x'.repeat(MAX_SSE_LINE_CHARS + 1)), '');
  // 已经包含换行的多行缓冲不在这里丢弃，交给逐行解析
  assert.ok(guardSseLineBuffer(`${'x'.repeat(MAX_SSE_LINE_CHARS + 1)}\n`).length > MAX_SSE_LINE_CHARS);
});

test('readApiErrorDetail: 保留非 JSON 报错并截断超大详情', async () => {
  const plain = new Response(`Bad gateway: ${'x'.repeat(MAX_API_ERROR_DETAIL_CHARS + 100)}`, { status: 502 });
  const detail = await readApiErrorDetail(plain);
  assert.match(detail, /^Bad gateway: xxx/);
  assert.match(detail, /已截断/);
  assert.ok(detail.length < MAX_API_ERROR_DETAIL_CHARS + 100);

  const nested = new Response(
    JSON.stringify({ error: { message: "Unsupported parameter: 'top_p' is not supported with this model" } }),
    { status: 400 }
  );
  assert.equal(
    await readApiErrorDetail(nested),
    "Unsupported parameter: 'top_p' is not supported with this model"
  );

  const wrapped = new Response(JSON.stringify({ detail: `{"error":"${'y'.repeat(MAX_API_ERROR_DETAIL_CHARS + 10)}"}` }), {
    status: 422,
  });
  assert.ok((await readApiErrorDetail(wrapped)).length <= MAX_API_ERROR_DETAIL_CHARS + 64);
});

test('apiRequestGuard: createTimeoutSignal 返回未触发的 AbortSignal', () => {
  const signal = createTimeoutSignal(60_000);
  assert.ok(signal);
  assert.equal(signal?.aborted, false);
});