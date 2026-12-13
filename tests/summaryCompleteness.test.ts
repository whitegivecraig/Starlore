import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fitSummarySections,
  parseSessionSummary,
  summarizeSession,
} from '../src/utils/sessionMemory.ts';

const API_CONFIG = {
  baseUrl: 'http://127.0.0.1:1234/v1',
  apiKey: '',
  model: 'test',
  temperature: 0.3,
  maxTokens: 512,
  contextWindow: 8192,
  systemDirective: '',
};

const SESSION = {
  id: 's1',
  title: '测试存档',
  characterId: 'c1',
  personaId: 'p1',
  messages: [],
  updatedAt: 0,
};

const MESSAGES = [
  { id: 'm0', role: 'assistant', content: '星港的灯一盏盏亮起。', createdAt: 0 },
  { id: 'm1', role: 'user', content: '我们出发了。', createdAt: 1 },
] as never;

const section = (title: string, times: number) =>
  `【${title}】\n${'事件推进。'.repeat(times)}`;

const FIVE = [
  section('角色与人设锚点', 200),
  section('关系现状', 20),
  section('关键事件', 500),
  section('未解决悬念', 20),
  section('世界变化', 20),
];

const headersOf = (text: string) => (text.match(/【[^】]+】/g) ?? []).length;

test('fitSummarySections: never drops a section, no matter which one is long', () => {
  const longEvents = fitSummarySections(FIVE);
  const longWorld = fitSummarySections([
    section('角色与人设锚点', 20),
    section('关系现状', 20),
    section('关键事件', 20),
    section('未解决悬念', 20),
    section('世界变化', 800),
  ]);

  for (const out of [longEvents, longWorld]) {
    assert.equal(headersOf(out), 5, '五段必须齐全，不能整段丢掉【世界变化】');
    assert.ok(out.length <= 3000, `不能超出字数预算，实际 ${out.length}`);
    // 长度稳定在预算附近：这正是「有时候截很多有时候截一点」要解决的问题
    assert.ok(out.length > 2400, `长度应贴近预算而不是被随机砍短，实际 ${out.length}`);
  }

  // 每段都要切在句号或省略号上，不能出现半句话
  for (const line of longEvents.split('\n')) {
    if (!line.trim() || line.startsWith('【')) continue;
    assert.ok(/[。…]$/.test(line), `段落被劈开：${line.slice(-10)}`);
  }
});

test('fitSummarySections: under-limit content is returned untouched', () => {
  // 输入是标准的「一段一部件」，未超预算时逐字节直传，不做任何裁剪
  const parts = ['【角色与人设锚点】\n林雾冷静克制。', '【关键事件】\n星港交换了钥匙。'];
  assert.equal(fitSummarySections(parts, 3000), parts.join('\n\n'));
});

test('fitSummarySections: honors a custom char limit set by the user', () => {
  const out = fitSummarySections(FIVE, 1500);
  assert.equal(headersOf(out), 5, '收紧上限也不能丢段');
  assert.ok(out.length <= 1500, `应贴合用户设置的上限，实际 ${out.length}`);
  assert.ok(out.length > 1100, `不能因为裁剪过狠浪费上限，实际 ${out.length}`);
});

test('summarizeSession: applies apiConfig.summaryCharLimit end to end', async () => {
  const long = FIVE.join('\n\n');
  const requester = async (params: { onFinishReason?: (reason: string) => void }) => {
    params.onFinishReason?.('stop');
    return long;
  };

  const draft = await summarizeSession({
    apiConfig: { ...API_CONFIG, summaryCharLimit: 1500 },
    session: SESSION,
    previousSummary: null,
    messages: MESSAGES,
    requester: requester as never,
  });

  assert.equal(headersOf(draft.content), 5);
  assert.ok(draft.content.length <= 1500, `实际 ${draft.content.length}`);
});

test('parseSessionSummary: over-long output keeps all five sections after fitting', () => {
  const raw = FIVE.join('\n\n');
  const parsed = parseSessionSummary(raw);
  assert.equal(headersOf(parsed), 5);
  assert.ok(parsed.length <= 3000);
  assert.ok(parsed.includes('【世界变化】'), '最后一段不能被裁掉');
});

test('summarizeSession: completes the missing sections instead of dropping them', async () => {
  const partial = [section('角色与人设锚点', 2), section('关系现状', 1), section('关键事件', 2), '【未解决悬念】\n第三枚钥匙'].join('\n');
  const completion = `【未解决悬念】\n第三枚钥匙下落不明。\n【世界变化】\n北境冰原的航道解冻。`;
  const seen: string[] = [];

  const requester = async (params: {
    messages: Array<{ role: string; content: string }>;
    onFinishReason?: (reason: string) => void;
  }) => {
    const user = params.messages[1]?.content ?? '';
    seen.push(user);
    if (user.includes('只补写这些缺失的段')) {
      params.onFinishReason?.('stop');
      return completion;
    }
    params.onFinishReason?.('length');
    return partial;
  };

  const draft = await summarizeSession({
    apiConfig: API_CONFIG,
    session: SESSION,
    previousSummary: null,
    messages: MESSAGES,
    requester: requester as never,
  });

  assert.equal(seen.length, 3, '两次主请求（含扩容重试）+ 一次补写');
  assert.ok(seen[2].includes('【未解决悬念】'), '补写请求要说明缺哪几段');
  assert.ok(seen[2].includes('不要重复这些段'));
  assert.equal(draft.truncated, false, '缺段补齐后对调用方就是完整摘要');
  assert.equal(headersOf(draft.content), 5);
  assert.ok(draft.content.includes('北境冰原的航道解冻'));
  assert.ok(draft.content.includes('第三枚钥匙下落不明'));
});

test('summarizeSession: gives up cleanly when completion cannot fill the gap', async () => {
  const partial = [section('角色与人设锚点', 2), section('关系现状', 1), section('关键事件', 2), '【未解决悬念】\n第三枚钥匙'].join('\n');
  let calls = 0;

  const requester = async (params: { onFinishReason?: (reason: string) => void }) => {
    calls += 1;
    params.onFinishReason?.('length');
    return partial;
  };

  const draft = await summarizeSession({
    apiConfig: API_CONFIG,
    session: SESSION,
    previousSummary: null,
    messages: MESSAGES,
    requester: requester as never,
  });

  assert.ok(calls <= 4, '补写没有进展时不能无限重试');
  assert.equal(draft.truncated, true);
  assert.equal(headersOf(draft.content), 3);
  assert.equal(draft.content.includes('第三枚钥匙'), false, '半句话不能进长期记忆');
});
