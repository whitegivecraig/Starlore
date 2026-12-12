import assert from 'node:assert/strict';
import test from 'node:test';
import type { Character, ChatMessage, ChatSession } from '../src/types/index.ts';
import {
  buildRelationGraph,
  clampRelationWeight,
  PLAYER_NODE_ID,
  RELATION_GRAPH_FORCE_LAYOUT_LIMIT,
  relationsOf,
} from '../src/utils/relationGraph.ts';

/**
 * 边界与健壮性用例：旧存档字段缺失、脏数据、极端权重、事件语义边界。
 * 与 relationGraph.test.ts 的职责区分——那边验证「算得对」，这边验证「算不崩、边界收敛」。
 */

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
    castIds: [],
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

test('边界：角色表为空时只保玩家节点，出场/在场引用全部计入跳过', () => {
  const graph = buildRelationGraph({
    characters: [],
    session: session({
      castIds: ['c-ghost'],
      worldState: { presentCharacterIds: ['c-missing'] },
      messages: [msg({ id: 'm1', speakerId: 'c-extra', speakerName: '线人' })],
    }),
    messages: [msg({ id: 'm1', speakerId: 'c-extra', speakerName: '线人' })],
  });
  assert.deepEqual(
    graph.nodes.map((n) => n.id).sort(),
    ['c-extra', PLAYER_NODE_ID].sort()
  );
  // 线人靠 speakerName 兜底入图，cast / present 两个引用各记一次跳过
  assert.equal(graph.skippedCount, 2);
});

test('边界：角色表含 null / 缺 id / 空名等脏条目时不崩并计数', () => {
  const dirty = [
    null,
    { ...char('', '无 id') },
    { ...char('cblank', '   ') },
    char('cok', '正常'),
  ] as unknown as Character[];
  const graph = buildRelationGraph({
    characters: dirty,
    session: session({ castIds: ['cblank', 'cok'] }),
    messages: [],
  });
  assert.ok(graph.nodes.some((n) => n.id === 'cok'));
  assert.ok(!graph.nodes.some((n) => n.name.trim() === ''));
  // null + 无 id + 空名 = 3 次跳过（cast 里的空名引用不再重复计）
  assert.ok(graph.skippedCount >= 3, `skippedCount=${graph.skippedCount}`);
});

test('边界：重复 castId 与重复角色卡不会造出重复节点或重复边', () => {
  const chars = [char('c-dup', '阿Dup', '认识阿Dup。'), char('c-dup', '阿Dup')];
  const graph = buildRelationGraph({
    characters: chars,
    session: session({ castIds: ['c-dup', 'c-dup', 'c-dup'] }),
    messages: [],
  });
  const dupNodes = graph.nodes.filter((n) => n.id === 'c-dup');
  assert.equal(dupNodes.length, 1);
  // 设定只提到自己 → 无设定边
  assert.equal(graph.edges.filter((e) => e.kind === 'setting').length, 0);
  assert.equal(graph.unlinkedSettingCount, 1);
});

test('边界：设定原文自指不入边、同一目标重复提及只连一条', () => {
  const chars = [char('c-self', '甲', '甲与甲是朋友，乙是同伴。'), char('c-other', '乙')];
  const graph = buildRelationGraph({ characters: chars, session: session(), messages: [] });
  const setting = graph.edges.filter((e) => e.kind === 'setting');
  assert.equal(setting.length, 1);
  assert.equal(setting[0]?.source, 'c-self');
  assert.equal(setting[0]?.target, 'c-other');
});

test('边界：角色名匹配大小写不敏感（英文卡）', () => {
  const chars = [char('c-en', 'Alice', '与 BOB 相识。'), char('c-bob', 'bob')];
  const graph = buildRelationGraph({ characters: chars, session: session(), messages: [] });
  const edge = graph.edges.find((e) => e.kind === 'setting');
  assert.equal(edge?.source, 'c-en');
  assert.equal(edge?.target, 'c-bob');
});

test('边界：好感净变化为 0 不出边；±50 饱和收敛到 ±1', () => {
  const flatMessages = [msg({ id: 'm1', variables: { 甲_好感: 40 } })];
  const flat = buildRelationGraph({
    characters: [{ ...char('c-a', '甲'), initialAffection: 40 }],
    session: session({ castIds: ['c-a'], messages: flatMessages }),
    messages: flatMessages,
  });
  assert.equal(flat.edges.filter((e) => e.kind === 'affinity').length, 0);

  const upMessages = [msg({ id: 'm1', variables: { 甲_好感: 50 } })];
  const up = buildRelationGraph({
    characters: [{ ...char('c-a', '甲'), initialAffection: 0 }],
    session: session({ castIds: ['c-a'], messages: upMessages }),
    messages: upMessages,
  });
  assert.equal(up.edges.find((e) => e.kind === 'affinity')?.weight, 1);

  const downMessages = [msg({ id: 'm1', variables: { 甲_好感: 50 } })];
  const down = buildRelationGraph({
    characters: [{ ...char('c-a', '甲'), initialAffection: 100 }],
    session: session({ castIds: ['c-a'], messages: downMessages }),
    messages: downMessages,
  });
  assert.equal(down.edges.find((e) => e.kind === 'affinity')?.weight, -1);
});

test('边界：interaction 只统计 assistant 发言；非助手角色发言一律忽略', () => {
  const chars = [char('c-a', '甲'), char('c-b', '乙')];
  const messages = [
    msg({ id: 'u1', role: 'user', speakerId: 'c-a', visibleToCharacterIds: ['c-b'] }),
    msg({ id: 's1', role: 'system', speakerId: 'c-b', visibleToCharacterIds: ['c-a'] }),
  ];
  const graph = buildRelationGraph({
    characters: chars,
    session: session({ messages }),
    messages,
  });
  assert.equal(graph.edges.filter((e) => e.kind === 'interaction').length, 0);
});

test('边界：可见列表含未知 id / 发言人自己时忽略，不产生悬空端点', () => {
  const chars = [char('c-a', '甲'), char('c-b', '乙')];
  const messages = [
    msg({ id: 'm1', speakerId: 'c-a', visibleToCharacterIds: ['c-b', 'c-ghost', 'c-a', ''] }),
  ];
  const graph = buildRelationGraph({
    characters: chars,
    session: session({ castIds: ['c-a', 'c-b'], messages }),
    messages,
  });
  const inter = graph.edges.filter((e) => e.kind === 'interaction');
  assert.equal(inter.length, 1);
  assert.deepEqual([inter[0].source, inter[0].target].sort(), ['c-a', 'c-b']);
  assert.ok(graph.nodes.every((n) => n.id === PLAYER_NODE_ID || chars.some((c) => c.id === n.id)));
});

test('边界：脏 id 含 "|" 时 interaction 端点仍精确解析', () => {
  const chars = [char('c-zhen', '阿珍')];
  const messages = [
    msg({ id: 'm1', speakerId: 'a|b', speakerName: '线人甲', visibleToCharacterIds: ['c-zhen'] }),
  ];
  const graph = buildRelationGraph({
    characters: chars,
    session: session({ castIds: ['c-zhen'], messages }),
    messages,
  });
  const inter = graph.edges.filter((e) => e.kind === 'interaction');
  assert.equal(inter.length, 1);
  assert.equal(inter[0].source, 'a|b');
  assert.equal(inter[0].target, 'c-zhen');
  assert.ok(graph.nodes.some((n) => n.id === 'a|b' && n.name === '线人甲'));
});

test('边界：入参被 Object.freeze 时结果与可写输入完全一致', () => {
  const chars = [char('c-a', '甲', '认识乙。'), char('c-b', '乙')];
  const messages = [
    msg({ id: 'm1', speakerId: 'c-a', variables: { 甲_好感: 60 }, visibleToCharacterIds: ['c-b'] }),
  ];
  const baseSession = session({
    castIds: ['c-a'],
    worldState: { presentCharacterIds: ['c-a'] },
    messages,
  });
  const free = buildRelationGraph({ characters: chars, session: baseSession, messages });

  const frozenChars = Object.freeze(chars.map((c) => Object.freeze({ ...c })));
  const frozenMessages = Object.freeze(messages.map((m) => Object.freeze({ ...m })));
  const frozenSession = Object.freeze(
    Object.assign({}, session({ messages: frozenMessages as ChatMessage[] }), {
      castIds: Object.freeze(['c-a']),
      worldState: Object.freeze({ presentCharacterIds: Object.freeze(['c-a']) }),
    })
  ) as ChatSession;
  const frozen = buildRelationGraph({
    characters: frozenChars,
    session: frozenSession,
    messages: frozenMessages as ChatMessage[],
  });

  assert.deepEqual(frozen.nodes, free.nodes);
  assert.deepEqual(frozen.edges, free.edges);
  assert.equal(frozen.skippedCount, free.skippedCount);
});

test('边界：relationsOf 对不存在节点返回空；退化阈值常量稳定为 30', () => {
  const graph = buildRelationGraph({ characters: [], session: session(), messages: [] });
  assert.deepEqual(relationsOf(graph, 'nope'), []);
  assert.equal(RELATION_GRAPH_FORCE_LAYOUT_LIMIT, 30);
  assert.equal(clampRelationWeight(Number.NaN), 0);
  assert.equal(clampRelationWeight(-2), -1);
});
