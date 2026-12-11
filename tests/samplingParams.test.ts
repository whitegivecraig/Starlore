import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';
import type { ApiConfig } from '../src/types/index.ts';
import { streamChatCompletion } from '../src/utils/llmClient.ts';
import {
  buildSamplingFields,
  describeSamplingFields,
  resolveSamplerBackend,
} from '../src/utils/samplingProfile.ts';

function config(patch: Partial<ApiConfig> = {}): ApiConfig {
  return { ...DEFAULT_API_CONFIG, ...patch, apiKey: '' };
}

/** 截获一次真实请求的 payload：假 fetch 返回最小 SSE，只关心 request body */
async function captureBody(apiConfig: ApiConfig): Promise<Record<string, unknown>> {
  const original = globalThis.fetch;
  let body: Record<string, unknown> = {};
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"好"}}]}\n\n'));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as typeof fetch;
  try {
    await streamChatCompletion({
      apiConfig,
      messages: [{ role: 'user', content: '你好' }],
      onToken: () => {},
    });
  } finally {
    globalThis.fetch = original;
  }
  return body;
}

test('后端判定：端口 11434 / 1234 / 8080 / 8000 各归各家', () => {
  assert.equal(resolveSamplerBackend({ baseUrl: 'http://127.0.0.1:11434/v1' }), 'ollama');
  assert.equal(resolveSamplerBackend({ baseUrl: 'http://127.0.0.1:1234/v1' }), 'lmstudio');
  assert.equal(resolveSamplerBackend({ baseUrl: 'http://127.0.0.1:8080/v1' }), 'llamacpp');
  assert.equal(resolveSamplerBackend({ baseUrl: 'http://127.0.0.1:8000/v1' }), 'vllm');
  assert.equal(resolveSamplerBackend({ baseUrl: 'http://192.168.1.9:9000/v1' }), 'vllm');
  assert.equal(resolveSamplerBackend({ baseUrl: 'https://api.deepseek.com/v1' }), 'generic');
  // 手动指定优先于猜测
  assert.equal(
    resolveSamplerBackend({ baseUrl: 'http://127.0.0.1:9999/v1', samplerBackend: 'llamacpp' }),
    'llamacpp'
  );
});

test('llama.cpp：重复惩罚 + 回看窗口 + DRY 全部下发', async () => {
  const body = await captureBody(config({ baseUrl: 'http://127.0.0.1:8080/v1' }));
  assert.equal(body.repeat_penalty, 1.08);
  assert.equal(body.repeat_last_n, 512);
  assert.equal(body.presence_penalty, 0.1);
  assert.equal(body.frequency_penalty, 0.1);
  assert.equal(body.dry_multiplier, 0.5);
  assert.equal(body.dry_base, 1.75);
  assert.equal(body.dry_allowed_length, 2);
  assert.equal(body.dry_penalty_last_n, 512);
  assert.equal(body.min_p, 0.05);
});

test('LM Studio：发 repeat_penalty，但不发它不认的 DRY 与窗口', async () => {
  const body = await captureBody(config({ baseUrl: 'http://127.0.0.1:1234/v1' }));
  assert.equal(body.repeat_penalty, 1.08);
  assert.equal(body.presence_penalty, 0.1);
  assert.equal(body.min_p, 0.05);
  // LM Studio 没有这两个字段，发了也是被忽略，不如别发
  assert.equal('repeat_last_n' in body, false);
  assert.equal('dry_multiplier' in body, false);
  // 旧实现发的是 repetition_penalty，LM Studio 根本不认
  assert.equal('repetition_penalty' in body, false);
});

test('Ollama：只发 presence/frequency，其余字段一律不发免得 400', async () => {
  const body = await captureBody(config({ baseUrl: 'http://127.0.0.1:11434/v1' }));
  assert.equal(body.presence_penalty, 0.1);
  assert.equal(body.frequency_penalty, 0.1);
  assert.equal('repeat_penalty' in body, false);
  assert.equal('top_k' in body, false);
  assert.equal('min_p' in body, false);
  assert.match(
    describeSamplingFields(config({ baseUrl: 'http://127.0.0.1:11434/v1' })).warning ?? '',
    /Modelfile/
  );
});

test('vLLM：用 repetition_penalty 这个字段名', async () => {
  const body = await captureBody(config({ baseUrl: 'http://127.0.0.1:8000/v1' }));
  assert.equal(body.repetition_penalty, 1.08);
  assert.equal(body.min_p, 0.05);
  assert.equal('repeat_penalty' in body, false);
});

test('云端：一个方言字段都不发，只留标准参数', async () => {
  const body = await captureBody(config({ baseUrl: 'https://api.deepseek.com/v1' }));
  for (const key of [
    'repeat_penalty',
    'repetition_penalty',
    'min_p',
    'top_k',
    'repeat_last_n',
    'dry_multiplier',
    'presence_penalty',
    'frequency_penalty',
  ]) {
    assert.equal(key in body, false, `${key} 不该出现在云端请求里`);
  }
  assert.equal(body.top_p, 0.9);
});

test('档位 off：不发送任何惩罚，但 min_p 这类采样字段仍然保留', () => {
  const fields = buildSamplingFields(
    config({ baseUrl: 'http://127.0.0.1:8080/v1', antiRepeat: 'off' })
  );
  assert.equal('repeat_penalty' in fields, false);
  assert.equal('dry_multiplier' in fields, false);
  assert.equal('presence_penalty' in fields, false);
  assert.equal(fields.min_p, 0.05);
});

test('档位 strong：惩罚更重、窗口更大、DRY 更强', () => {
  const fields = buildSamplingFields(
    config({ baseUrl: 'http://127.0.0.1:8080/v1', antiRepeat: 'strong' })
  );
  assert.equal(fields.repeat_penalty, 1.16);
  assert.equal(fields.repeat_last_n, 1024);
  assert.equal(fields.dry_multiplier, 1);
  assert.equal(fields.presence_penalty, 0.25);
});

test('手工填的重复惩罚高于档位时以用户为准，且可自定义窗口', () => {
  const fields = buildSamplingFields(
    config({
      baseUrl: 'http://127.0.0.1:8080/v1',
      antiRepeat: 'mild',
      repetitionPenalty: 1.3,
      repeatWindow: 256,
    })
  );
  assert.equal(fields.repeat_penalty, 1.3);
  assert.equal(fields.repeat_last_n, 256);
});

test('脏档位值回落成 mild，不会把接口搞崩', () => {
  const fields = buildSamplingFields(
    config({
      baseUrl: 'http://127.0.0.1:8080/v1',
      antiRepeat: 'crazy' as unknown as ApiConfig['antiRepeat'],
    })
  );
  assert.equal(fields.repeat_penalty, 1.08);
});

test('设置面板拿到的后端说明与实际发送的字段一致', () => {
  const info = describeSamplingFields(config({ baseUrl: 'http://127.0.0.1:8080/v1' }));
  assert.equal(info.backend, 'llamacpp');
  assert.equal(info.label, 'llama.cpp');
  assert.ok(info.fields.includes('dry_multiplier'));
  assert.ok(info.fields.includes('repeat_penalty'));
});

test('min_p 显式设 0 时要真的发出去（0 是显式关闭，不能按未设置跳过）', () => {
  const fields = buildSamplingFields(
    config({ baseUrl: 'http://127.0.0.1:8080/v1', minP: 0 })
  );
  assert.equal(fields.min_p, 0);
});
