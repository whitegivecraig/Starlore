import assert from 'node:assert/strict';
import test from 'node:test';
import type { Character, ChatMessage } from '../src/types/index.ts';
import { MAX_ACTIVE_CAST, pickActiveCast } from '../src/utils/contextBudget.ts';

type Responder = Parameters<typeof pickActiveCast>[2];

const makeChar = (id: string, name: string): Character => ({
  id,
  name,
  avatar: '🙂',
  tagline: '',
  personality: '',
  scenario: '',
  speakingStyle: '',
  firstMessage: '',
  exampleDialogue: '',
  createdAt: 0,
});

/** 7 名配角：超过 MAX_ACTIVE_CAST，必然触发裁剪 */
const CAST_A = [
  makeChar('c0', '林晚'),
  makeChar('c1', '苏晴'),
  makeChar('c2', '老周'),
  makeChar('c3', '阿岚'),
  makeChar('c4', '沈默'),
  makeChar('c5', '陆九'),
  makeChar('c6', '韩枫'),
];

const msg = (speakerName: string, content: string, i: number): ChatMessage => ({
  id: `m${i}`,
  role: 'assistant',
  speakerName,
  content,
  timestamp: i,
});

/** 最近 12 条消息，且不提及任何角色名 */
const SILENT_12: ChatMessage[] = Array.from({ length: 12 }, (_, i) =>
  msg('旁白', '夜色渐深，酒馆的灯火摇曳。', i)
);

const idsOf = (chars: Character[]): string[] => chars.map((c) => c.id);

/**
 * 旧版参考实现（仅用于验证「缺省 hints 时行为等价」）：
 * 原逻辑为 responder +10_000 与「名字出现在最近 12 条」二选一，无其他加成。
 */
function legacyPickActiveCast(cast: Character[], recentMessages: ChatMessage[], responder: Responder): Character[] {
  if (cast.length <= MAX_ACTIVE_CAST) return cast;
  const recentText = recentMessages
    .slice(-12)
    .map((m) => `${m.speakerName || ''}\n${m.content}`)
    .join('\n');
  const scored = cast.map((c, idx) => {
    let score = idx;
    if (responder.kind === 'cast' && responder.id === c.id) score += 10_000;
    else if (c.name && recentText.includes(c.name)) score += 1_000;
    return { c, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, MAX_ACTIVE_CAST).map((x) => x.c);
}

const RESPONDER_MAIN: Responder = { kind: 'main', id: 'main' };

test('超过 5 名配角且未传 hints 时，结果与旧逻辑逐项一致', () => {
  const scenarios: Array<{ recent: ChatMessage[]; responder: Responder }> = [
    // 无人发言、无人提及
    { recent: SILENT_12, responder: RESPONDER_MAIN },
    // 指定发言人 = 最早登场的配角
    { recent: SILENT_12, responder: { kind: 'cast', id: 'c0' } },
    // 最近 12 条提到若干角色
    {
      recent: [
        msg('苏晴', '这坛酒我请了。', 0),
        msg('旁白', '雨声盖过了脚步声。', 1),
        msg('韩枫', '有人来了。', 2),
      ],
      responder: { kind: 'persona', id: 'p1' },
    },
    // 发言人同时也被提及（旧逻辑走 else-if，不叠加 +1_000）
    {
      recent: [msg('林晚', '打烊了。', 0)],
      responder: { kind: 'cast', id: 'c0' },
    },
    // 消息超过 12 条，只统计最后 12 条
    {
      recent: [...Array.from({ length: 20 }, (_, i) => msg('旁白', `第 ${i} 幕。`, i)), msg('陆九', '我回来了。', 20)],
      responder: RESPONDER_MAIN,
    },
  ];

  for (const { recent, responder } of scenarios) {
    const expected = idsOf(legacyPickActiveCast(CAST_A, recent, responder));
    const actual = idsOf(pickActiveCast(CAST_A, recent, responder));
    assert.deepEqual(actual, expected);
  }
});

test('cast.length <= 5 时原样返回（同一引用）', () => {
  const small = CAST_A.slice(0, MAX_ACTIVE_CAST);
  const result = pickActiveCast(small, [], RESPONDER_MAIN);
  assert.equal(result, small);
});

test('12 条消息未提及、但位于 presentCharacterIds 的角色优先留存', () => {
  const result = idsOf(
    pickActiveCast(CAST_A, SILENT_12, RESPONDER_MAIN, { presentCharacterIds: ['c1'] })
  );
  // 无 hints 时 c1 基础分仅 1，会被 c6/c5/c4/c3/c2 挤出；在场 +3_000 后必须留存
  assert.ok(result.includes('c1'), `c1 应因在场被保留，实际 ${result.join(',')}`);
  assert.ok(!result.includes('c2'), `c2 应被 c1 挤掉，实际 ${result.join(',')}`);
  assert.equal(result.length, MAX_ACTIVE_CAST);
});

test('presentCharacterIds 与消息提及叠加，进一步抬高排名', () => {
  const recent = [msg('老周', '账房结算完了。', 0)];
  const result = idsOf(
    pickActiveCast(CAST_A, recent, RESPONDER_MAIN, { presentCharacterIds: ['c2'] })
  );
  // c2 同时吃到 +3_000（在场）与 +1_000（最近提及），应为第一名
  assert.equal(result[0], 'c2');
  assert.ok(result.includes('c2'));
});

test('pendingTaskCharacterIds / Names 的离队待返程角色能压过无关新路人', () => {
  const result = idsOf(
    pickActiveCast(CAST_A, SILENT_12, RESPONDER_MAIN, {
      pendingTaskCharacterIds: ['c0'],
      pendingTaskCharacterNames: ['阿岚'],
    })
  );
  // c0 靠 id 命中 +600，c3 靠名字命中 +600；两者都应压过基础分 6 的 c6
  assert.ok(result.includes('c0'), `c0 应被待返程任务唤醒，实际 ${result.join(',')}`);
  assert.ok(result.includes('c3'), `c3 应由待返程角色名唤醒，实际 ${result.join(',')}`);
  assert.ok(result.indexOf('c0') < result.indexOf('c6'));
  assert.ok(result.indexOf('c3') < result.indexOf('c6'));
  assert.equal(result.length, MAX_ACTIVE_CAST);
});

test('仅 pendingTaskCharacterNames 命中也能唤醒（兼容未匹配到 id）', () => {
  const result = idsOf(
    pickActiveCast(CAST_A, SILENT_12, RESPONDER_MAIN, { pendingTaskCharacterNames: ['韩枫'] })
  );
  // c6 基础分虽最高，但这里验证的是名字分支本身可独立生效；c6 仍在列
  assert.ok(result.includes('c6'));
  // 用低登场序的角色再验证一次名字分支的唤醒能力
  const result2 = idsOf(
    pickActiveCast(CAST_A, SILENT_12, RESPONDER_MAIN, { pendingTaskCharacterNames: ['苏晴'] })
  );
  assert.ok(result2.includes('c1'), `c1 应由待返程角色名唤醒，实际 ${result2.join(',')}`);
  assert.equal(result2.length, MAX_ACTIVE_CAST);
});

test('memoryHintText 里的伏笔角色能被捞回', () => {
  const hint = '未解决悬念：阿岚的身份尚未揭晓；关系现状：苏晴与沈默决裂。';
  const result = idsOf(pickActiveCast(CAST_A, SILENT_12, RESPONDER_MAIN, { memoryHintText: hint }));
  for (const id of ['c1', 'c3', 'c4']) {
    assert.ok(result.includes(id), `${id} 应因摘要悬念/关系被捞回，实际 ${result.join(',')}`);
  }
  // 未被摘要提及、登场也早的 c2 应被挤掉
  assert.ok(!result.includes('c2'));
  assert.equal(result.length, MAX_ACTIVE_CAST);
});

test('单字角色名不会在 memoryHintText 里误触发', () => {
  const castB = [
    makeChar('z0', '零'),
    makeChar('z1', '阿梨'),
    makeChar('z2', '小满'),
    makeChar('z3', '青禾'),
    makeChar('z4', '石头'),
    makeChar('z5', '红豆'),
    makeChar('z6', '紫苏'),
  ];
  const result = idsOf(
    pickActiveCast(castB, SILENT_12, RESPONDER_MAIN, { memoryHintText: '伏笔：零号计划尚未启动。' })
  );
  assert.ok(!result.includes('z0'), `单字名不应触发 +300，实际 ${result.join(',')}`);
  assert.equal(result.length, MAX_ACTIVE_CAST);
});

test('responder 始终排第一且最终数量严格 ≤ 5', () => {
  const responder: Responder = { kind: 'cast', id: 'c0' };
  const recent = [msg('韩枫', '我先走一步。', 0), msg('旁白', '众人沉默。', 1)];

  const variants: Array<{ recent: ChatMessage[]; hints?: Parameters<typeof pickActiveCast>[3] }> = [
    { recent: SILENT_12 },
    { recent },
    {
      recent,
      hints: {
        presentCharacterIds: ['c5'],
        pendingTaskCharacterIds: ['c6'],
        pendingTaskCharacterNames: ['陆九'],
        memoryHintText: '悬念：林晚与苏晴的旧约。',
      },
    },
  ];

  for (const { recent: msgs, hints } of variants) {
    const result = pickActiveCast(CAST_A, msgs, responder, hints);
    assert.equal(result.length, MAX_ACTIVE_CAST);
    assert.equal(result[0].id, 'c0');
    assert.equal(new Set(idsOf(result)).size, result.length, '结果不应包含重复角色');
  }
});
