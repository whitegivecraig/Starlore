import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HTML_NOT_API_HINT,
  buildModelListRequest,
  fetchAvailableModelsDetailed,
  normalizeRelayBaseUrl,
  parseModelListPayload,
  readHttpErrorDetail,
  shouldTryV1Fallback,
} from '../src/utils/llmModels.ts';
import { fetchAvailableModels, resolveProxiedRequest } from '../src/utils/llmClient.ts';
import { fetchVendorModels } from '../src/utils/mediaProviders.ts';

/** 造一个标准 JSON Response */
function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** 记录每次请求的 URL 与头，并按顺序返回预设 Response */
function recorder(responses: Response[]): {
  urls: string[];
  headers: Record<string, string>[];
  fetchFn: typeof fetch;
} {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    urls.push(String(url));
    headers.push((init?.headers ?? {}) as Record<string, string>);
    const next = responses.shift();
    if (!next) throw new Error(`unexpected extra request: ${String(url)}`);
    return next;
  }) as typeof fetch;
  return { urls, headers, fetchFn };
}

// ---------------------------------------------------------------------------
// normalizeRelayBaseUrl
// ---------------------------------------------------------------------------

test('normalizeRelayBaseUrl：去空格/末尾斜杠，剥掉误粘端点后缀', () => {
  assert.equal(normalizeRelayBaseUrl('  https://api.xxx.com/  '), 'https://api.xxx.com');
  assert.equal(
    normalizeRelayBaseUrl('https://api.xxx.com/v1/chat/completions'),
    'https://api.xxx.com/v1'
  );
  assert.equal(normalizeRelayBaseUrl('https://api.xxx.com/v1/messages'), 'https://api.xxx.com/v1');
  assert.equal(normalizeRelayBaseUrl('https://api.xxx.com/v1/completions'), 'https://api.xxx.com/v1');
  assert.equal(normalizeRelayBaseUrl('https://api.xxx.com/v1/models'), 'https://api.xxx.com/v1');
  // 大小写不敏感，且忽略查询参数
  assert.equal(
    normalizeRelayBaseUrl('https://api.xxx.com/V1/CHAT/COMPLETIONS?token=abc'),
    'https://api.xxx.com/V1'
  );
  assert.equal(
    normalizeRelayBaseUrl('https://api.xxx.com/v1/messages#fragment'),
    'https://api.xxx.com/v1'
  );
});

test('normalizeRelayBaseUrl：保留用户自定义前缀路径', () => {
  assert.equal(normalizeRelayBaseUrl('https://api.xxx.com/openai/v1'), 'https://api.xxx.com/openai/v1');
  assert.equal(normalizeRelayBaseUrl('https://api.xxx.com/api/v1'), 'https://api.xxx.com/api/v1');
  assert.equal(normalizeRelayBaseUrl('https://api.xxx.com:8080/openai/v1/'), 'https://api.xxx.com:8080/openai/v1');
});

// ---------------------------------------------------------------------------
// shouldTryV1Fallback
// ---------------------------------------------------------------------------

test('shouldTryV1Fallback：只有 openai/anthropic 且缺版本段才补 /v1', () => {
  assert.equal(shouldTryV1Fallback('https://relay.example.com', 'openai'), true);
  assert.equal(shouldTryV1Fallback('https://relay.example.com/', 'anthropic'), true);
  assert.equal(shouldTryV1Fallback('https://relay.example.com/v1', 'openai'), false);
  assert.equal(shouldTryV1Fallback('https://relay.example.com/openai/v1', 'openai'), false);
  assert.equal(shouldTryV1Fallback('https://relay.example.com/api/paas/v4', 'openai'), false);
  assert.equal(shouldTryV1Fallback('https://relay.example.com', 'gemini'), false);
  assert.equal(shouldTryV1Fallback('https://relay.example.com/v1beta', 'gemini'), false);
});

// ---------------------------------------------------------------------------
// buildModelListRequest
// ---------------------------------------------------------------------------

test('buildModelListRequest：三种协议各自的鉴权头与统一 /models 路径', () => {
  const openai = buildModelListRequest('https://api.xxx.com/v1', ' sk-1 ', 'openai');
  assert.equal(openai.path, '/models');
  assert.equal(openai.url, 'https://api.xxx.com/v1/models');
  assert.equal(openai.headers.Authorization, 'Bearer sk-1');

  const anthropic = buildModelListRequest('https://api.anthropic.com/v1', 'sk-ant', 'anthropic');
  assert.equal(anthropic.headers['x-api-key'], 'sk-ant');
  assert.equal(anthropic.headers['anthropic-version'], '2023-06-01');
  assert.equal(anthropic.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(anthropic.url, 'https://api.anthropic.com/v1/models');

  const gemini = buildModelListRequest('https://generativelanguage.googleapis.com/v1beta', 'g-key', 'gemini');
  assert.equal(gemini.headers['x-goog-api-key'], 'g-key');
  assert.equal(gemini.url, 'https://generativelanguage.googleapis.com/v1beta/models');

  // Key 为空（本地推理服务）不写鉴权头
  assert.equal(buildModelListRequest('http://127.0.0.1:1234/v1', '', 'openai').headers.Authorization, undefined);
  assert.equal(buildModelListRequest('https://api.anthropic.com/v1', '', 'anthropic').headers['x-api-key'], undefined);
});

// ---------------------------------------------------------------------------
// fetchAvailableModelsDetailed：/v1 自动回退
// ---------------------------------------------------------------------------

test('根域名 404：自动回退到 /v1/models 并回报生效地址', async () => {
  const rec = recorder([
    new Response('not found', { status: 404 }),
    jsonRes({ data: [{ id: 'gpt-4o-mini' }, { id: 'deepseek-chat' }] }),
  ]);
  const result = await fetchAvailableModelsDetailed('https://relay.example.com', 'k', {
    protocol: 'openai',
    fetchFn: rec.fetchFn,
  });
  assert.deepEqual(result.models, ['deepseek-chat', 'gpt-4o-mini']);
  assert.equal(result.usedV1Fallback, true);
  assert.equal(result.resolvedBaseUrl, 'https://relay.example.com/v1');
  assert.deepEqual(rec.urls, [
    'https://relay.example.com/models',
    'https://relay.example.com/v1/models',
  ]);
});

test('根域名 200 返回 HTML 控制台页：同样自动回退到 /v1/models', async () => {
  const rec = recorder([
    new Response('<!doctype html><html><body>登录控制台</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }),
    jsonRes({ data: [{ id: 'qwen-max' }] }),
  ]);
  const result = await fetchAvailableModelsDetailed('https://relay.example.com/', 'k', {
    protocol: 'openai',
    fetchFn: rec.fetchFn,
  });
  assert.deepEqual(result.models, ['qwen-max']);
  assert.equal(result.usedV1Fallback, true);
  assert.equal(result.resolvedBaseUrl, 'https://relay.example.com/v1');
  assert.deepEqual(rec.urls, [
    'https://relay.example.com/models',
    'https://relay.example.com/v1/models',
  ]);
});

test('HTML 但没带 content-type 时，靠正文开头也能识别并回退', async () => {
  const rec = recorder([
    new Response('<html><head><title>控制台</title></head></html>', { status: 200 }),
    jsonRes({ data: [{ id: 'glm-4' }] }),
  ]);
  const result = await fetchAvailableModelsDetailed('https://relay.example.com', 'k', {
    fetchFn: rec.fetchFn,
  });
  assert.equal(result.usedV1Fallback, true);
  assert.deepEqual(result.models, ['glm-4']);
});

test('误粘 /v1/chat/completions 或 /v1/messages：清洗后一次命中，不会拼双重路径', async () => {
  for (const dirty of [
    'https://api.xxx.com/v1/chat/completions',
    'https://api.xxx.com/v1/messages',
    'https://api.xxx.com/v1/chat/completions?token=abc',
  ]) {
    const rec = recorder([jsonRes({ data: [{ id: 'gpt-4o' }] })]);
    const result = await fetchAvailableModelsDetailed(dirty, 'k', { fetchFn: rec.fetchFn });
    assert.equal(result.usedV1Fallback, false);
    assert.deepEqual(rec.urls, ['https://api.xxx.com/v1/models']);
    assert.deepEqual(result.models, ['gpt-4o']);
  }
});

test('非 2xx 但返回 HTML（如网关 502 控制台）也会触发 /v1 回退', async () => {
  const rec = recorder([
    new Response('<html><body>502 Bad Gateway</body></html>', {
      status: 502,
      headers: { 'content-type': 'text/html' },
    }),
    jsonRes({ data: [{ id: 'gpt-4o' }] }),
  ]);
  const result = await fetchAvailableModelsDetailed('https://relay.example.com', 'k', {
    protocol: 'openai',
    fetchFn: rec.fetchFn,
  });
  assert.equal(result.usedV1Fallback, true);
  assert.deepEqual(result.models, ['gpt-4o']);
});

test('已含版本段（如 /api/paas/v4）的 404 不盲目补 /v1', async () => {
  const rec = recorder([new Response('no models', { status: 404 })]);
  await assert.rejects(
    fetchAvailableModelsDetailed('https://open.bigmodel.cn/api/paas/v4', 'k', {
      protocol: 'openai',
      fetchFn: rec.fetchFn,
    }),
    /404/
  );
  assert.deepEqual(rec.urls, ['https://open.bigmodel.cn/api/paas/v4/models']);
});

test('401 鉴权失败不重试 /v1（换了路径也是同样的 Key）', async () => {
  const rec = recorder([jsonRes({ error: { message: 'invalid api key' } }, 401)]);
  await assert.rejects(
    fetchAvailableModelsDetailed('https://relay.example.com', 'bad', {
      protocol: 'openai',
      fetchFn: rec.fetchFn,
    }),
    /获取模型列表失败 \(401\): invalid api key/
  );
  assert.deepEqual(rec.urls, ['https://relay.example.com/models']);
});

test('重试后仍是 HTML：抛出可读提示而不是把 HTML 当 JSON 解析', async () => {
  const rec = recorder([
    new Response('<html>控制台</html>', { status: 200 }),
    new Response('<html>控制台</html>', { status: 200 }),
  ]);
  await assert.rejects(
    fetchAvailableModelsDetailed('https://relay.example.com', 'k', { fetchFn: rec.fetchFn }),
    new RegExp(HTML_NOT_API_HINT)
  );
  assert.equal(rec.urls.length, 2);
});

// ---------------------------------------------------------------------------
// 协议细节
// ---------------------------------------------------------------------------

test('Anthropic 协议：使用 x-api-key / anthropic-version 头请求 /models', async () => {
  const rec = recorder([jsonRes({ data: [{ id: 'claude-sonnet-4-20250514' }] })]);
  const result = await fetchAvailableModelsDetailed('https://api.anthropic.com/v1', 'sk-ant', {
    protocol: 'anthropic',
    fetchFn: rec.fetchFn,
  });
  assert.deepEqual(result.models, ['claude-sonnet-4-20250514']);
  assert.equal(rec.urls[0], 'https://api.anthropic.com/v1/models');
  assert.equal(rec.headers[0]['x-api-key'], 'sk-ant');
  assert.equal(rec.headers[0]['anthropic-version'], '2023-06-01');
  assert.equal(rec.headers[0]['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(rec.headers[0].Authorization, undefined);
});

test('Gemini 协议：x-goog-api-key，解析 { models: [{ name }] } 并去掉 models/ 前缀', async () => {
  const rec = recorder([
    jsonRes({ models: [{ name: 'models/gemini-2.5-flash' }, { name: 'models/gemini-2.0-pro' }] }),
  ]);
  const result = await fetchAvailableModelsDetailed(
    'https://generativelanguage.googleapis.com/v1beta',
    'g-key',
    { protocol: 'gemini', fetchFn: rec.fetchFn }
  );
  assert.deepEqual(result.models, ['gemini-2.0-pro', 'gemini-2.5-flash']);
  assert.equal(rec.headers[0]['x-goog-api-key'], 'g-key');
});

// ---------------------------------------------------------------------------
// parseModelListPayload
// ---------------------------------------------------------------------------

test('parseModelListPayload：兼容多种返回结构、去重、排序、去空', () => {
  // OpenAI 标准
  assert.deepEqual(parseModelListPayload({ data: [{ id: 'b' }, { id: 'a' }] }), ['a', 'b']);
  // Gemini 风格
  assert.deepEqual(
    parseModelListPayload({ models: [{ name: 'models/gemini-2.5-flash' }, { name: 'gemma-3' }] }),
    ['gemini-2.5-flash', 'gemma-3']
  );
  // 顶层对象数组（非标准字段混用 id / name）
  assert.deepEqual(parseModelListPayload([{ id: 'z' }, { name: 'y' }]), ['y', 'z']);
  // 纯字符串数组
  assert.deepEqual(parseModelListPayload(['b', 'a', 'b']), ['a', 'b']);
  // 去重 + 过滤空串 + 去 models/ 前缀
  assert.deepEqual(parseModelListPayload({ models: [{ name: 'models/a' }, { name: 'a' }, { name: '  ' }] }), [
    'a',
  ]);
  // 完全不认识的结构不报错
  assert.deepEqual(parseModelListPayload({ unexpected: true }), []);
  assert.deepEqual(parseModelListPayload(null), []);
});

// ---------------------------------------------------------------------------
// readHttpErrorDetail
// ---------------------------------------------------------------------------

test('readHttpErrorDetail：提取 JSON error.message / message / msg 与纯文本', async () => {
  assert.equal(
    await readHttpErrorDetail(jsonRes({ error: { message: '余额不足' } }, 402)),
    '余额不足'
  );
  assert.equal(await readHttpErrorDetail(jsonRes({ message: '请求被拒绝' }, 400)), '请求被拒绝');
  assert.equal(await readHttpErrorDetail(jsonRes({ msg: '限流中' }, 429)), '限流中');
  assert.equal(await readHttpErrorDetail(new Response('Service Unavailable', { status: 503 })), 'Service Unavailable');
});

test('readHttpErrorDetail：长文本截断到 200 字符', async () => {
  const detail = await readHttpErrorDetail(new Response('x'.repeat(500), { status: 500 }));
  assert.equal(detail.length, 200);
});

test('readHttpErrorDetail：HTML 页面识别为缺 /v1 的可读提示', async () => {
  const detail = await readHttpErrorDetail(
    new Response('<!doctype html><html><body>中转站控制台</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    })
  );
  assert.equal(detail, HTML_NOT_API_HINT);
  assert.match(detail, /\/v1/);
});

// ---------------------------------------------------------------------------
// llmClient / mediaProviders 集成
// ---------------------------------------------------------------------------

test('llmClient.fetchAvailableModels：旧 4 参签名向后兼容，且走清洗后的地址', async () => {
  const rec = recorder([jsonRes({ data: [{ id: 'gpt-4o' }] })]);
  const list = await fetchAvailableModels(
    'https://api.xxx.com/v1/chat/completions',
    'k',
    undefined,
    undefined,
    { protocol: 'openai', fetchFn: rec.fetchFn }
  );
  assert.deepEqual(list, ['gpt-4o']);
  assert.deepEqual(rec.urls, ['https://api.xxx.com/v1/models']);
});

test('resolveProxiedRequest：聊天 Base URL 误粘端点也不会拼出双重路径', () => {
  const direct = resolveProxiedRequest('https://api.xxx.com/v1/chat/completions', '/models', {});
  assert.equal(direct.url, 'https://api.xxx.com/v1/models');
});

test('mediaProviders.fetchVendorModels：复用 /v1 回退并按能力过滤，透传代理', async () => {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    if (seen.length === 1) return new Response('no', { status: 404 });
    return jsonRes({ data: [{ id: 'gpt-image-1' }, { id: 'tts-1' }] });
  }) as typeof fetch;

  const result = await fetchVendorModels({
    baseUrl: 'https://relay.example.com',
    apiKey: 'k',
    kind: 'image',
    proxyUrl: 'https://proxy.example.com/__llm_proxy',
    proxyToken: 'ptok',
    fetchFn,
  });

  assert.deepEqual(result.models, ['gpt-image-1']);
  assert.equal(result.total, 2);
  assert.equal(result.filtered, true);
  // 两次都走代理，并把真实上游放进 X-Target-Base
  assert.equal(seen.length, 2);
  assert.match(seen[0].url, /^https:\/\/proxy\.example\.com\/__llm_proxy\/models$/);
  assert.equal(seen[0].headers['X-Target-Base'], 'https://relay.example.com');
  assert.equal(seen[0].headers['X-Proxy-Token'], 'ptok');
  assert.equal(seen[1].headers['X-Target-Base'], 'https://relay.example.com/v1');
});

test('mediaProviders.fetchVendorModels：签名与返回结构保持向后兼容', async () => {
  const rec = recorder([jsonRes({ data: [{ id: 'dall-e-3' }] })]);
  const result = await fetchVendorModels({
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'k',
    kind: 'image',
    fetchFn: rec.fetchFn,
  });
  assert.deepEqual(result.models, ['dall-e-3']);
  assert.equal(result.total, 1);
  assert.equal(result.filtered, true);
});
