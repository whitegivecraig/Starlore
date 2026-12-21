import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import type { ApiConfig } from '../src/types/index.ts';
import {
  DEFAULT_FIRST_TOKEN_TIMEOUT_SEC,
  DEFAULT_IDLE_TIMEOUT_SEC,
  MIN_STREAM_TIMEOUT_SEC,
  formatApiError,
  normalizeStreamTimeoutSec,
  resolveStreamTimeouts,
  streamChatCompletion,
} from '../src/utils/llmClient.ts';

function config(patch: Partial<ApiConfig> = {}): ApiConfig {
  return { ...DEFAULT_API_CONFIG, ...patch };
}

test('秒数收敛：缺省/脏数据回默认，0 表示不限，其余夹到区间', () => {
  assert.equal(normalizeStreamTimeoutSec(undefined, 120, 3600), 120);
  assert.equal(normalizeStreamTimeoutSec(null, 120, 3600), 120);
  assert.equal(normalizeStreamTimeoutSec('', 120, 3600), 120);
  assert.equal(normalizeStreamTimeoutSec('abc', 120, 3600), 120);
  assert.equal(normalizeStreamTimeoutSec(Number.NaN, 120, 3600), 120);
  assert.equal(normalizeStreamTimeoutSec(-5, 120, 3600), 120);

  // 0 = 不限，不能被当成「太小」夹到最小值
  assert.equal(normalizeStreamTimeoutSec(0, 120, 3600), 0);

  // 太小抬到下限，太大压到上限
  assert.equal(normalizeStreamTimeoutSec(1, 120, 3600), MIN_STREAM_TIMEOUT_SEC);
  assert.equal(normalizeStreamTimeoutSec(99999, 120, 3600), 3600);

  // 字符串数字与小数
  assert.equal(normalizeStreamTimeoutSec('180', 120, 3600), 180);
  assert.equal(normalizeStreamTimeoutSec(90.6, 120, 3600), 91);
});

test('默认值：首字 120 秒、字间 45 秒', () => {
  assert.equal(DEFAULT_FIRST_TOKEN_TIMEOUT_SEC, 120);
  assert.equal(DEFAULT_IDLE_TIMEOUT_SEC, 45);
  const t = resolveStreamTimeouts(config());
  assert.equal(t.firstTokenMs, 120_000);
  assert.equal(t.idleMs, 45_000);
});

test('用户自定义与「不限」都按毫秒透传', () => {
  const custom = resolveStreamTimeouts(
    config({ firstTokenTimeoutSec: 300, idleTimeoutSec: 90 })
  );
  assert.equal(custom.firstTokenMs, 300_000);
  assert.equal(custom.idleMs, 90_000);

  const unlimited = resolveStreamTimeouts(
    config({ firstTokenTimeoutSec: 0, idleTimeoutSec: 0 })
  );
  assert.equal(unlimited.firstTokenMs, 0);
  assert.equal(unlimited.idleMs, 0);
});

test('旧存档载入：补齐默认值，脏值回默认，0 保留为不限', () => {
  const legacy = normalizePersistedState({ apiConfig: { ...DEFAULT_API_CONFIG } });
  assert.equal(legacy.apiConfig.firstTokenTimeoutSec, DEFAULT_FIRST_TOKEN_TIMEOUT_SEC);
  assert.equal(legacy.apiConfig.idleTimeoutSec, DEFAULT_IDLE_TIMEOUT_SEC);

  const unlimited = normalizePersistedState({
    apiConfig: { ...DEFAULT_API_CONFIG, firstTokenTimeoutSec: 0, idleTimeoutSec: 0 },
  });
  assert.equal(unlimited.apiConfig.firstTokenTimeoutSec, 0);
  assert.equal(unlimited.apiConfig.idleTimeoutSec, 0);

  const dirty = normalizePersistedState({
    apiConfig: {
      ...DEFAULT_API_CONFIG,
      firstTokenTimeoutSec: Number.NaN,
      idleTimeoutSec: -12,
    } as ApiConfig,
  });
  assert.equal(dirty.apiConfig.firstTokenTimeoutSec, DEFAULT_FIRST_TOKEN_TIMEOUT_SEC);
  assert.equal(dirty.apiConfig.idleTimeoutSec, DEFAULT_IDLE_TIMEOUT_SEC);

  const huge = normalizePersistedState({
    apiConfig: { ...DEFAULT_API_CONFIG, firstTokenTimeoutSec: 86_400, idleTimeoutSec: 86_400 },
  });
  assert.equal(huge.apiConfig.firstTokenTimeoutSec, 3600);
  assert.equal(huge.apiConfig.idleTimeoutSec, 1800);
});

test('切回旧接口档位时，档位里的旧值也被收敛', () => {
  const state = normalizePersistedState({
    apiConfig: { ...DEFAULT_API_CONFIG, firstTokenTimeoutSec: 0, idleTimeoutSec: 0 },
  });
  // 手动弄脏档位，模拟旧版本存档里没有这两个字段
  const profiles = state.apiConfig.profiles!.map((p) => ({
    ...p,
    config: { ...p.config, firstTokenTimeoutSec: undefined, idleTimeoutSec: -1 } as ApiConfig,
  }));
  const reloaded = normalizePersistedState({
    apiConfig: { ...state.apiConfig, profiles } as ApiConfig,
  });
  for (const profile of reloaded.apiConfig.profiles!) {
    assert.equal(profile.config.firstTokenTimeoutSec, DEFAULT_FIRST_TOKEN_TIMEOUT_SEC);
    assert.equal(profile.config.idleTimeoutSec, DEFAULT_IDLE_TIMEOUT_SEC);
  }
});

test('首字超时的报错会告诉用户当前上限与去哪里改', () => {
  const err = new Error('等待首字超时：超过 300 秒没有收到任何数据');
  const info = formatApiError(err, config({ firstTokenTimeoutSec: 300 }));
  assert.match(info.title, /首字/);
  assert.match(info.hint, /300 秒/);
  assert.match(info.hint, /设置 → 模型与引擎 → 接口与模型/);
  assert.match(info.hint, /流式等待上限/);
  assert.match(info.hint, /0 表示一直等/);
});

test('字间超时的报错会说明已写内容不会丢', () => {
  const err = new Error('生成中断超时：超过 90 秒没有收到新分片');
  const info = formatApiError(err, config({ idleTimeoutSec: 90 }));
  assert.match(info.title, /卡住/);
  assert.match(info.hint, /90 秒/);
  assert.match(info.hint, /留在气泡里|保留/);
});

test('不限模式下的超时文案不会写出「0 秒」', () => {
  const info = formatApiError(
    new Error('等待首字超时：超过 0 秒没有收到任何数据'),
    config({ firstTokenTimeoutSec: 0 })
  );
  assert.match(info.hint, /不限/);
  assert.ok(!/是 0 秒/.test(info.hint));
});

// --- 真实流式行为：首字阶段与字间阶段各自用自己的上限 ---

/** 造一个「永不结束」的 SSE 流：给完 parts 后既不 close 也不再发数据，模拟服务端卡住 */
function stalledStream(parts: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

const sse = (content: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

async function withStubbedFetch<T>(response: Response, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => response) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test('首字前卡住：用「首字等待上限」截停，且报的是首字超时', async () => {
  const err = await withStubbedFetch(stalledStream([]), () =>
    streamChatCompletion({
      apiConfig: config({ firstTokenTimeoutSec: 5, idleTimeoutSec: 0 }),
      messages: [{ role: 'user', content: 'hi' }],
      onToken: () => {},
    }).then(
      () => null,
      (e: unknown) => e as Error
    )
  );
  assert.ok(err, '应当抛错而不是一直挂着');
  assert.match(err.message, /等待首字超时/);
});

test('已出字后卡住：切到「字间空闲上限」，已生成内容不丢', async () => {
  let streamed = '';
  const err = await withStubbedFetch(stalledStream([sse('第一句话')]), () =>
    streamChatCompletion({
      apiConfig: config({ firstTokenTimeoutSec: 0, idleTimeoutSec: 5 }),
      messages: [{ role: 'user', content: 'hi' }],
      onToken: (full) => {
        streamed = full;
      },
    }).then(
      () => null,
      (e: unknown) => e as Error
    )
  );
  assert.ok(err, '应当抛错');
  assert.match(err.message, /生成中断超时/);
  assert.equal(streamed, '第一句话');
});
