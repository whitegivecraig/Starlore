import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatModelFetchError,
  shouldShowDevLocalProxy,
  suggestV1Url,
} from '../src/components/settings/modelFetchError.ts';

test('shouldShowDevLocalProxy: 只有 Vite 开发与本地 localhost/127.0.0.1 才展示本地代理', () => {
  assert.equal(shouldShowDevLocalProxy({ isDev: true }), true);
  assert.equal(shouldShowDevLocalProxy({ isDev: true, origin: 'http://localhost:5173' }), true);
  assert.equal(shouldShowDevLocalProxy({ isDev: false, origin: 'http://localhost:5173' }), true);
  assert.equal(shouldShowDevLocalProxy({ isDev: false, origin: 'http://127.0.0.1:4173' }), true);
});

test('shouldShowDevLocalProxy: 桌面端与公网静态站一律不展示', () => {
  assert.equal(shouldShowDevLocalProxy({ isDev: false, origin: 'https://starlore.example.com' }), false);
  assert.equal(shouldShowDevLocalProxy({ isDev: false, origin: 'tauri://localhost' }), false);
  assert.equal(shouldShowDevLocalProxy({ isDev: false, origin: 'http://tauri.localhost' }), false);
  assert.equal(shouldShowDevLocalProxy({ isDev: false, origin: 'http://tauri.localhost:1420' }), false);
  assert.equal(shouldShowDevLocalProxy({ isDev: false, origin: 'file:///C:/app/index.html' }), false);
  assert.equal(shouldShowDevLocalProxy({ isDev: false }), false);
  assert.equal(shouldShowDevLocalProxy({ isDev: false, origin: 'null' }), false);
});

test('formatModelFetchError: 本地服务网络失败给出启动 + CORS 排查指引', () => {
  const r = formatModelFetchError(new TypeError('Failed to fetch'), {
    baseUrl: 'http://127.0.0.1:1234/v1',
  });
  assert.match(r.title, /本地/);
  assert.match(r.hint, /OLLAMA_ORIGINS|Enable CORS/);
  assert.equal(r.suggestV1Url, undefined);
});

test('formatModelFetchError: 中转站跨域拦截区分本地开发与桌面端，桌面端不推荐 /__llm_proxy', () => {
  const tauri = formatModelFetchError(new Error('NetworkError when attempting to fetch resource.'), {
    baseUrl: 'https://relay.example.com/v1',
    isTauri: true,
  });
  assert.match(tauri.title, /连不上/);
  assert.doesNotMatch(tauri.hint, /__llm_proxy/);

  const web = formatModelFetchError(new Error('Failed to fetch'), {
    baseUrl: 'https://relay.example.com/v1',
  });
  assert.match(web.title, /跨域|连不上/);
  assert.match(web.hint, /\/__llm_proxy/);
  assert.match(web.hint, /Worker/);
});

test('formatModelFetchError: 代理配置成本身不可用的 /__llm_proxy 时明确 404 原因', () => {
  const r = formatModelFetchError(new Error('Failed to fetch'), {
    baseUrl: 'https://relay.example.com/v1',
    proxyUrl: '/__llm_proxy',
    isTauri: true,
  });
  assert.match(r.title, /代理/);
  assert.match(r.hint, /404/);
  assert.match(r.hint, /Worker|sync-relay/);
});

test('formatModelFetchError: HTML 响应识别为网页并给出补 /v1 建议', () => {
  const htmlText = `Unexpected token '<', "<!DOCTYPE html>... is not valid JSON`;
  const html = formatModelFetchError(new Error(htmlText), {
    baseUrl: 'https://relay.example.com',
  });
  assert.match(html.title, /网页/);
  assert.equal(html.suggestV1Url, 'https://relay.example.com/v1');
  assert.match(html.hint, /\/v1/);

  const withV1 = formatModelFetchError(new Error('Unexpected token <'), {
    baseUrl: 'https://relay.example.com/v1',
  });
  assert.equal(withV1.suggestV1Url, undefined);

  const firefoxStyle = formatModelFetchError(
    new Error('JSON.parse: unexpected character at line 1 column 1 of the JSON data'),
    { baseUrl: 'https://relay.example.com' }
  );
  assert.match(firefoxStyle.title, /网页/);
  assert.equal(firefoxStyle.suggestV1Url, 'https://relay.example.com/v1');
});

test('formatModelFetchError: 404 提示补 /v1，已带版本段则不再建议', () => {
  const missing = formatModelFetchError(new Error('获取模型列表失败 (404)'), {
    baseUrl: 'https://relay.example.com',
  });
  assert.match(missing.title, /404/);
  assert.equal(missing.suggestV1Url, 'https://relay.example.com/v1');

  const ok = formatModelFetchError(new Error('获取模型列表失败 (404)'), {
    baseUrl: 'https://relay.example.com/v1',
  });
  assert.equal(ok.suggestV1Url, undefined);
});

test('formatModelFetchError: 401/403 指向 Key、分组权限与协议类型', () => {
  const unauthorized = formatModelFetchError(new Error('获取模型列表失败 (401)'), {
    baseUrl: 'https://api.example.com/v1',
  });
  assert.match(unauthorized.title, /401/);
  assert.match(unauthorized.hint, /API Key/);

  const forbidden = formatModelFetchError(new Error('获取模型列表失败 (403)'), {
    baseUrl: 'https://api.example.com/v1',
  });
  assert.match(forbidden.title, /403/);
  assert.match(forbidden.hint, /分组|权限/);
  assert.match(forbidden.hint, /OpenAI \/ Claude \/ Gemini/);
});

test('formatModelFetchError: 服务端 detail 不吞掉', () => {
  const detail = formatModelFetchError(
    new Error('API 请求失败 (400): {"error":{"message":"model foo not found"}}'),
    { baseUrl: 'https://api.example.com/v1' }
  );
  assert.ok(detail.hint.includes('model foo not found'));

  const withDetail = formatModelFetchError(new Error('获取模型列表失败 (401): invalid api key'), {
    baseUrl: 'https://api.example.com/v1',
  });
  assert.match(withDetail.hint, /invalid api key/);
});

test('formatModelFetchError: 超时与未知错误也有可读文案', () => {
  const timeout = formatModelFetchError(new Error('The operation was aborted due to timeout'), {
    baseUrl: 'https://relay.example.com/v1',
  });
  assert.match(timeout.title, /超时/);

  const unknown = formatModelFetchError(new Error(''), { baseUrl: '' });
  assert.match(unknown.title, /拉取模型失败/);
  assert.ok(unknown.hint.length > 0);
});

test('suggestV1Url: 补 /v1、保留已有版本段、容忍误填完整接口路径', () => {
  assert.equal(suggestV1Url('https://a.com'), 'https://a.com/v1');
  assert.equal(suggestV1Url('https://a.com/'), 'https://a.com/v1');
  assert.equal(suggestV1Url('https://a.com/v1'), undefined);
  assert.equal(suggestV1Url('https://a.com/v1beta'), undefined);
  assert.equal(suggestV1Url('https://a.com/v1/chat/completions'), undefined);
  assert.equal(suggestV1Url('https://a.com/chat/completions'), 'https://a.com/v1');
  assert.equal(suggestV1Url('https://a.com/models'), 'https://a.com/v1');
  assert.equal(suggestV1Url(''), undefined);
  assert.equal(suggestV1Url('not a url'), undefined);
});
