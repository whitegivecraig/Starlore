import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiConfig, Character, ChatMessage, UserPersona, Worldbook } from '../src/types/index.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { diagnoseContextCost } from '../src/utils/contextDiagnostics.ts';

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

const makeHistory = (n: number): ChatMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `第 ${i + 1} 条消息：钟声在港口回荡。`,
    createdAt: i + 1,
  }));

const worldbook: Worldbook = {
  id: 'wb1',
  name: '星尘港设定',
  description: '',
  globalLore: '星尘港终年笼罩在海雾里。',
  entries: [
    {
      id: 'e1',
      title: '港口钟声',
      keywords: ['钟声'],
      content: '每逢午夜敲响三次。'.repeat(4),
      enabled: true,
      order: 10,
      alwaysActive: true,
    },
    {
      id: 'e2',
      title: '海雾码头',
      keywords: ['港口'],
      content: '码头在雾中若隐若现。'.repeat(4),
      enabled: true,
      order: 20,
      alwaysActive: true,
    },
    {
      id: 'e3',
      title: '被裁掉的条目',
      keywords: ['钟声'],
      content: '这一条很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长。'.repeat(40),
      enabled: true,
      order: 30,
      alwaysActive: true,
    },
  ],
};

test('inspector: breakdown 列出各段体量且与总数同量级', () => {
  const built = buildPromptMessages({
    character,
    persona,
    worldbook,
    history: makeHistory(4),
    apiConfig: makeApiConfig(),
  });

  const { breakdown } = built;
  assert.ok(breakdown.sections.length > 0, '应有分段统计');
  // 关键段必须出现
  const keys = breakdown.sections.map((s) => s.key);
  assert.ok(keys.includes('char_profile'), '缺少角色档案段');
  assert.ok(keys.includes('persona'), '缺少面具段');

  for (const s of breakdown.sections) {
    assert.ok(s.label.length > 0, '分段要有中文标签');
    assert.ok(s.chars > 0 && s.tokens > 0, `${s.key} 体量不应为 0`);
  }

  // 分段 + 历史的字符数不应超过总字符数太多（历史里还插了 @D 块，允许少量出入）
  const sumChars =
    breakdown.sections.reduce((n, s) => n + s.chars, 0) + breakdown.history.chars;
  assert.ok(
    sumChars <= breakdown.total.chars * 1.2,
    `分段之和 ${sumChars} 远超总数 ${breakdown.total.chars}`
  );
  assert.equal(breakdown.total.chars, built.estimatedChars);
  assert.equal(breakdown.total.tokens, built.estimatedTokens);
});

test('inspector: 预算不足时被裁条目如实列出', () => {
  const built = buildPromptMessages({
    character,
    persona,
    worldbook,
    history: makeHistory(2),
    // 预算压到很小，触发裁剪
    apiConfig: makeApiConfig({ worldbookBudget: 600 }),
  });

  assert.ok(built.breakdown.worldbook.droppedTitles.length > 0, '应当有被裁掉的条目');
  assert.ok(
    built.breakdown.worldbook.droppedTitles.includes('被裁掉的条目'),
    `实际被裁：${built.breakdown.worldbook.droppedTitles.join('、')}`
  );
  // 命中的条目里不该再有被裁的那条
  assert.ok(!built.matchedEntries.includes('被裁掉的条目'));
  assert.equal(
    built.breakdown.worldbook.matched,
    built.matchedEntries.length + built.breakdown.worldbook.droppedTitles.length
  );
});

test('inspector: 预算充足时没有条目被裁', () => {
  const built = buildPromptMessages({
    character,
    persona,
    worldbook,
    history: makeHistory(2),
    apiConfig: makeApiConfig({ worldbookBudget: 0 }),
  });
  assert.equal(built.breakdown.worldbook.droppedTitles.length, 0);
  assert.equal(built.breakdown.worldbook.budget, Number.POSITIVE_INFINITY);
});

test('inspector: 历史裁剪条数与 RAG 命中数可见', () => {
  const built = buildPromptMessages({
    character,
    persona,
    history: makeHistory(30),
    apiConfig: makeApiConfig({ contextWindow: 4, enableRag: true }),
  });

  assert.ok(built.breakdown.history.omitted > 0, '窗口很小时应有被裁历史');
  assert.equal(built.breakdown.history.omitted, built.omittedCount);
  assert.equal(built.breakdown.rag.enabled, true);
  assert.ok(built.breakdown.rag.hits >= 0);
});

test('inspector: 关闭 RAG 后不再检索', () => {
  const built = buildPromptMessages({
    character,
    persona,
    history: makeHistory(30),
    apiConfig: makeApiConfig({ contextWindow: 4, enableRag: false }),
  });
  assert.equal(built.breakdown.rag.enabled, false);
  assert.equal(built.breakdown.rag.hits, 0);
});

test('inspector: Token 预算模式下 worldbook 占用按 token 计', () => {
  const built = buildPromptMessages({
    character,
    persona,
    worldbook,
    history: makeHistory(2),
    apiConfig: makeApiConfig({
      experimentalTokenBudget: true,
      worldbookTokenBudget: 300,
    }),
  });
  assert.equal(built.budgetMode, 'tokens');
  assert.equal(built.breakdown.worldbook.budget, 300);
  assert.ok(built.breakdown.worldbook.used > 0);
});

test('inspector: 本地推理 + 大提示词给出一键收紧窗口载荷', () => {
  const localConfig = makeApiConfig({
    baseUrl: 'http://127.0.0.1:1234/v1',
    contextWindow: 1000,
    worldbookBudget: 0,
  });
  const built = buildPromptMessages({
    character,
    persona,
    worldbook,
    history: makeHistory(400),
    apiConfig: localConfig,
  });
  assert.ok(built.breakdown.total.tokens > 6500, `应超过预警阈值，实际 ${built.breakdown.total.tokens}`);

  const diagnostics = diagnoseContextCost({
    preview: built,
    apiConfig: localConfig,
    totalMessages: 400,
  });
  const hit = diagnostics.find((d) => d.id === 'local-prefill-8k');
  assert.ok(hit, '应有本地 8K 预警');
  assert.deepEqual(hit.applyContextWindow, { contextWindow: 14, maxTokens: 320 });
});

test('inspector: 云端接口同样大提示词不出现本地收紧卡片', () => {
  const cloudConfig = makeApiConfig({ contextWindow: 1000, worldbookBudget: 0 });
  const built = buildPromptMessages({
    character,
    persona,
    worldbook,
    history: makeHistory(400),
    apiConfig: cloudConfig,
  });
  const diagnostics = diagnoseContextCost({
    preview: built,
    apiConfig: cloudConfig,
    totalMessages: 400,
  });
  assert.equal(diagnostics.some((d) => d.id === 'local-prefill-8k'), false);
});
