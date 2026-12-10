import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clipSummaryText,
  parseSessionSummary,
  resolveSummaryCharLimit,
  SUMMARY_CHAR_LIMIT_MAX,
  SUMMARY_CHAR_LIMIT_MIN,
  summarizeSession,
  summaryTokenBudget,
} from '../src/utils/sessionMemory.ts';

const FULL_SUMMARY = `【角色与人设锚点】
林雾冷静克制，在意旧怀表。
【关系现状】
与沈墨仍互相试探。
【关键事件】
两人在星港交换了钥匙。
【未解决悬念】
第三枚钥匙下落不明。
【世界变化】
北境冰原的航道解冻。`;

test('summaryTokenBudget: fixed 1400 is gone, budget grows with the previous summary', () => {
  // 首次总结也要够写满五段
  assert.equal(summaryTokenBudget(), summaryTokenBudget(null));
  assert.ok(summaryTokenBudget() >= 2600, '默认上限下不该再给 1400 这种写不完的预算');
  // 旧摘要越长，输出预算越大（旧摘要必须整段保留）
  assert.ok(summaryTokenBudget('x'.repeat(3000)) > summaryTokenBudget());
  assert.ok(summaryTokenBudget('x'.repeat(3000)) < summaryTokenBudget('x'.repeat(6000)));
  // 上限收敛到 4096，避免 GLM / Qwen 这类单次输出上限 4096 的接口直接 400
  assert.equal(summaryTokenBudget('x'.repeat(100_000)), 4096);
});

test('summaryTokenBudget: follows the user-configured char limit', () => {
  assert.ok(summaryTokenBudget(null, 6000) > summaryTokenBudget(null, 1200));
  assert.equal(summaryTokenBudget(null, 1200), 2600, '小上限也不该低于能写满五段的底线');
});

test('resolveSummaryCharLimit: clamps dirty or missing values to the legal range', () => {
  assert.equal(resolveSummaryCharLimit(undefined), 3000);
  assert.equal(resolveSummaryCharLimit(0), 3000);
  assert.equal(resolveSummaryCharLimit(Number.NaN), 3000);
  assert.equal(resolveSummaryCharLimit(100), SUMMARY_CHAR_LIMIT_MIN);
  assert.equal(resolveSummaryCharLimit(99_999), SUMMARY_CHAR_LIMIT_MAX);
  assert.equal(resolveSummaryCharLimit(4200), 4200);
});

test('clipSummaryText: cuts on a line boundary instead of mid-sentence', () => {
  const long = ['【关键事件】', '第一行内容。'.repeat(40), '第二行内容。'.repeat(40), '【世界变化】', '无重要变化。'].join('\n');
  const clipped = clipSummaryText(long, 200);
  assert.ok(clipped.length <= 200);
  assert.ok(clipped.endsWith('…'));
  // 不能把「第一行内容」这类完整行劈成半截
  const body = clipped.slice(0, -1).trimEnd();
  const lastLine = body.slice(body.lastIndexOf('\n') + 1);
  assert.ok(lastLine.endsWith('。'), `末行被劈开：${lastLine.slice(-8)}`);
  // 没超限时原样返回，不额外加省略号
  assert.equal(clipSummaryText('【关系现状】\n无变化。', 200), '【关系现状】\n无变化。');
});

test('parseSessionSummary: drops the half-written tail section when output was truncated', () => {
  const truncatedRaw = `${FULL_SUMMARY.split('【世界变化】')[0]}【世界变化】
北境冰原的航道`;
  const parsed = parseSessionSummary(truncatedRaw, true);
  assert.equal((parsed.match(/【[^】]+】/g) ?? []).length, 4);
  assert.equal(parsed.includes('北境冰原的航道'), false);
  // 未标记截断时保持原行为，不会凭空丢段
  const rawWithoutFlag = parseSessionSummary(truncatedRaw);
  assert.equal(rawWithoutFlag.includes('北境冰原的航道'), true);
});

test('summarizeSession: retries with a bigger budget when the model hits length', async () => {
  const budgets: number[] = [];
  const systems: string[] = [];
  let call = 0;

  const requester = async (params: {
    messages: Array<{ role: string; content: string }>;
    maxTokens?: number;
    onFinishReason?: (reason: string) => void;
  }) => {
    call += 1;
    budgets.push(params.maxTokens ?? 0);
    systems.push(params.messages[0]?.content ?? '');
    if (call === 1) {
      params.onFinishReason?.('length');
      // 第一次被截断：末段只写了半句
      return `${FULL_SUMMARY.split('【世界变化】')[0]}【世界变化】\n北境冰原的航道`;
    }
    params.onFinishReason?.('stop');
    return FULL_SUMMARY;
  };

  const result = await summarizeSession({
    apiConfig: { baseUrl: 'http://127.0.0.1:1234/v1', apiKey: '', model: 'test', temperature: 0.3, maxTokens: 512, contextWindow: 8192, systemDirective: '' },
    session: {
      id: 's1',
      title: '测试存档',
      characterId: 'c1',
      personaId: 'p1',
      messages: [],
      updatedAt: 0,
    },
    previousSummary: null,
    messages: [
      { id: 'm1', role: 'user', content: '我们出发了。', createdAt: 0 },
      { id: 'm2', role: 'assistant', content: '星港的灯一盏盏亮起。', createdAt: 1 },
    ] as never,
    requester: requester as never,
  });

  assert.equal(call, 2, '被截断后应该重试一次');
  assert.ok(budgets[1] > budgets[0], '重试必须扩容 max_tokens');
  assert.ok(systems[1].includes('被模型长度上限截断'), '重试要附带压短要求');
  assert.equal(result.truncated, false);
  assert.equal((result.content.match(/【[^】]+】/g) ?? []).length, 5);
});

test('summarizeSession: reports truncated when the retry is still cut off', async () => {
  const requester = async (params: { onFinishReason?: (reason: string) => void }) => {
    params.onFinishReason?.('length');
    return `${FULL_SUMMARY.split('【世界变化】')[0]}【世界变化】\n北境`;
  };

  const result = await summarizeSession({
    apiConfig: { baseUrl: 'http://127.0.0.1:1234/v1', apiKey: '', model: 'test', temperature: 0.3, maxTokens: 512, contextWindow: 8192, systemDirective: '' },
    session: { id: 's1', title: '测试存档', characterId: 'c1', personaId: 'p1', messages: [], updatedAt: 0 },
    previousSummary: null,
    messages: [{ id: 'm1', role: 'user', content: '我们出发了。', createdAt: 0 }] as never,
    requester: requester as never,
  });

  assert.equal(result.truncated, true);
  assert.equal(result.content.includes('北境'), false, '残缺末段不应写进长期记忆');
  assert.ok(result.content.includes('【未解决悬念】'));
});
