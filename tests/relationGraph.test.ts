import assert from 'node:assert/strict';
import test from 'node:test';
import type { Character, ChatMessage, ChatSession } from '../src/types/index.ts';
import {
  buildRelationGraph,
  clampRelationWeight,
  PLAYER_NODE_ID,
  relationsOf,
} from '../src/utils/relationGraph.ts';

function char(id: string, name: string, relationships?: string): Character {
  return {
    id,
    name,
    avatar: '',
    tagline: '',
    personality: '',
    scenario: '',
    speakingStyle: '',
    firstMessage: '',
    exampleDialogue: '',
    createdAt: 0,
    ...(relationships ? { relationships } : {}),
  };
}

function session(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 's1',
    title: '测试存档',
    characterId: 'c-protag',
    messages: [],
    createdAt: 0,
    updatedAt: 0,
    castIds: ['c-protag'],
    ...overrides,
  } as ChatSession;
}

function msg(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'm1',
    role: 'assistant',
    content: '正文',
    timestamp: 1700000000000,
    ...overrides,
  } as ChatMessage;
}

const CAST: Character[] = [
  { ...char('c-protag', '林晚', '与沈默是旧友，对阿珍保持戒备。'), initialAffection: 30 },
  { ...char('c-shen', '沈默', '欠林晚一条命。'), initialAffection: 30 },
  char('c-zhen', '阿珍', ''),
];

test('空会话也保证玩家节点存在；没有关系信号时不产生边', () => {
  const quiet = [char('c-a', '甲'), char('c-b', '乙')];
  const graph = buildRelationGraph({
    characters: quiet,
    session: session({ castIds: [], worldState: { presentCharacterIds: [] }, messages: [] }),
    messages: [],
  });
  assert.equal(graph.nodes.length, 1);
  assert.deepEqual(
    graph.nodes.map((n) => n.id),
    [PLAYER_NODE_ID]
  );
  assert.equal(graph.edges.length, 0);
  assert.equal(graph.skippedCount, 0);
});

test('设定边：按角色卡原文里提到的名字连边并保留原文；被点名者也补成节点', () => {
  const graph = buildRelationGraph({
    characters: CAST,
    session: session(),
    messages: [],
  });
  const setting = graph.edges.filter((e) => e.kind === 'setting');
  // 林晚 → 沈默 / 阿珍；沈默 → 林晚
  assert.equal(setting.length, 3);
  const lins = setting.filter((e) => e.source === 'c-protag');
  assert.deepEqual(
    lins.map((e) => e.target).sort(),
    ['c-shen', 'c-zhen']
  );
  assert.match(lins[0]?.label || '', /旧友/);
  const shens = setting.find((e) => e.source === 'c-shen');
  assert.equal(shens?.target, 'c-protag');
  // 点名的配角即使不在出场表也入图（关系本身就是证据）
  assert.ok(graph.nodes.some((n) => n.id === 'c-zhen'));
  // 没提到任何人的设定文本不入图，但会计数
  const blank = char('c-blank', '路人', '性格孤僻，独来独往。');
  const graph2 = buildRelationGraph({
    characters: [...CAST, blank],
    session: session(),
    messages: [],
  });
  assert.equal(graph2.unlinkedSettingCount, 1);
});

test('affinity 边：复用好感净变化，正负都映射到 [-1,1] 并带证据消息', () => {
  const messages = [
    msg({
      id: 'm1',
      variables: { 林晚_好感: 60 },
      visibleToCharacterIds: [],
    }),
    msg({
      id: 'm2',
      speakerId: 'c-shen',
      variables: { 林晚_好感: 60, 沈默_好感: 10 },
    }),
  ];
  const graph = buildRelationGraph({
    characters: CAST,
    session: session({ messages }),
    messages,
  });
  const affinity = graph.edges.filter((e) => e.kind === 'affinity');
  assert.equal(affinity.length, 2);
  const lin = affinity.find((e) => e.source === 'c-protag');
  assert.equal(lin?.target, PLAYER_NODE_ID);
  assert.ok(Math.abs((lin?.weight ?? 0) - 0.6) < 1e-9); // 30 → 60 净 +30，阈值 50
  assert.deepEqual(lin?.evidenceMsgIds, ['m1']);
  const shen = affinity.find((e) => e.source === 'c-shen');
  assert.ok(Math.abs((shen?.weight ?? 0) - -0.4) < 1e-9); // 默认 30 → 10 净 -20
});

test('interaction 边：共现归一化，双向才算互相知情，单向交给虚线语义', () => {
  const mk = (id: string, speakerId: string, visible: string[]) =>
    msg({ id, speakerId, visibleToCharacterIds: visible });
  const messages = [
    mk('m1', 'c-shen', ['c-zhen']),
    mk('m2', 'c-shen', ['c-zhen']),
    mk('m3', 'c-zhen', ['c-shen']),
  ];
  const graph = buildRelationGraph({
    characters: CAST,
    session: session({ messages }),
    messages,
  });
  const inter = graph.edges.filter((e) => e.kind === 'interaction');
  const pair = inter.find((e) => [e.source, e.target].includes('c-shen') && [e.source, e.target].includes('c-zhen'));
  assert.ok(pair, '沈默与阿珍应有共现边');
  assert.equal(pair.mutual, true);
  assert.ok(Math.abs(pair.weight ?? 0) <= 1);
  assert.deepEqual(pair.evidenceMsgIds, ['m1', 'm2', 'm3']);

  const oneSided = buildRelationGraph({
    characters: CAST,
    session: session({ messages: [mk('m1', 'c-shen', ['c-zhen'])] }),
    messages: [mk('m1', 'c-shen', ['c-zhen'])],
  });
  const edge = oneSided.edges.find((e) => e.kind === 'interaction');
  assert.equal(edge?.mutual, false);
  assert.equal(edge?.label, '单方知情');
});

test('孤儿引用容错：查无此人 / 缺名跳过并计数，消息里的 speakerName 可兜底入图', () => {
  const graph = buildRelationGraph({
    characters: CAST,
    session: session({
      castIds: ['c-ghost', ''],
      worldState: { presentCharacterIds: ['c-missing'] },
      messages: [
        msg({ id: 'm1', speakerId: 'c-missing' }),
        msg({ id: 'm2', speakerId: 'c-extra', speakerName: '街头线人' }),
      ],
    }),
    messages: [
      msg({ id: 'm1', speakerId: 'c-missing' }),
      msg({ id: 'm2', speakerId: 'c-extra', speakerName: '街头线人' }),
    ],
  });
  const ids = graph.nodes.map((n) => n.id);
  assert.ok(!ids.includes('c-ghost'));
  assert.ok(!ids.includes('c-missing'));
  assert.ok(ids.includes('c-extra'));
  assert.equal(graph.nodes.find((n) => n.id === 'c-extra')?.name, '街头线人');
  // cast 两个 + present 一个 + speaker 一个（c-missing 无名字）= 4
  assert.equal(graph.skippedCount, 4);
});

test('在场标记只来自 worldState.presentCharacterIds；不改入参', () => {
  const sess = session({
    castIds: ['c-shen', 'c-zhen'],
    worldState: { presentCharacterIds: ['c-shen'] },
  });
  const snapshot = JSON.stringify(sess);
  const graph = buildRelationGraph({ characters: CAST, session: sess, messages: [] });
  assert.equal(graph.nodes.find((n) => n.id === 'c-shen')?.present, true);
  assert.equal(graph.nodes.find((n) => n.id === 'c-zhen')?.present, false);
  assert.equal(JSON.stringify(sess), snapshot);
});

test('relationsOf 只返回邻接边并按权重绝对值降序；clamp 边界收敛', () => {
  const messages = [msg({ id: 'm1', variables: { 林晚_好感: 100 } })];
  const graph = buildRelationGraph({
    characters: CAST,
    session: session({ messages }),
    messages,
  });
  const rows = relationsOf(graph, 'c-protag');
  assert.ok(rows.length >= 2); // setting（对沈默/阿珍）+ affinity（对玩家）
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(Math.abs(rows[i - 1].edge.weight) >= Math.abs(rows[i].edge.weight));
  }
  assert.ok(rows.every((r) => r.other !== undefined));
  assert.equal(clampRelationWeight(2), 1);
  assert.equal(clampRelationWeight(-Number.POSITIVE_INFINITY), 0);
});
