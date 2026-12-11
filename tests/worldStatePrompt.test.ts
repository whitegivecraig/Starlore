import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ApiConfig,
  Character,
  ChatMessage,
  UserPersona,
  Worldbook,
  WorldLedger,
} from '../src/types/index.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { matchWorldbook } from '../src/utils/worldbookMatch.ts';

const character: Character = {
  id: 'char-a',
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

const apiConfig: ApiConfig = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  temperature: 0.7,
  maxTokens: 1000,
  contextWindow: 20,
  systemDirective: '',
};

const worldbook: Worldbook = {
  id: 'wb-fog',
  name: '雾港设定',
  description: '',
  globalLore: '',
  entries: [
    {
      id: 'e-public',
      title: '公开设定',
      keywords: [],
      alwaysActive: true,
      enabled: true,
      content: '这是任何人都知道的公开设定。',
    },
    {
      id: 'e-tavern',
      title: '酒馆传闻',
      keywords: [],
      alwaysActive: true,
      enabled: true,
      content: '只有身处酒馆才会听到的传闻。',
      worldConditions: [{ key: 'location', op: 'eq', value: '酒馆' }],
    },
    {
      id: 'e-boss',
      title: '首领已现身',
      keywords: [],
      alwaysActive: true,
      enabled: true,
      content: '首领已经露面的情报。',
      worldConditions: [{ key: 'flag.metBoss', op: 'eq', value: 'true' }],
    },
    {
      id: 'e-present',
      title: '同行者',
      keywords: [],
      alwaysActive: true,
      enabled: true,
      content: '同行者在场时的补充设定。',
      worldConditions: [{ key: 'present', op: 'includes', value: 'char-b' }],
    },
    {
      id: 'e-keyword',
      title: '钟声异动',
      keywords: ['钟声'],
      alwaysActive: false,
      enabled: true,
      content: '钟声响起时的额外情报。',
      worldConditions: [{ key: 'location', op: 'eq', value: '酒馆' }],
    },
  ],
};

const matchIds = (ws?: WorldLedger, fullText = '', recent: string[] = []): string[] =>
  matchWorldbook(worldbook, { fullText, recent, seed: 'seed-1', worldState: ws }).entries.map(
    (e) => e.id
  );

// ── worldConditions：地点 / 标记 / 在场角色 ──────────────────────────────────

test('世界书条件: 未传 worldState 时条件不满足，未配置条件的条目不受影响', () => {
  const ids = matchIds();
  assert.deepEqual(ids, ['e-public']);
});

test('世界书条件: 地点 / 标记 / 在场角色分别生效', () => {
  assert.deepEqual(matchIds({ location: '酒馆' }), ['e-public', 'e-tavern']);
  assert.deepEqual(matchIds({ location: '沙滩' }), ['e-public']);
  assert.deepEqual(matchIds({ flags: { metBoss: true } }), ['e-public', 'e-boss']);
  assert.deepEqual(matchIds({ flags: { metBoss: false } }), ['e-public']);
  assert.deepEqual(matchIds({ presentCharacterIds: ['char-b'] }), ['e-public', 'e-present']);
  assert.deepEqual(matchIds({ presentCharacterIds: ['char-a'] }), ['e-public']);
});

test('世界书条件: 关键词命中也必须先满足世界状态条件', () => {
  // 没有 worldState：关键词命中同样被条件拦住
  assert.deepEqual(matchIds(undefined, '钟声响起', ['钟声响起']), ['e-public']);
  // 地点满足后才允许关键词触发
  assert.deepEqual(matchIds({ location: '酒馆' }, '钟声响起', ['钟声响起']), [
    'e-public',
    'e-tavern',
    'e-keyword',
  ]);
});

test('世界书条件: 未配置 worldConditions 的旧条目完全走原逻辑', () => {
  const legacy: Worldbook = {
    id: 'wb-legacy',
    name: '旧世界书',
    description: '',
    globalLore: '',
    entries: [
      {
        id: 'l-always',
        title: '常驻',
        keywords: [],
        alwaysActive: true,
        enabled: true,
        content: '常驻内容',
      },
      {
        id: 'l-keyword',
        title: '关键词',
        keywords: ['灯塔'],
        alwaysActive: false,
        enabled: true,
        content: '灯塔内容',
      },
    ],
  };
  const input = { fullText: '远处的灯塔亮了', recent: ['远处的灯塔亮了'], seed: 'legacy' };
  const without = matchWorldbook(legacy, input).entries.map((e) => e.id);
  const withState = matchWorldbook(legacy, {
    ...input,
    worldState: { location: '礁石滩', flags: { storm: true } },
  }).entries.map((e) => e.id);
  assert.deepEqual(without, ['l-always', 'l-keyword']);
  assert.deepEqual(withState, without);
});

// ── promptBuilder：战争迷雾端到端 ──────────────────────────────────────────

const fogHistory: ChatMessage[] = [
  { id: 'm1', role: 'user', content: '大家都听得到的话', timestamp: 1 },
  {
    id: 'm2',
    role: 'assistant',
    content: '只有B知道的暗号',
    timestamp: 2,
    visibleToCharacterIds: ['char-b'],
  },
  {
    id: 'm3',
    role: 'assistant',
    content: '只有A知道的暗号',
    timestamp: 3,
    visibleToCharacterIds: ['char-a'],
  },
  {
    id: 'm4',
    role: 'user',
    content: 'AB都知道的事',
    timestamp: 4,
    visibleToCharacterIds: ['char-a', 'char-b'],
  },
];

const buildFogPrompt = (targetCharacterId?: string) =>
  buildPromptMessages({
    character,
    persona,
    history: fogHistory,
    apiConfig,
    targetCharacterId,
  });

test('promptBuilder: 指定发言角色后只带该角色知情的消息', () => {
  const builtA = buildFogPrompt('char-a');
  const textA = builtA.messages.map((m) => m.content).join('\n');
  assert.ok(textA.includes('大家都听得到的话'));
  assert.ok(textA.includes('只有A知道的暗号'));
  assert.ok(textA.includes('AB都知道的事'));
  assert.equal(textA.includes('只有B知道的暗号'), false);
  assert.equal(builtA.foggedCount, 1);
  assert.equal(builtA.breakdown.history.fogged, 1);

  const builtB = buildFogPrompt('char-b');
  const textB = builtB.messages.map((m) => m.content).join('\n');
  assert.ok(textB.includes('只有B知道的暗号'));
  assert.equal(textB.includes('只有A知道的暗号'), false);
  assert.equal(builtB.foggedCount, 1);
});

test('promptBuilder: 未指定发言角色时不做战争迷雾隔离', () => {
  const built = buildFogPrompt();
  const text = built.messages.map((m) => m.content).join('\n');
  assert.ok(text.includes('只有A知道的暗号'));
  assert.ok(text.includes('只有B知道的暗号'));
  assert.equal(built.foggedCount, 0);
  assert.equal(built.breakdown.history.fogged, 0);
});

// ── promptBuilder：世界状态注入与世界书条件透传 ────────────────────────────

test('promptBuilder: 世界状态透传给世界书触发', () => {
  const history: ChatMessage[] = [
    { id: 'k1', role: 'user', content: '钟声响起', timestamp: 1 },
  ];
  const without = buildPromptMessages({ character, persona, worldbook, history, apiConfig });
  assert.deepEqual(without.matchedEntries, ['公开设定']);

  const withState = buildPromptMessages({
    character,
    persona,
    worldbook,
    history,
    apiConfig,
    worldState: { location: '酒馆', flags: { metBoss: true }, presentCharacterIds: ['char-b'] },
  });
  assert.deepEqual(withState.matchedEntries, [
    '公开设定',
    '酒馆传闻',
    '首领已现身',
    '同行者',
    '钟声异动',
  ]);
});

test('promptBuilder: 世界状态作为精简系统块注入，且不占世界书预算', () => {
  const history: ChatMessage[] = [{ id: 'w1', role: 'user', content: '晚上了。', timestamp: 1 }];
  const ledger: WorldLedger = {
    timeLabel: '黄昏',
    weather: '小雨',
    location: '酒馆',
    presentCharacterIds: ['char-a', 'char-b'],
    flags: { metBoss: true, day: 2 },
  };
  const built = buildPromptMessages({
    character,
    persona,
    worldbook,
    history,
    apiConfig,
    worldState: ledger,
  });

  const systemText = built.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');
  assert.ok(systemText.includes('【当前世界状态'));
  for (const part of [
    '时间：黄昏',
    '天气：小雨',
    '地点：酒馆',
    '在场角色：char-a、char-b',
    '世界标记：metBoss=true，day=2',
  ]) {
    assert.ok(systemText.includes(part), `缺少世界状态字段：${part}`);
  }

  // 世界状态不参与世界书预算统计：只留一条无条件条目时，两侧占用应一致
  const onlyPublic: Worldbook = { ...worldbook, entries: [worldbook.entries[0]] };
  const base = buildPromptMessages({ character, persona, worldbook: onlyPublic, history, apiConfig });
  const withState = buildPromptMessages({
    character,
    persona,
    worldbook: onlyPublic,
    history,
    apiConfig,
    worldState: ledger,
  });
  assert.equal(withState.breakdown.worldbook.used, base.breakdown.worldbook.used);
  assert.equal(withState.breakdown.worldbook.matched, base.breakdown.worldbook.matched);
  assert.ok(withState.estimatedChars > base.estimatedChars);
});

test('promptBuilder: 世界状态文本块不超过 300 字，脏数据不注入', () => {
  const history: ChatMessage[] = [{ id: 'w2', role: 'user', content: '继续。', timestamp: 1 }];

  const huge = buildPromptMessages({
    character,
    persona,
    history,
    apiConfig,
    worldState: { location: '很长的地点名'.repeat(100) },
  });
  const systemText = huge.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');
  const start = systemText.indexOf('【当前世界状态');
  assert.ok(start >= 0);
  const block = systemText.slice(start);
  assert.ok(block.length <= 300, `世界状态块长度 ${block.length} 超过 300`);
  assert.ok(block.endsWith('…'));

  const dirty = buildPromptMessages({
    character,
    persona,
    history,
    apiConfig,
    worldState: { location: 42, flags: 'bad' } as unknown as WorldLedger,
  });
  const dirtyText = dirty.messages.map((m) => m.content).join('\n');
  assert.equal(dirtyText.includes('【当前世界状态'), false);
});
