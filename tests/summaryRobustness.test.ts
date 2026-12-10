import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSessionSummary } from '../src/utils/sessionMemory.ts';
import {
  applyDisableThinkingParams,
  isDeepSeekV4Model,
} from '../src/utils/llmClient.ts';
import { resolveDisableThinking } from '../src/utils/thinkingControl.ts';

const FIVE_SECTIONS = {
  '角色与人设锚点': '林雾冷静克制，在意旧怀表。',
  '关系现状': '与沈墨仍互相试探。',
  '关键事件': '两人在星港交换了钥匙。',
  '未解决悬念': '第三枚钥匙下落不明。',
  '世界变化': '北境冰原的航道解冻。',
};

test('parseSessionSummary: keeps the classic five-section plain text format', () => {
  const raw = `【角色与人设锚点】
林雾冷静克制，在意旧怀表。
【关系现状】
与沈墨仍互相试探。
【关键事件】
两人在星港交换了钥匙。
【未解决悬念】
第三枚钥匙下落不明。
【世界变化】
北境冰原的航道解冻。`;
  const parsed = parseSessionSummary(raw);
  assert.ok(parsed.includes('【角色与人设锚点】'));
  assert.ok(parsed.includes('【世界变化】'));
  assert.equal((parsed.match(/【[^】]+】/g) ?? []).length, 5);
});

test('parseSessionSummary: tolerates Markdown bold/heading wrappers', () => {
  const raw = `**【角色与人设锚点】** 林雾冷静克制。
## 【关系现状】
与沈墨仍互相试探。
__【关键事件】__
两人在星港交换了钥匙。
**[未解决悬念]**
第三枚钥匙下落不明。
### 世界变化
北境冰原的航道解冻。`;
  const parsed = parseSessionSummary(raw);
  assert.equal((parsed.match(/【[^】]+】/g) ?? []).length, 5);
  assert.ok(parsed.includes('【关键事件】'));
  assert.ok(parsed.includes('【未解决悬念】'));
  assert.equal(parsed.includes('**'), false);
});

test('parseSessionSummary: accepts JSON object output (bare and fenced)', () => {
  for (const raw of [
    JSON.stringify(FIVE_SECTIONS),
    `\`\`\`json\n${JSON.stringify(FIVE_SECTIONS)}\n\`\`\``,
  ]) {
    const parsed = parseSessionSummary(raw);
    assert.equal((parsed.match(/【[^】]+】/g) ?? []).length, 5);
    assert.ok(parsed.includes('两人在星港交换了钥匙。'));
  }
});

test('parseSessionSummary: accepts JSON arrays and nested summary wrappers', () => {
  const array = [
    { title: '角色与人设锚点', content: FIVE_SECTIONS['角色与人设锚点'] },
    { title: '关系现状', content: FIVE_SECTIONS['关系现状'] },
    { title: '关键事件', content: FIVE_SECTIONS['关键事件'] },
    { title: '未解决悬念', content: FIVE_SECTIONS['未解决悬念'] },
    { title: '世界变化', content: FIVE_SECTIONS['世界变化'] },
  ];
  const wrapped = JSON.stringify({ summary: FIVE_SECTIONS });
  for (const raw of [JSON.stringify(array), wrapped]) {
    const parsed = parseSessionSummary(raw);
    assert.equal((parsed.match(/【[^】]+】/g) ?? []).length, 5);
  }
});

test('parseSessionSummary: accepts English JSON keys as aliases', () => {
  const raw = JSON.stringify({
    role: '林雾冷静克制。',
    relationship: '与沈墨互相试探。',
    events: '交换了钥匙。',
    unresolved: '第三枚钥匙下落不明。',
    world: '航道解冻。',
  });
  const parsed = parseSessionSummary(raw);
  assert.equal((parsed.match(/【[^】]+】/g) ?? []).length, 5);
  assert.ok(parsed.includes('【未解决悬念】'));
});

test('parseSessionSummary: still rejects fewer than three sections with a preview', () => {
  assert.throws(
    () => parseSessionSummary('模型输出了一段没有分段的内容，这里是要被带出来的原始片段。'),
    (err: Error) => err.message.includes('原始输出') && err.message.includes('要被带出来的原始片段')
  );
});

test('DeepSeek V4 detection covers Flash / 1017 but not legacy chat models', () => {
  assert.equal(isDeepSeekV4Model('deepseek-flash'), true);
  assert.equal(isDeepSeekV4Model('DeepSeek-V4.1-Flash-1017'), true);
  assert.equal(isDeepSeekV4Model('deepseek-ai/DeepSeek-V4.1-Flash-1017'), true);
  assert.equal(isDeepSeekV4Model('DeepSeek 1017'), true);
  assert.equal(isDeepSeekV4Model('deepseek-chat'), false);
  assert.equal(isDeepSeekV4Model('gpt-4o-mini'), false);
  assert.equal(isDeepSeekV4Model(undefined), false);
});

test('applyDisableThinkingParams: sends thinking.type=disabled for DeepSeek V4', () => {
  const payload: Record<string, unknown> = {};
  applyDisableThinkingParams(payload, { model: 'deepseek-flash', disableThinking: true });
  assert.deepEqual(payload.thinking, { type: 'disabled' });
  assert.equal(payload.reasoning_effort, undefined);

  const legacy: Record<string, unknown> = {};
  applyDisableThinkingParams(legacy, { model: 'gpt-4o-mini', disableThinking: true });
  assert.equal(legacy.reasoning_effort, 'none');
  assert.equal(legacy.thinking, undefined);
});

test('applyDisableThinkingParams: respects disableThinking=false', () => {
  const payload: Record<string, unknown> = {};
  applyDisableThinkingParams(payload, { model: 'deepseek-flash', disableThinking: false });
  assert.equal(payload.thinking, undefined);
  assert.equal(payload.reasoning_effort, undefined);
});

test('thinkingControl: dispatches the right disable-switch dialect per vendor', () => {
  const strategy = (model: string, baseUrl = 'https://api.example.com/v1', protocol?: 'openai' | 'anthropic' | 'gemini') =>
    resolveDisableThinking({ model, baseUrl, protocol, disableThinking: true }).strategy;

  // thinking.type=disabled 方言
  assert.equal(strategy('glm-4.6'), 'glm');
  assert.equal(strategy('kimi-k2.6'), 'kimi');
  assert.equal(strategy('MiniMax-M3'), 'minimax');
  // Qwen3 方言
  assert.equal(strategy('qwen3-32b'), 'qwen3-template');
  assert.equal(strategy('qwen3-max', 'https://dashscope.aliyuncs.com/compatible-mode/v1'), 'qwen3-dashscope');
  // 网关方言
  assert.equal(strategy('deepseek-chat', 'https://openrouter.ai/api/v1'), 'openrouter');
  assert.equal(strategy('qwen3:8b', 'http://127.0.0.1:11434/v1'), 'ollama');
  // 通用兜底
  assert.equal(strategy('gpt-4o-mini'), 'generic');
});

test('thinkingControl: injects vendor-specific fields into the payload', () => {
  const glm: Record<string, unknown> = {};
  applyDisableThinkingParams(glm, { model: 'glm-4.6', disableThinking: true });
  assert.deepEqual(glm.thinking, { type: 'disabled' });

  const qwen: Record<string, unknown> = {};
  applyDisableThinkingParams(qwen, { model: 'qwen3-32b', disableThinking: true });
  assert.deepEqual(qwen.chat_template_kwargs, { enable_thinking: false });

  const bailian: Record<string, unknown> = {};
  applyDisableThinkingParams(bailian, {
    model: 'qwen3-max',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    disableThinking: true,
  });
  assert.equal(bailian.enable_thinking, false);
  assert.equal(bailian.chat_template_kwargs, undefined);

  const router: Record<string, unknown> = {};
  applyDisableThinkingParams(router, {
    model: 'deepseek-chat',
    baseUrl: 'https://openrouter.ai/api/v1',
    disableThinking: true,
  });
  assert.deepEqual(router.reasoning, { effort: 'none' });

  const ollama: Record<string, unknown> = {};
  applyDisableThinkingParams(ollama, {
    model: 'qwen3:8b',
    baseUrl: 'http://127.0.0.1:11434/v1',
    disableThinking: true,
  });
  assert.equal(ollama.think, false);
});

test('thinkingControl: skips forced-thinking models to avoid HTTP 400', () => {
  const forced = [
    'glm-5.4',
    'glm-5.3-flash',
    'kimi-k3.1-pro',
    'kimi-k2.7-code',
    'claude-opus-5.5',
    'MiniMax-M2.5',
    'deepseek-reasoner',
  ];
  for (const model of forced) {
    const resolved = resolveDisableThinking({ model, disableThinking: true });
    assert.equal(resolved.strategy, 'forced-skip', model);
    const payload: Record<string, unknown> = {};
    applyDisableThinkingParams(payload, { model, disableThinking: true });
    assert.deepEqual(Object.keys(payload), [], model);
  }
});

test('thinkingControl: Gemini native protocol uses thinkingBudget=0, not OpenAI fields', () => {
  const resolved = resolveDisableThinking({
    model: 'gemini-2.5-flash',
    protocol: 'gemini',
    disableThinking: true,
  });
  assert.equal(resolved.strategy, 'gemini-budget-zero');
  const payload: Record<string, unknown> = { generationConfig: { temperature: 0.3 } };
  applyDisableThinkingParams(payload, {
    model: 'gemini-2.5-flash',
    protocol: 'gemini',
    disableThinking: true,
  });
  assert.deepEqual(payload.generationConfig, {
    temperature: 0.3,
    thinkingConfig: { thinkingBudget: 0 },
  });
  assert.equal(payload.reasoning_effort, undefined);
  assert.equal(payload.thinking, undefined);

  // Gemini Pro 无法关闭思考
  assert.equal(
    resolveDisableThinking({ model: 'gemini-2.5-pro', protocol: 'gemini', disableThinking: true }).strategy,
    'gemini-pro-forced'
  );
});

test('thinkingControl: Anthropic native protocol needs no patch', () => {
  const resolved = resolveDisableThinking({
    model: 'claude-sonnet-4-6',
    protocol: 'anthropic',
    disableThinking: true,
  });
  assert.equal(resolved.strategy, 'anthropic-default-off');
  const payload: Record<string, unknown> = { model: 'claude-sonnet-4-6' };
  applyDisableThinkingParams(payload, {
    model: 'claude-sonnet-4-6',
    protocol: 'anthropic',
    disableThinking: true,
  });
  assert.deepEqual(Object.keys(payload), ['model']);
});
