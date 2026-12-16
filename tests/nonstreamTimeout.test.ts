import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';
import type { ApiConfig, OpenAIMessage } from '../src/types/index.ts';
import {
  DEFAULT_CHAT_TIMEOUT_MS,
  requestChatCompletion,
} from '../src/utils/llmClient.ts';
import { nativeFetch, __setNativeHttpRuntimeForTests } from '../src/utils/nativeHttp.ts';
import { requestTaskChatCompletion } from '../src/utils/sidecarClient.ts';

interface CapturedCall {
  cmd: string;
  args?: Record<string, unknown>;
}

/** 捕获 native_http_fetch 的 mock 运行时：记录调用并返回合法 OpenAI 响应。 */
function createCaptureRuntime() {
  const calls: CapturedCall[] = [];
  const runtime = {
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === 'native_http_fetch') {
        return {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          }),
          bodyEncoding: 'utf8',
        };
      }
      throw new Error(`unexpected invoke: ${cmd}`);
    },
    listen: async () => async () => {},
  };
  return { runtime, calls };
}

function config(patch: Partial<ApiConfig> = {}): ApiConfig {
  return { ...DEFAULT_API_CONFIG, ...patch };
}

const messages: OpenAIMessage[] = [{ role: 'user', content: 'hi' }];

test('非流式后台请求默认带 300s 总超时（本地慢模型总结不再被 30s 掐断）', async () => {
  const { runtime, calls } = createCaptureRuntime();
  __setNativeHttpRuntimeForTests(runtime);
  try {
    const reply = await requestChatCompletion({ apiConfig: config(), messages });
    assert.equal(reply, 'ok');
    const fetchCall = calls.find((c) => c.cmd === 'native_http_fetch');
    assert.ok(fetchCall?.args?.req, '应当发出 native_http_fetch');
    assert.equal(
      (fetchCall!.args!.req as { timeoutMs?: number }).timeoutMs,
      DEFAULT_CHAT_TIMEOUT_MS
    );
    assert.equal(DEFAULT_CHAT_TIMEOUT_MS, 300_000);
  } finally {
    __setNativeHttpRuntimeForTests(null);
  }
});

test('调用方可显式缩短/延长非流式总超时', async () => {
  const { runtime, calls } = createCaptureRuntime();
  __setNativeHttpRuntimeForTests(runtime);
  try {
    await requestChatCompletion({ apiConfig: config(), messages, timeoutMs: 15_000 });
    const req = calls.find((c) => c.cmd === 'native_http_fetch')!.args!
      .req as { timeoutMs?: number };
    assert.equal(req.timeoutMs, 15_000);
  } finally {
    __setNativeHttpRuntimeForTests(null);
  }
});

test('nativeFetch 原样透传 timeoutMs 给 Rust 侧', async () => {
  const { runtime, calls } = createCaptureRuntime();
  __setNativeHttpRuntimeForTests(runtime);
  try {
    await nativeFetch('http://127.0.0.1:1234/v1/chat/completions', {
      method: 'POST',
      body: '{}',
      timeoutMs: 123_456,
    });
    const req = calls.find((c) => c.cmd === 'native_http_fetch')!.args!
      .req as { timeoutMs?: number };
    assert.equal(req.timeoutMs, 123_456);
  } finally {
    __setNativeHttpRuntimeForTests(null);
  }
});

test('旁路任务把 timeoutMs 透传给底层请求（含主模型回退）', async () => {
  const seen: Array<number | undefined> = [];
  await requestTaskChatCompletion({
    apiConfig: config(),
    task: 'summary',
    messages,
    timeoutMs: 240_000,
    allowFallback: false,
    requester: (async (p: { timeoutMs?: number }) => {
      seen.push(p.timeoutMs);
      return 'ok';
    }) as typeof requestChatCompletion,
  });
  assert.deepEqual(seen, [240_000]);
});
