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

// ── promptBuilder：NPC 一行式立场只为在场 / 焦点角色注入 ────────────────

const castChen: Character = {
  id: 'char-b',
  name: '陈默',
  avatar: '🕵️',
  tagline: '不爱多话的同伴',
  personality: '冷静',
  scenario: '',
  speakingStyle: '',
  firstMessage: '',
};

function worldStateBlockOf(worldState: WorldLedger, cast: Character[] = [castChen]): string {
  const built = buildPromptMessages({
    character,
    persona,
    history: [{ id: 'stance-1', role: 'user', content: '我们坐下。', timestamp: 1 }],
    apiConfig,
    cast,
    worldState,
  });
  const systemText = built.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');
  const start = systemText.indexOf('【当前世界状态');
  return start >= 0 ? systemText.slice(start) : '';
}

test('promptBuilder: 只为在场角色注入立场，离场配角的立场不回到注意力中心', () => {
  const block = worldStateBlockOf({
    location: '旧港酒馆',
    presentCharacterIds: ['char-a', 'char-b'],
    stances: {
      'char-a': '想留住玩家，但嘴上不肯说',
      'char-b': '暗中提防随行的陌生人',
      'char-c': '已经离场的人不该出现',
    },
  });
  assert.ok(block.includes('角色当前意图：林晚=想留住玩家，但嘴上不肯说；陈默=暗中提防随行的陌生人'));
  assert.equal(block.includes('已经离场的人不该出现'), false);
  assert.equal(block.includes('char-c'), false);
});

test('promptBuilder: 没在场列表时只注重点名 / 焦点角色，旧账本无立场不受影响', () => {
  const built = buildPromptMessages({
    character,
    persona,
    history: [{ id: 'stance-2', role: 'user', content: '他挡在门口。', timestamp: 1 }],
    apiConfig,
    cast: [castChen],
    responder: { kind: 'cast', id: 'char-b', name: '陈默' },
    worldState: { stances: { 'char-a': '想留住玩家', 'char-b': '不想再被当成工具' } },
  });
  const systemText = built.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');
  // 本轮发言目标是陈默：只给他的立场，主角的意图不泄进别的角色上下文
  assert.ok(systemText.includes('陈默=不想再被当成工具'));
  assert.equal(systemText.includes('林晚=想留住玩家'), false);

  const legacy = worldStateBlockOf({ timeLabel: '黄昏', presentCharacterIds: ['char-b'] });
  assert.ok(legacy.includes('时间：黄昏'));
  assert.equal(legacy.includes('角色当前意图'), false);
});

test('promptBuilder: 立场行只占用剩余预算，整块始终不超过 300 字', () => {
  const longStance = '想'.repeat(40);
  const block = worldStateBlockOf(
    {
      timeLabel: '第2天 23:50',
      weather: '暴雨',
      location: '旧港仓库顶层',
      presentCharacterIds: ['char-a', 'char-b', 'char-c', 'char-d', 'char-e'],
      flags: { 追兵已到: true, 已锁门: true },
      stances: {
        'char-a': longStance,
        'char-b': longStance,
        'char-c': longStance,
        'char-d': longStance,
        'char-e': longStance,
      },
    },
    [castChen, { ...castChen, id: 'char-c', name: '周行' }]
  );
  assert.ok(block.length <= 300, `世界状态块长度 ${block.length} 超过 300`);
  assert.ok(block.includes('角色当前意图：'));
});

// ── 收口接线：离队待办注入、主动唤醒信号、记忆措辞 ─────────────────────────

const castMember = (index: number): Character => ({
  ...castChen,
  id: `char-${index}`,
  name: `配角${['零', '一', '二', '三', '四', '五', '六'][index] ?? index}`,
});

const SEVEN_CAST = Array.from({ length: 7 }, (_, i) => castMember(i));

const systemTextOf = (built: ReturnType<typeof buildPromptMessages>): string =>
  built.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');

function activeCastNames(built: ReturnType<typeof buildPromptMessages>): string[] {
  const text = systemTextOf(built);
  const m = text.match(/【已登场的配角[^\]]*】\n([\s\S]*?)\n（这些人物/);
  if (!m) return [];
  return m[1]
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).split('｜')[0]);
}

test('promptBuilder: 离队待办独立成段注入，提示模型自然安排返程', () => {
  const built = buildPromptMessages({
    character,
    persona,
    history: [{ id: 'pending-1', role: 'user', content: '店里只剩我们俩。', timestamp: 1 }],
    apiConfig,
    cast: [castChen],
    worldState: {
      location: '旧港',
      presentCharacterIds: ['char-a'],
      pendingTasks: [
        {
          id: 'task-1',
          characterId: 'char-b',
          characterName: '陈默',
          task: '去北岸接回失踪的货',
          dueHint: '下次涨潮',
        },
      ],
    },
  });
  const sys = systemTextOf(built);
  assert.ok(sys.includes('【离队去向与返程约定】'));
  assert.ok(sys.includes('陈默：去北岸接回失踪的货（预计：下次涨潮）'));
  assert.ok(sys.includes('自然安排该角色带着进展或结果回到现场'));
});

test('promptBuilder: 完整地点标记立场 + 2 条待办互不挤占，返程引导不被截断', () => {
  const built = buildPromptMessages({
    character,
    persona,
    history: [{ id: 'pending-2', role: 'user', content: '店里只剩我们俩。', timestamp: 1 }],
    apiConfig,
    cast: [castChen],
    worldState: {
      timeLabel: '第2天 23:50',
      weather: '暴雨',
      location: '旧港仓库顶层',
      presentCharacterIds: ['char-a', 'char-b'],
      flags: { 追兵已到: true, 已锁门: true },
      stances: {
        'char-a': '想留住玩家但嘴上不肯说',
        'char-b': '暗中提防随行的陌生人',
      },
      pendingTasks: [
        {
          id: 'pt-1',
          characterId: 'char-b',
          characterName: '陈默',
          task: '去北岸接回失踪的货',
          dueHint: '下次涨潮',
        },
        {
          id: 'pt-2',
          characterId: 'char-c',
          characterName: '周行',
          task: '回旧港打听追兵的动向',
          dueHint: '天亮前',
        },
      ],
    },
  });
  const sys = systemTextOf(built);
  const wsStart = sys.indexOf('【当前世界状态');
  const pendingStart = sys.indexOf('【离队去向与返程约定】');
  assert.ok(wsStart >= 0 && pendingStart > wsStart, '待办段应紧跟世界状态之后');
  const worldBlock = sys.slice(wsStart, pendingStart);
  assert.ok(worldBlock.length <= 300, `世界状态块 ${worldBlock.length} 字超过 300`);
  // 立场行完整保留，没有被待办挤出预算
  assert.ok(
    worldBlock.includes('角色当前意图：林晚=想留住玩家但嘴上不肯说；陈默=暗中提防随行的陌生人')
  );
  // 两条待办与末尾返程引导句都在
  assert.ok(sys.includes('- 陈默：去北岸接回失踪的货（预计：下次涨潮）'));
  assert.ok(sys.includes('- 周行：回旧港打听追兵的动向（预计：天亮前）'));
  assert.ok(sys.includes('自然安排该角色带着进展或结果回到现场'));
});

test('promptBuilder: 账本在场角色会被优先唤醒进活跃配角', () => {
  const built = buildPromptMessages({
    character,
    persona,
    history: [{ id: 'wake-1', role: 'user', content: '天亮前都别睡。', timestamp: 1 }],
    apiConfig,
    cast: SEVEN_CAST,
    worldState: { presentCharacterIds: ['char-6'] },
  });
  const names = activeCastNames(built);
  assert.ok(names.includes('配角六'), `活跃配角：${names.join('、')}`);
  assert.equal(names.includes('配角零'), false, '没有任何信号的角色不该挤掉被点名的在场者');
});

test('promptBuilder: 本存档记忆的悬念与关系段会唤醒对应配角', () => {
  const built = buildPromptMessages({
    character,
    persona,
    history: [{ id: 'wake-2', role: 'user', content: '你还记得那批货吗。', timestamp: 1 }],
    apiConfig,
    cast: SEVEN_CAST,
    localMemory: [
      '【未解决悬念】',
      '- 配角零答应的回程尚未兑现。',
      '【关系现状】',
      '- 众人仍在互相试探。',
    ].join('\n'),
  });
  const names = activeCastNames(built);
  assert.ok(names.includes('配角零'), `活跃配角：${names.join('、')}`);
});

test('promptBuilder: 本存档记忆是已发生事实，跨存档记忆有中性容器头', () => {
  const built = buildPromptMessages({
    character,
    persona,
    history: [{ id: 'mem-1', role: 'user', content: '继续。', timestamp: 1 }],
    apiConfig,
    localMemory: '【关键事件】\n- 旧伤在雨夜复发过。',
    worldMemory:
      '【世界观共享记忆｜雾港设定】\n引潮者的锚定物不可损毁。',
  });
  const sys = systemTextOf(built);
  assert.ok(sys.includes('【长期记忆｜本存档已发生的事实，不是当前对话】'));
  // 中性容器：chronicle 开头的整段不再被统一降级成「仅作参考」
  assert.ok(sys.includes('【世界观与跨存档记忆】\n【世界观共享记忆｜雾港设定】'));
  assert.equal(sys.includes('【其他存档的共享背景｜仅作参考'), false);
  assert.equal(sys.includes('以下是已确立的事实'), false);
});

test('promptBuilder: 世界标记过多时自动限流，绝不把在场角色立场挤出 300 字预算', () => {
  const noisyFlags: Record<string, string | boolean> = {};
  for (let i = 1; i <= 12; i += 1) {
    noisyFlags[`世界事件标记编号${i}`] = '一段很长的状态描述文本用来测试是否会挤掉立场预算';
  }
  const block = worldStateBlockOf({
    location: '西堤三号观测点',
    timeLabel: '黄昏',
    presentCharacterIds: ['char-a', 'char-b'],
    flags: noisyFlags,
    stances: { 'char-b': '暗中盯着观测仪读数，提防异常波动' },
  });
  assert.ok(block.length <= 300, `世界状态块长度 ${block.length} 超出 300`);
  assert.ok(block.includes('世界标记：'), '应保留精简后的世界标记');
  assert.ok(block.includes('角色当前意图：陈默=暗中盯着观测仪读数'), '世界标记限流后角色立场仍必须保留');
});
