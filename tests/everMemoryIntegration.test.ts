import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ApiConfig,
  ChatMessage,
  Character,
  SessionFact,
  SessionSummary,
  UserPersona,
} from '../src/types/index.ts';
import { resolveMemoryTrack, resolveSummaryThreshold } from '../src/hooks/useAutoSummary.ts';
import { diagnoseContextCost } from '../src/utils/contextDiagnostics.ts';
import { buildEverMemorySection } from '../src/utils/memory/memoryPrompt.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';

const makeApiConfig = (over: Partial<ApiConfig> = {}): ApiConfig => ({
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  temperature: 0.7,
  maxTokens: 1000,
  contextWindow: 20,
  systemDirective: '',
  ...over,
});

const character: Character = {
  id: 'c1',
  name: '林晚',
  avatar: '🌟',
  tagline: '港口酒馆的老板',
  personality: '沉稳、护短',
  scenario: '酒馆吧台前',
  speakingStyle: '慢条斯理',
  firstMessage: '欢迎光临，{{user}}。',
  exampleDialogue: '',
  createdAt: 1,
};

const persona: UserPersona = { id: 'p1', name: '旅人', avatar: '🧑', description: '路过此地的旅人' };

const makeHistory = (n: number, body = '钟声在港口回荡。'): ChatMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `第 ${i + 1} 条消息：${body}`,
    createdAt: i + 1,
  }));

const makeSummary = (patch: Partial<SessionSummary>): SessionSummary => ({
  id: 'ep-1',
  sessionId: 's1',
  fromIndex: 1,
  toIndex: 10,
  messageCount: 10,
  content: '第一幕：雨夜里的酒馆来了一位自称船员的客人。',
  createdAt: 1000,
  source: 'auto',
  shareable: true,
  kind: 'episode',
  ...patch,
});

const makeFact = (patch: Partial<SessionFact>): SessionFact => ({
  id: 'f1',
  kind: 'item',
  subject: '灰鲸号',
  aliases: ['搁浅的船'],
  statement: '那艘搁浅在雾湾的旧货船。',
  status: 'active',
  firstMsgIndex: 2,
  lastMsgIndex: 16,
  origin: 'guard',
  updatedAt: 1000,
  ...patch,
});

test('P5 双轨：默认双关零开销，显式开启各自生效，完整引擎优先且受 demoMode 抑制', () => {
  // 默认（两个开关都没开）：一条轨道都不跑
  assert.equal(resolveMemoryTrack(makeApiConfig(), false), 'off');
  // 轨道 1：显式 autoSummary=true 且有可用模型/密钥
  assert.equal(resolveMemoryTrack(makeApiConfig({ autoSummary: true }), false), 'engine');
  assert.equal(
    resolveMemoryTrack(makeApiConfig({ autoSummary: true, model: '', apiKey: '' }), false),
    'off',
    '开了自动总结但无可用模型/密钥时不得发起引擎'
  );
  // 轨道 2：只开 autoFactGuard，零费事实兜底
  assert.equal(resolveMemoryTrack(makeApiConfig({ autoFactGuard: true }), false), 'guard');
  // 两个都开：完整引擎优先，不重复跑兜底
  assert.equal(
    resolveMemoryTrack(makeApiConfig({ autoSummary: true, autoFactGuard: true }), false),
    'engine'
  );
  // demoMode / 关闭 autoSummary 一律不得偷偷跑引擎
  assert.equal(resolveMemoryTrack(makeApiConfig({ autoSummary: true }), true), 'off');
  assert.equal(resolveMemoryTrack(makeApiConfig({ autoFactGuard: true }), true), 'off');
  assert.equal(
    resolveMemoryTrack(makeApiConfig({ autoSummary: false, autoFactGuard: true }), false),
    'guard'
  );
});

test('P5 阈值：默认 16 且严格早于滑窗滚出，消灭记忆真空带', () => {
  assert.equal(resolveSummaryThreshold(makeApiConfig()), 16, '缺省不再等 30 条才封存');
  for (const win of [16, 20, 24, 32, 48, 64]) {
    const threshold = resolveSummaryThreshold(makeApiConfig({ contextWindow: win }));
    assert.ok(threshold < win, `窗口 ${win}：阈值 ${threshold} 必须早于滑窗滚出`);
    assert.ok(threshold <= Math.max(8, win - 4), `窗口 ${win}：阈值应 ≤ 窗口 - 4`);
  }
  // 小滑窗跟着收紧，绝不出现「已经滚出窗口却还没封存」的真空带
  assert.equal(resolveSummaryThreshold(makeApiConfig({ contextWindow: 12 })), 8);
  // 用户显式配置的更小阈值优先
  assert.equal(resolveSummaryThreshold(makeApiConfig({ autoSummaryMessages: 10, contextWindow: 20 })), 10);
  // 大窗口下显式调大也尊重用户配置
  assert.equal(resolveSummaryThreshold(makeApiConfig({ autoSummaryMessages: 40, contextWindow: 60 })), 40);
});

test('P5 promptBuilder：memoryStats 原样透传，永恒记忆段落正常进 sections.memory', () => {
  const summaries = [
    makeSummary({ id: 'ep-1', toIndex: 10, content: '第一幕：初到酒馆。' }),
    makeSummary({ id: 'ep-2', toIndex: 20, content: '第二幕：灰鲸号的线索出现在酒馆。' }),
  ];
  const facts = [makeFact({})];
  const ever = buildEverMemorySection({
    summaries,
    sessionId: 's1',
    facts,
    recentMessages: [{ content: '还记得那艘灰鲸号吗？' }],
    targetCharacterId: 'c1',
  });
  assert.ok(ever.text.includes('【近期幕志】'));
  assert.ok(ever.text.includes('【常驻事实索引】'));
  assert.equal(ever.stats.injectedEpisodes, 2);
  assert.equal(ever.stats.activeFactCount, 1);

  const built = buildPromptMessages({
    character,
    persona,
    history: makeHistory(6),
    apiConfig: makeApiConfig(),
    localMemory: ever.text,
    memoryStats: ever.stats,
  });
  assert.deepEqual(built.breakdown.memoryStats, ever.stats, 'memoryStats 应原样出现在 breakdown');
  assert.equal(built.breakdown.memoryStats?.totalChars, ever.text.length);
  const joined = built.messages.map((m) => m.content).join('\n');
  assert.ok(joined.includes('【近期幕志】'), '幕志段应拼入提示词');
  assert.ok(joined.includes('灰鲸号'), '谜题锚点应随事实索引进入提示词');
});

test('P5 诊断：本地推理 + 高 token 时提示 8K prefill 卡死风险', () => {
  const heavyHistory = makeHistory(120, '雾从海面漫上来，酒馆里的灯火在玻璃上晃动，像许多年前那艘搁浅的船。'.repeat(4));
  const apiConfig = makeApiConfig({
    baseUrl: 'http://127.0.0.1:1234/v1',
    maxPromptChars: 200_000,
    systemDirective: '本剧场注重长篇连续叙事与细节一致性。'.repeat(160),
  });
  const preview = buildPromptMessages({ character, persona, history: heavyHistory, apiConfig });
  assert.ok(preview.breakdown.total.tokens > 6500, `构造的上下文应超过 6500 token，实际 ${preview.breakdown.total.tokens}`);

  const diags = diagnoseContextCost({ preview, apiConfig, totalMessages: heavyHistory.length });
  const warn = diags.find((d) => d.id === 'local-prefill-8k');
  assert.ok(warn, '本地模型高 token 应触发 prefill 卡死诊断');
  assert.equal(warn.severity, 'warn');
  assert.ok(warn.detail.includes('prefill 卡死'));
  assert.ok(warn.detail.includes('12K+'));

  // 云端地址不触发该本地诊断
  const cloudConfig = { ...apiConfig, baseUrl: 'https://api.openai.com/v1' };
  const cloudDiags = diagnoseContextCost({ preview, apiConfig: cloudConfig, totalMessages: heavyHistory.length });
  assert.ok(!cloudDiags.some((d) => d.id === 'local-prefill-8k'));

  // 本地但 token 很低也不触发
  const lightPreview = buildPromptMessages({ character, persona, history: makeHistory(4), apiConfig });
  const lightDiags = diagnoseContextCost({ preview: lightPreview, apiConfig, totalMessages: 4 });
  assert.ok(lightPreview.breakdown.total.tokens <= 6500);
  assert.ok(!lightDiags.some((d) => d.id === 'local-prefill-8k'));
});
