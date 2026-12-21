import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ApiConfig,
  Character,
  ChatMessage,
  UserPersona,
  WorldLedger,
} from '../src/types/index.ts';
import type { SessionFact, SessionSummary } from '../src/types/index.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { scanDialogueEntities } from '../src/utils/memory/entityScanner.ts';
import {
  factToWorldbookEntry,
  MAX_SESSION_FACTS,
  mergeSessionFacts,
  normalizeSessionFact,
  normalizeSessionFacts,
  resolveFactsBySubjects,
  sliceFactsForBranch,
} from '../src/utils/memory/factStore.ts';
import { absorbDuplicateSummary } from '../src/utils/sessionMemory.ts';

// ── entityScanner ────────────────────────────────────────────────────────────

const scannedHistory: ChatMessage[] = [
  { id: 'm1', role: 'assistant', content: '「青雀」铜牌挂在腰间。', timestamp: 1 },
  {
    id: 'm2',
    role: 'user',
    content: '「灰鲸号」搁浅在浅滩上，船身的货舱门虚掩着。',
    timestamp: 2,
    visibleToCharacterIds: ['char-mo'],
  },
  { id: 'm3', role: 'assistant', content: '「铁锚客栈」的柴房约在子时三刻，别迟到。', timestamp: 3 },
  { id: 'm4', role: 'user', content: '什么嘛，我们不知道「霜盐」放在哪。', timestamp: 4 },
];

test('entityScanner: 精准提取专名、kind 与辅助别名', () => {
  const hits = scanDialogueEntities(scannedHistory, 0);
  assert.deepEqual(
    hits.map((h) => h.subject),
    ['青雀', '灰鲸号', '铁锚客栈', '霜盐']
  );
  assert.equal(hits[0].kind, 'item');
  assert.deepEqual(hits[0].aliases, ['铜牌']);
  assert.equal(hits[1].kind, 'entity', '「号」应判为势力 / 组织类');
  assert.deepEqual(hits[1].aliases, ['搁浅', '货舱']);
  assert.equal(hits[2].kind, 'place');
  assert.deepEqual(hits[2].aliases, ['柴房', '子时三刻']);
  assert.equal(hits[3].kind, 'item');
  assert.ok(hits.every((h) => h.excerpt.includes(h.subject)));
  assert.ok(hits.every((h) => h.excerpt.length <= 90));
});

test('entityScanner: 停用词不当专名，且继承战争迷雾可见性', () => {
  const noisy: ChatMessage[] = [
    {
      id: 'n1',
      role: 'user',
      content: '「我们」「什么」「不知道」「记得」「好的」「没事」都不是名字。',
      timestamp: 1,
    },
    { id: 'n2', role: 'assistant', content: '「青雀」还在。', timestamp: 2, visibleToCharacterIds: ['a'] },
  ];
  const hits = scanDialogueEntities(noisy, 0);
  assert.deepEqual(hits.map((h) => h.subject), ['青雀']);
  assert.deepEqual(hits[0].visibleToCharacterIds, ['a']);

  // startIndex 之前的消息不扫；existingSubjects 直接跳过
  assert.equal(scanDialogueEntities(noisy, 1).length, 1);
  assert.equal(scanDialogueEntities(noisy, 0, new Set(['青雀'])).length, 0);
});

// ── factStore：清洗 / 合并 / 分支 / 晋升 ─────────────────────────────────────

function makeFact(patch: Partial<SessionFact>): SessionFact {
  return {
    id: 'fact-1',
    kind: 'item',
    subject: '青雀',
    aliases: ['铜牌'],
    statement: '刻有青雀纹的铜牌。',
    status: 'active',
    firstMsgIndex: 3,
    lastMsgIndex: 5,
    origin: 'guard',
    updatedAt: 10,
    ...patch,
  };
}

test('normalizeSessionFact: 脏数据收敛到合法默认值', () => {
  const fact = normalizeSessionFact({
    subject: '  灰鲸号  ',
    kind: 'bogus',
    status: 'bogus',
    origin: 'bogus',
    aliases: ['货舱', '货舱', '', '搁浅'],
    statement: 'x'.repeat(200),
    firstMsgIndex: 'bad',
    lastMsgIndex: Number.NaN,
  });
  assert.ok(fact);
  assert.equal(fact!.subject, '灰鲸号');
  assert.equal(fact!.kind, 'clue');
  assert.equal(fact!.status, 'active');
  assert.equal(fact!.origin, 'llm');
  assert.deepEqual(fact!.aliases, ['货舱', '搁浅']);
  assert.equal([...fact!.statement!].length, 120);
  assert.equal(fact!.firstMsgIndex, 0);
  assert.equal(fact!.lastMsgIndex, 0);
  assert.equal(normalizeSessionFact({ subject: 'x' }), null, '主锚点不足 2 字丢弃');
});

test('mergeSessionFacts: 幂等合并，guard 不得覆盖 manual/llm 陈述', () => {
  const manual = makeFact({ origin: 'manual', statement: '手动确认的事实。' });
  const mergedOnce = mergeSessionFacts(
    [manual],
    [
      {
        kind: 'item',
        subject: '青雀',
        aliases: ['黑市'],
        statement: '守卫的新说法。',
        status: 'resolved',
        firstMsgIndex: 1,
        lastMsgIndex: 9,
        origin: 'guard',
      },
    ],
    100
  )[0];
  assert.equal(mergedOnce.statement, '手动确认的事实。', 'guard 不能改 manual 的陈述');
  assert.deepEqual(mergedOnce.aliases, ['铜牌', '黑市']);
  assert.equal(mergedOnce.firstMsgIndex, 1);
  assert.equal(mergedOnce.lastMsgIndex, 9);
  assert.equal(mergedOnce.status, 'resolved');

  // llm 可以覆盖 guard
  const llmMerged = mergeSessionFacts(
    [makeFact({ statement: '守卫的旧陈述。' })],
    [
      {
        kind: 'item',
        subject: '青雀',
        aliases: [],
        statement: '模型复核后的新陈述。',
        status: 'active',
        firstMsgIndex: 1,
        lastMsgIndex: 9,
        origin: 'llm',
      },
    ],
    110
  )[0];
  assert.equal(llmMerged.statement, '模型复核后的新陈述。');

  // 再来一次同样的 guard 合并不会重复堆别名（幂等）
  const again = mergeSessionFacts([manual], [
    {
      kind: 'item',
      subject: '青雀',
      aliases: ['黑市', '铜牌'],
      statement: '守卫的补充。',
      status: 'active',
      firstMsgIndex: 1,
      lastMsgIndex: 9,
      origin: 'guard',
    },
  ], 120);
  assert.equal(again.length, 1);
  assert.deepEqual(again[0].aliases, ['铜牌', '黑市']);

  // 新 subject 生成稳定且不冲突的 id
  const grown = mergeSessionFacts([], [
    {
      kind: 'place',
      subject: '铁锚客栈',
      aliases: ['柴房'],
      statement: '镇尾的客栈。',
      status: 'active',
      firstMsgIndex: 0,
      lastMsgIndex: 2,
      origin: 'guard',
    },
  ], 130);
  assert.match(grown[0].id, /^fact-/);
});

test('normalizeSessionFacts: 超上限时优先淘汰非置顶项，同级保留最早并先淘汰最新，绝不淘汰 pinned', () => {
  const raw = Array.from({ length: MAX_SESSION_FACTS + 40 }, (_, i) => ({
    id: `f${i}`,
    kind: 'clue',
    subject: `线索${i}`,
    aliases: [],
    statement: '',
    status: i === 0 ? 'superseded' : 'resolved',
    firstMsgIndex: 0,
    lastMsgIndex: 1,
    origin: 'llm',
    updatedAt: i,
    pinned: i === 0,
  }));
  const kept = normalizeSessionFacts(raw);
  assert.equal(kept.length, MAX_SESSION_FACTS);
  assert.ok(kept.some((f) => f.subject === '线索0'), 'pinned 必须保住');
  assert.ok(!kept.some((f) => f.subject === `线索${MAX_SESSION_FACTS + 39}`), '最新一条最先被淘汰');
});

test('resolveFactsBySubjects / sliceFactsForBranch: 状态迁移与分支切割', () => {
  const facts = [
    makeFact({ id: 'a', subject: '青雀', firstMsgIndex: 2, lastMsgIndex: 8 }),
    makeFact({ id: 'b', subject: '灰鲸号', firstMsgIndex: 6, lastMsgIndex: 9 }),
  ];
  const resolved = resolveFactsBySubjects(facts, [' 青雀 '], 'resolved', 500);
  assert.equal(resolved.find((f) => f.subject === '青雀')!.status, 'resolved');
  assert.equal(resolved.find((f) => f.subject === '灰鲸号')!.status, 'active');
  assert.equal(resolved.find((f) => f.subject === '青雀')!.updatedAt, 500);
  assert.equal(facts[0].status, 'active', '不改入参');

  const sliced = sliceFactsForBranch(facts, 5);
  assert.deepEqual(sliced.map((f) => f.subject), ['青雀']);
  assert.equal(sliced[0].lastMsgIndex, 5, '末下标夹到分支点');
});

test('factToWorldbookEntry: 转换为关键词型世界书条目', () => {
  const entry = factToWorldbookEntry(makeFact({ kind: 'promise' }));
  assert.equal(entry.title, '青雀');
  assert.deepEqual(entry.keywords, ['青雀', '铜牌']);
  assert.equal(entry.alwaysActive, false);
  assert.equal(entry.enabled, true);
  assert.ok(entry.content.startsWith('【约定承诺】'));
  assert.ok(entry.content.includes('刻有青雀纹的铜牌。'));
  assert.ok(!('id' in entry));
});

// ── Bug #1：inventory 注入世界状态 ───────────────────────────────────────────

const character: Character = {
  id: 'char-main',
  name: '林晚',
  avatar: '🌟',
  tagline: '港口酒馆的老板',
  personality: '沉稳、护短',
  scenario: '酒馆吧台前',
  speakingStyle: '慢条斯理',
  firstMessage: '欢迎光临。',
  exampleDialogue: '',
  createdAt: 1,
};

const cast: Character[] = [
  {
    id: 'char-mo',
    name: '沈默',
    avatar: '🗡️',
    tagline: '沉默的镖客',
    personality: '寡言',
    scenario: '',
    speakingStyle: '简短',
    firstMessage: '嗯。',
    exampleDialogue: '',
    createdAt: 2,
  },
];

const persona: UserPersona = { id: 'p1', name: '旅人', avatar: '🧑', description: '路过此地' };

const apiConfig: ApiConfig = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  temperature: 0.7,
  maxTokens: 1000,
  contextWindow: 20,
  systemDirective: '',
};

test('buildPromptMessages: 持有物品按「玩家 / 角色名」紧凑注入世界状态', () => {
  const ledger: WorldLedger = {
    location: '酒馆',
    inventory: { player: ['青雀铜牌'], 'char-mo': ['钥匙链'] },
  };
  const built = buildPromptMessages({
    character,
    persona,
    cast,
    history: [{ id: 'h1', role: 'user', content: '继续。', timestamp: 1 }],
    apiConfig,
    worldState: ledger,
  });
  const systemText = built.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');
  assert.ok(systemText.includes('持有物品：玩家(青雀铜牌)、沈默(钥匙链)'));
});

// ── Bug #2：摘要吸收的两处止血 ────────────────────────────────────────────────

const PREV = `【角色与人设锚点】
林雾冷静克制。
【关系现状】
与沈墨互相试探。
【关键事件】
修者探青石得木匣。
【未解决悬念】
第三枚钥匙下落不明。
【世界变化】
北境航道解冻。`;

function makeSummary(patch: Partial<SessionSummary>): SessionSummary {
  return {
    id: 'sum-1',
    sessionId: 's1',
    fromIndex: 0,
    toIndex: 10,
    messageCount: 10,
    content: PREV,
    createdAt: 1,
    source: 'auto',
    shareable: true,
    ...patch,
  };
}

test('absorbDuplicateSummary: 拒绝吸收不可变幕志', () => {
  const prev = makeSummary({ id: 'ep-old', kind: 'episode', toIndex: 10 });
  const next = makeSummary({ id: 'sum-new', toIndex: 20 });
  assert.equal(absorbDuplicateSummary(prev, next), null);

  const nextEpisode = makeSummary({ id: 'ep-new', kind: 'episode', toIndex: 20 });
  assert.equal(absorbDuplicateSummary(makeSummary({ id: 'sum-old', toIndex: 10 }), nextEpisode), null);
});

test('absorbDuplicateSummary: 区间变大但正文零增量复读时不吞并', () => {
  const prev = makeSummary({ id: 'sum-old', fromIndex: 0, toIndex: 10 });
  // 同样的正文，只是区间推进——吞掉会永久掩埋这 10 条漏总结的新消息
  const copy = makeSummary({ id: 'sum-copy', fromIndex: 10, toIndex: 20, content: PREV });
  assert.equal(absorbDuplicateSummary(prev, copy), null);

  // 换词复读且覆盖率极高但没有任何新句子时同样不吞
  const reworded = makeSummary({
    id: 'sum-reworded',
    fromIndex: 10,
    toIndex: 20,
    content: PREV.replace(/。/g, '！'),
  });
  assert.equal(absorbDuplicateSummary(prev, reworded), null);

  // 合法增量：正文明显变长仍照常吸收
  const grew = makeSummary({
    id: 'sum-grew',
    fromIndex: 10,
    toIndex: 20,
    content: `${PREV}\n【关键事件】\n罗嫂报货箱自行往北让。`,
  });
  const merged = absorbDuplicateSummary(prev, grew);
  assert.ok(merged, '有真实新信息的快照应正常吸收');
  assert.equal(merged!.fromIndex, 0);
  assert.equal(merged!.toIndex, 20);
});
