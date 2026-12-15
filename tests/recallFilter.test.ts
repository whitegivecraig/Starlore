import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expandRecallQueryWithFacts,
  isAllowedInScene,
  isVisibleToTarget,
  pickArchivedSummariesForRecall,
} from '../src/utils/memory/recallFilter.ts';
import { retrieveRelevantHistory } from '../src/utils/ragMemory.ts';
import type { SessionFact, SessionSummary } from '../src/types/index.ts';

function makeFact(patch: Partial<SessionFact>): SessionFact {
  return {
    id: 'f1',
    kind: 'entity',
    subject: '灰鲸号',
    aliases: [],
    statement: '一艘搁浅的货船。',
    status: 'active',
    firstMsgIndex: 0,
    lastMsgIndex: 10,
    origin: 'llm',
    updatedAt: 1000,
    ...patch,
  };
}

function makeSummary(patch: Partial<SessionSummary>): SessionSummary {
  return {
    id: 'sum-1',
    sessionId: 's1',
    fromIndex: 0,
    toIndex: 10,
    messageCount: 10,
    content: '旧幕内容。',
    createdAt: 1000,
    source: 'auto',
    shareable: true,
    kind: 'episode',
    ...patch,
  };
}

test('recallFilter: 别名查询扩展把「搁浅的船」扩出主锚点词「灰鲸号」', () => {
  const facts = [
    makeFact({ subject: '灰鲸号', aliases: ['搁浅的船', '货舱'] }),
  ];
  const expanded = expandRecallQueryWithFacts('还记得那艘搁浅的船吗？', facts);
  assert.notEqual(expanded, '还记得那艘搁浅的船吗？');
  assert.ok(expanded.includes('灰鲸号'), '应追加事实主锚点词');
  assert.ok(expanded.startsWith('还记得那艘搁浅的船吗？'), '原问句保持在前');

  // 不命中任何 subject / 别名时不扩展
  const untouched = expandRecallQueryWithFacts('今天天气怎么样？', facts);
  assert.equal(untouched, '今天天气怎么样？');

  // 迷雾不可见的事实不参与扩展
  const hidden = expandRecallQueryWithFacts('那艘搁浅的船呢？', [
    makeFact({ subject: '灰鲸号', aliases: ['搁浅的船'], visibleToCharacterIds: ['c2'] }),
  ], 'c1');
  assert.equal(hidden, '那艘搁浅的船呢？');
});

test('recallFilter: 战争迷雾可见性判定', () => {
  assert.equal(isVisibleToTarget(undefined, 'c1'), true, '空名单视为公开');
  assert.equal(isVisibleToTarget([], 'c1'), true);
  assert.equal(isVisibleToTarget(['c1'], 'c1'), true, '白名单包含目标');
  assert.equal(isVisibleToTarget(['c2'], 'c1'), false, '白名单不含目标则隔离');
  assert.equal(isVisibleToTarget(['c2'], undefined), true, '未传目标视为公开');
});

test('recallFilter: solo 单线隔离判定', () => {
  assert.equal(isAllowedInScene('p2', 'solo', 'p1'), false, '其他面具发言被过滤');
  assert.equal(isAllowedInScene('p1', 'solo', 'p1'), true);
  assert.equal(isAllowedInScene(undefined, 'solo', 'p1'), true, '无 personaId 始终放行');
  assert.equal(isAllowedInScene('p2', 'multi', 'p1'), true, '多线模式不过滤');
  assert.equal(isAllowedInScene('p2', undefined, 'p1'), true);
});

test('recallFilter: pickArchivedSummariesForRecall 排除最近 2 幕并做迷雾过滤', () => {
  const e0 = makeSummary({
    id: 'e0', toIndex: 10, content: '第 1 幕：旧港初遇。', visibleToCharacterIds: ['c2'],
  });
  const e1 = makeSummary({ id: 'e1', toIndex: 20, content: '第 2 幕：灯塔密会。' });
  const e2 = makeSummary({ id: 'e2', toIndex: 30, content: '第 3 幕：暴风雨前夜。' });
  const e3 = makeSummary({ id: 'e3', toIndex: 40, content: '第 4 幕：离港。' });
  const legacy = makeSummary({
    id: 'legacy-1', toIndex: 5, kind: 'legacy', content: '早期滚动摘要。',
  });
  const other = makeSummary({
    id: 'other', sessionId: 's2', toIndex: 8, content: '别的存档幕志。',
  });

  const picked = pickArchivedSummariesForRecall(
    [e3, e2, e1, e0, legacy, other], 's1', 'c1'
  );
  assert.deepEqual(picked.map((s) => s.id), ['e1'], '只剩非常驻且可见的第 2 幕');
  assert.ok(!picked.some((s) => s.kind === 'legacy'));
  assert.ok(!picked.some((s) => s.sessionId !== 's1'));

  // e0 对 c1 不可见时被迷雾过滤；e1 公开时保留
  const fogged = pickArchivedSummariesForRecall(
    [
      makeSummary({ id: 'x0', toIndex: 10, visibleToCharacterIds: ['c2'] }),
      makeSummary({ id: 'x1', toIndex: 20 }),
      makeSummary({ id: 'x2', toIndex: 30 }),
      makeSummary({ id: 'x3', toIndex: 40 }),
    ],
    's1',
    'c1'
  );
  assert.deepEqual(fogged.map((s) => s.id), ['x1']);

  // 未传目标角色时迷雾白名单不生效，仍只取非常驻区（最近 2 幕之外）
  const all = pickArchivedSummariesForRecall([e2, e1, e0], 's1');
  assert.deepEqual(all.map((s) => s.id), ['e0']);
});

test('ragMemory: retrieveRelevantHistory 能召回早期幕志并带【往期幕志】前缀', () => {
  const omitted = [
    { role: 'user' as const, content: '先把炉火烧上，今晚风大。' },
    { role: 'assistant' as const, content: '桌上的茶壶咕嘟作响，窗纸被吹得哗哗直响。' },
  ];
  const query = [{ role: 'user' as const, content: '灰鲸号后来怎么样了？' }];
  const archived = [
    makeSummary({
      id: 'arc-1',
      content: '第一幕：我们在灰鲸号的废弃货舱里找到了那枚铜钥匙，并立下约定。',
    }),
    makeSummary({ id: 'arc-2', content: '第二幕：灯塔守夜人讲起海雾的传说。' }),
  ];

  const hits = retrieveRelevantHistory(omitted, query, 3, { archivedSummaries: archived });
  const archivedHit = hits.find((h) => h.archived);
  assert.ok(archivedHit, '应召回往期幕志条目');
  assert.ok(archivedHit.content.startsWith('【往期幕志】'));
  assert.ok(archivedHit.content.includes('灰鲸号'));
});
