import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiConfig } from '../src/types/index.ts';
import { testApiConnection } from '../src/components/settings/apiConnectionTest.ts';
import {
  formatApiError,
  requestChatCompletion,
  streamChatCompletion,
} from '../src/utils/llmClient.ts';
import {
  applyApiParamRule,
  clearParamRuleCache,
  parseApiParamCompatError,
} from '../src/utils/apiParamCompat.ts';
import { resolveDisableThinking } from '../src/utils/thinkingControl.ts';

function makeConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    baseUrl: 'https://relay.example.com/v1',
    apiKey: 'sk-test-123456',
    model: 'k3',
    temperature: 0.75,
    topP: 0.9,
    maxTokens: 512,
    contextWindow: 12,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function withMockFetch<T>(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  fn: () => Promise<T>
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return handler(url, init);
  }) as typeof fetch;
  return fn().finally(() => {
    globalThis.fetch = original;
  });
}

test('parseApiParamCompatError: 覆盖 Kimi / OpenAI / Claude / Gemini / 国产模型常见 400', () => {
  // Kimi K3 / 中转别名
  assert.deepEqual(
    parseApiParamCompatError(400, 'invalid temperature: only 1 is allowed for this model'),
    { kind: 'fixed_temperature', value: 1 }
  );
  // OpenAI o1/o3/gpt-5
  assert.deepEqual(
    parseApiParamCompatError(
      400,
      "Unsupported value: 'temperature' does not support 0.75 with this model. Only the default (1) value is supported."
    ),
    { kind: 'fixed_temperature', value: 1 }
  );
  assert.deepEqual(
    parseApiParamCompatError(
      400,
      "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."
    ),
    { kind: 'rename_max_tokens' }
  );
  assert.deepEqual(
    parseApiParamCompatError(
      400,
      "Invalid value: 'none'. Supported values are: 'low', 'medium', and 'high'.",
      { model: 'gpt-5-alias', reasoning_effort: 'none' }
    ),
    { kind: 'omit_field', field: 'reasoning_effort' }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, "Unsupported parameter: 'temperature' is not supported with this model."),
    { kind: 'omit_field', field: 'temperature' }
  );
  // Anthropic Claude 4.x/5.x
  assert.deepEqual(
    parseApiParamCompatError(400, 'temperature and top_p cannot both be specified for this model'),
    { kind: 'omit_field', field: 'top_p' }
  );
  // Gemini thinkingBudget
  assert.deepEqual(
    parseApiParamCompatError(400, 'thinkingBudget 0 is not supported for this model'),
    { kind: 'omit_field', field: 'thinkingConfig' }
  );
  // 思考控制 / 采样惩罚字段
  assert.deepEqual(
    parseApiParamCompatError(400, "Unknown field 'chat_template_kwargs'"),
    { kind: 'omit_field', field: 'chat_template_kwargs' }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, "Unsupported parameter: 'enable_thinking'"),
    { kind: 'omit_field', field: 'enable_thinking' }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, 'thinking cannot be disabled for this model'),
    { kind: 'omit_field', field: 'thinking' }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, "Unsupported parameter: 'presence_penalty'"),
    { kind: 'omit_field', field: 'presence_penalty' }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, "unexpected parameter 'min_p'"),
    { kind: 'omit_field', field: 'min_p' }
  );
});

test('parseApiParamCompatError: 不误判范围报错、无关 400 或非 400', () => {
  assert.equal(parseApiParamCompatError(400, 'temperature must be between 0 and 2'), null);
  assert.equal(parseApiParamCompatError(400, 'temperature must be in [0, 1]'), null);
  assert.equal(parseApiParamCompatError(500, 'invalid temperature: only 1 is allowed for this model'), null);
  assert.equal(parseApiParamCompatError(400, 'invalid model: model not found'), null);
  assert.equal(parseApiParamCompatError(400, "Unsupported parameter: 'messages'"), null);
  // 未传 reasoning_effort 时不误判 Invalid value: 'none'
  assert.equal(
    parseApiParamCompatError(
      400,
      "Invalid value: 'none'. Supported values are: 'low', 'medium', and 'high'.",
      { model: 'other' }
    ),
    null
  );
});

test('applyApiParamRule: 兼容三协议改写且保持幂等', () => {
  const openai: Record<string, unknown> = { max_tokens: 200, temperature: 0.75, top_p: 0.9 };
  assert.equal(applyApiParamRule('openai', openai, { kind: 'rename_max_tokens' }), true);
  assert.equal(openai.max_completion_tokens, 200);
  assert.equal('max_tokens' in openai, false);
  assert.equal(applyApiParamRule('openai', openai, { kind: 'rename_max_tokens' }), false);

  assert.equal(applyApiParamRule('openai', openai, { kind: 'fixed_temperature', value: 1 }), true);
  assert.equal(openai.temperature, 1);
  assert.equal(applyApiParamRule('openai', openai, { kind: 'fixed_temperature', value: 1 }), false);

  const gemini: Record<string, unknown> = {
    generationConfig: { temperature: 0.5, topP: 0.9, thinkingConfig: { thinkingBudget: 0 } },
  };
  assert.equal(applyApiParamRule('gemini', gemini, { kind: 'omit_field', field: 'thinkingConfig' }), true);
  assert.equal('thinkingConfig' in (gemini.generationConfig as Record<string, unknown>), false);
  assert.equal(applyApiParamRule('gemini', gemini, { kind: 'omit_field', field: 'top_p' }), true);
  assert.equal('topP' in (gemini.generationConfig as Record<string, unknown>), false);
});

test('thinkingControl: OpenAI o1/o3/o4、QwQ 及中转渠道前缀自动跳过 reasoning_effort: none', () => {
  for (const model of ['o1', 'o1-mini', 'o3', 'o3-mini', 'o4-mini', 'openai/o3-pro', 'qwq-32b', '[官转]o3-mini', '[特价]k3']) {
    assert.equal(
      resolveDisableThinking({ model, disableThinking: true }).strategy,
      'forced-skip',
      model
    );
  }
});

test('中转站专项: 中文报错、LiteLLM 套壳 JSON、OpenAI 官方措辞与 HTTP 422 校验', async () => {
  // 中文报错（国内 One-API / New-API）
  assert.deepEqual(
    parseApiParamCompatError(400, '该模型仅支持 temperature=1'),
    { kind: 'fixed_temperature', value: 1 }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, '温度参数仅允许设置为 1'),
    { kind: 'fixed_temperature', value: 1 }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, '不支持的参数：reasoning_effort'),
    { kind: 'omit_field', field: 'reasoning_effort' }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, '不支持 max_tokens，请使用 max_completion_tokens'),
    { kind: 'rename_max_tokens' }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, 'temperature 和 top_p 不能同时设置'),
    { kind: 'omit_field', field: 'top_p' }
  );

  // LiteLLM / New-API 套壳转义 JSON
  assert.deepEqual(
    parseApiParamCompatError(
      400,
      'litellm.BadRequestError: OpenAIException - {\\"error\\": {\\"message\\": \\"Unrecognized request argument supplied: reasoning_effort\\"}} (request id: 20261226)'
    ),
    { kind: 'omit_field', field: 'reasoning_effort' }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, "Invalid value for 'temperature': 0.75 is not supported. Supported value: 1"),
    { kind: 'fixed_temperature', value: 1 }
  );
  assert.deepEqual(
    parseApiParamCompatError(400, 'max_tokens is deprecated in favor of max_completion_tokens'),
    { kind: 'rename_max_tokens' }
  );

  // FastAPI / vLLM 返回 HTTP 422 + { detail: [...] }
  clearParamRuleCache();
  let calls = 0;
  await withMockFetch(
    (_url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if ('reasoning_effort' in body) {
        return jsonResponse(
          { detail: [{ loc: ['body', 'reasoning_effort'], msg: 'Extra inputs are not permitted' }] },
          422
        );
      }
      return jsonResponse({ choices: [{ message: { content: 'vllm-ok' }, finish_reason: 'stop' }] });
    },
    async () => {
      const reply = await requestChatCompletion({
        apiConfig: makeConfig({ model: 'custom-vllm-422', disableThinking: true }),
        messages: [{ role: 'user', content: 'hi' }],
      });
      assert.equal(reply, 'vllm-ok');
      assert.equal(calls, 2);
    }
  );
  clearParamRuleCache();
});

test('requestChatCompletion: Kimi k3 报错仅允许 temperature=1 时自动重试并缓存', async () => {
  clearParamRuleCache();
  const seenTemps: Array<unknown> = [];

  await withMockFetch(
    (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenTemps.push(body.temperature);
      if (body.temperature !== 1) {
        return jsonResponse(
          { error: { message: 'invalid temperature: only 1 is allowed for this model' } },
          400
        );
      }
      return jsonResponse({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
    },
    async () => {
      const res = await testApiConnection(makeConfig({ model: 'k3' }));
      assert.equal(res.ok, true);
      assert.deepEqual(seenTemps, [0, 1]);

      const reply2 = await requestChatCompletion({
        apiConfig: makeConfig({ model: 'k3' }),
        messages: [{ role: 'user', content: 'hi' }],
        temperature: 0.2,
      });
      assert.equal(reply2, 'ok');
      assert.deepEqual(seenTemps, [0, 1, 1]);
    }
  );
  clearParamRuleCache();
});

test('requestChatCompletion: gpt-5 别名连续被拒 4 个字段时多轮自适应收齐并缓存', async () => {
  clearParamRuleCache();
  const attempts: Array<Record<string, unknown>> = [];

  await withMockFetch(
    (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      attempts.push(body);
      if ('max_tokens' in body) {
        return jsonResponse(
          { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } },
          400
        );
      }
      if ('reasoning_effort' in body && body.reasoning_effort === 'none') {
        return jsonResponse(
          { error: { message: "Invalid value: 'none'. Supported values are: 'low', 'medium', and 'high'." } },
          400
        );
      }
      if ('temperature' in body && body.temperature !== 1) {
        return jsonResponse(
          { error: { message: "Unsupported value: 'temperature' does not support 0.75 with this model. Only the default (1) value is supported." } },
          400
        );
      }
      if ('top_p' in body) {
        return jsonResponse(
          { error: { message: "Unsupported parameter: 'top_p' is not supported with this model." } },
          400
        );
      }
      return jsonResponse({ choices: [{ message: { content: 'gpt5-ok' }, finish_reason: 'stop' }] });
    },
    async () => {
      const cfg = makeConfig({ model: 'my-gpt5-alias', disableThinking: true });
      const reply1 = await requestChatCompletion({
        apiConfig: cfg,
        messages: [{ role: 'user', content: 'hi' }],
        temperature: 0.75,
        maxTokens: 128,
      });
      assert.equal(reply1, 'gpt5-ok');
      assert.equal(attempts.length, 5); // 初次 + 4 次规则修正

      // 第二次请求直接命中 4 条缓存，首包一次性成功
      const reply2 = await requestChatCompletion({
        apiConfig: cfg,
        messages: [{ role: 'user', content: 'again' }],
        temperature: 0.4,
        maxTokens: 64,
      });
      assert.equal(reply2, 'gpt5-ok');
      assert.equal(attempts.length, 6);
      assert.equal(attempts[5].max_completion_tokens, 64);
      assert.equal(attempts[5].temperature, 1);
      assert.equal('max_tokens' in attempts[5], false);
      assert.equal('top_p' in attempts[5], false);
      assert.equal('reasoning_effort' in attempts[5], false);
    }
  );
  clearParamRuleCache();
});

test('Anthropic Claude 4.x+ 互斥 temperature 与 top_p 时保留 temperature 并移除 top_p', async () => {
  clearParamRuleCache();
  let calls = 0;

  await withMockFetch(
    (_url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if ('temperature' in body && 'top_p' in body) {
        return jsonResponse(
          { error: { message: 'temperature and top_p cannot both be specified for this model' } },
          400
        );
      }
      return jsonResponse({
        content: [{ type: 'text', text: 'claude-ok' }],
        stop_reason: 'end_turn',
      });
    },
    async () => {
      const reply = await requestChatCompletion({
        apiConfig: makeConfig({
          protocol: 'anthropic',
          baseUrl: 'https://api.anthropic.com/v1',
          model: 'claude-sonnet-4-6',
          topP: 0.9,
        }),
        messages: [{ role: 'user', content: 'hi' }],
        temperature: 0.7,
      });
      assert.equal(reply, 'claude-ok');
      assert.equal(calls, 2);
    }
  );
  clearParamRuleCache();
});

test('Gemini 别名拒绝 thinkingBudget=0 时移除 thinkingConfig 并流式成功', async () => {
  clearParamRuleCache();
  let calls = 0;

  await withMockFetch(
    (_url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body ?? '{}')) as { generationConfig?: Record<string, unknown> };
      if (body.generationConfig?.thinkingConfig) {
        return jsonResponse(
          { error: { message: 'thinkingBudget 0 is not supported for this model' } },
          400
        );
      }
      const sse =
        'data: {"candidates":[{"content":{"parts":[{"text":"gemini-ok"}]},"finishReason":"STOP"}]}\n\n';
      return new Response(sse, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    },
    async () => {
      const text = await streamChatCompletion({
        apiConfig: makeConfig({
          protocol: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          model: 'gemini-relay-custom',
          disableThinking: true,
        }),
        messages: [{ role: 'user', content: 'hi' }],
        onToken: () => {},
      });
      assert.equal(text, 'gemini-ok');
      assert.equal(calls, 2);
    }
  );
  clearParamRuleCache();
});

test('requestChatCompletion: 同一规则重试一次后仍报 400 则停止，不死循环', async () => {
  clearParamRuleCache();
  let calls = 0;

  await withMockFetch(
    () => {
      calls++;
      return jsonResponse(
        { error: { message: 'invalid temperature: only 1 is allowed for this model' } },
        400
      );
    },
    async () => {
      await assert.rejects(
        () =>
          requestChatCompletion({
            apiConfig: makeConfig({ model: 'stubborn-k3' }),
            messages: [{ role: 'user', content: 'ping' }],
            temperature: 0.75,
          }),
        /API 请求失败 \(400\): invalid temperature/
      );
      assert.equal(calls, 2);
    }
  );
  clearParamRuleCache();
});

test('formatApiError: 对 temperature 与 max_tokens 400 给出明确中文指引', () => {
  const tempErr = formatApiError(
    new Error('API 请求失败 (400): invalid temperature: only 1 is allowed for this model'),
    makeConfig({ model: 'k3' })
  );
  assert.match(tempErr.title, /请求参数/);
  assert.match(tempErr.hint, /仅允许 temperature = 1/);

  const maxErr = formatApiError(
    new Error("API 请求失败 (400): Unsupported parameter: 'max_tokens' is not supported. Use 'max_completion_tokens' instead."),
    makeConfig({ model: 'o3' })
  );
  assert.match(maxErr.hint, /max_completion_tokens/);
});
