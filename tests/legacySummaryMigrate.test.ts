import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionFact, SessionSummary } from '../src/types/index.ts';
import {
  isLegacySummary,
  migrateLegacySummaryFacts,
} from '../src/utils/memory/legacyMigrate.ts';

function makeSummary(patch: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 'sum-1',
    sessionId: 'sess-1',
    fromIndex: 10,
    toIndex: 26,
    messageCount: 26,
    content: '',
    createdAt: 1,
    source: 'auto',
    shareable: true,
    ...patch,
  };
}

test('legacy 迁移：从旧摘要提取引号专名并合成 guard 事实', () => {
  const summary = makeSummary({
    content:
      '林晚把「灰鲸号」的钥匙交给旅人。他们约好在「铁锚客栈」见面。那艘搁浅的船依旧停在港口。',
  });

  const result = migrateLegacySummaryFacts({
    summaries: [summary],
    sessionId: 'sess-1',
  });

  assert.equal(result.summaries, 1);
  assert.ok(result.added >= 2, `应至少提取两条锚点，实际 ${result.added}`);
  const subjects = result.facts.map((f) => f.subject);
  assert.ok(subjects.includes('灰鲸号'), `缺少灰鲸号：${subjects.join('、')}`);
  assert.ok(subjects.includes('铁锚客栈'), `缺少铁锚客栈：${subjects.join('、')}`);

  const key = result.facts.find((f) => f.subject === '灰鲸号')!;
  assert.equal(key.origin, 'guard');
  assert.equal(key.status, 'active');
  assert.ok(key.statement.length > 0, '陈述不应为空');
  for (const fact of result.facts) {
    assert.ok(fact.firstMsgIndex >= 10 && fact.firstMsgIndex <= 26, '下标应落在摘要覆盖区间内');
    assert.equal(fact.lastMsgIndex, fact.firstMsgIndex, '单段伪消息首尾下标一致');
  }
});

test('legacy 迁移：episode 幕志不参与，非本存档摘要被过滤', () => {
  const result = migrateLegacySummaryFacts({
    summaries: [
      makeSummary({ id: 'ep', kind: 'episode', content: '「灰鲸号」离港。' }),
      makeSummary({ id: 'other', sessionId: 'sess-2', content: '「黑潮港」起雾。' }),
    ],
    sessionId: 'sess-1',
  });
  assert.equal(result.summaries, 0);
  assert.equal(result.added, 0);
  assert.equal(result.facts.length, 0);
});

test('legacy 迁移：幂等——重复提取只补新增，已有 subject 跳过', () => {
  const summary = makeSummary({ content: '「灰鲸号」与「铁锚客栈」。' });
  const first = migrateLegacySummaryFacts({ summaries: [summary], sessionId: 'sess-1' });
  assert.equal(first.added, 2);

  const second = migrateLegacySummaryFacts({
    summaries: [summary],
    sessionId: 'sess-1',
    existingFacts: first.facts,
  });
  assert.equal(second.scanned, 0, '已有 subject 会被扫描器直接跳过');
  assert.equal(second.added, 0, '但不应重复新增');
  assert.equal(second.facts.length, first.facts.length);
});

test('legacy 迁移：大小写不敏感去重，且继承摘要可见性', () => {
  const existing: SessionFact[] = [
    {
      id: 'fact-x',
      kind: 'item',
      subject: '灰鲸号',
      aliases: [],
      statement: '既有陈述',
      status: 'active',
      firstMsgIndex: 0,
      lastMsgIndex: 0,
      origin: 'manual',
      updatedAt: 1,
    },
  ];
  const result = migrateLegacySummaryFacts({
    summaries: [
      makeSummary({
        content: '「灰鲸号」再次出现，同时提到「灯影巷」。',
        visibleToCharacterIds: ['c-1'],
      }),
    ],
    sessionId: 'sess-1',
    existingFacts: existing,
  });
  assert.equal(result.added, 1);
  assert.deepEqual(result.facts.map((f) => f.subject), ['灰鲸号', '灯影巷']);
  // 既有 manual 事实不被 guard 覆盖陈述
  assert.equal(result.facts[0].statement, '既有陈述');
  // 新事实继承摘要可见性
  assert.deepEqual(result.facts[1].visibleToCharacterIds, ['c-1']);
});

test('legacy 迁移：空内容与无引号文本安全返回', () => {
  const result = migrateLegacySummaryFacts({
    summaries: [makeSummary({ content: '' }), makeSummary({ id: 's2', content: '没有任何专名的平铺直叙。' })],
    sessionId: 'sess-1',
  });
  assert.equal(result.summaries, 2);
  assert.equal(result.added, 0);
  assert.deepEqual(result.facts, []);
});

test('legacy 迁移：超长摘要切段合并后仍能扫出锚点（上限 16）', () => {
  const long = Array.from({ length: 200 }, (_, i) => `第${i}句「锚点${i}」发生。`).join('');
  const result = migrateLegacySummaryFacts({
    summaries: [makeSummary({ fromIndex: 0, toIndex: 400, content: long })],
    sessionId: 'sess-1',
  });
  assert.ok(result.added > 0);
  assert.ok(result.added <= 16, `扫描器单次上限 16，实际 ${result.added}`);
  for (const fact of result.facts) {
    assert.ok(fact.firstMsgIndex <= 400, '折算下标不得越界');
  }
});

test('isLegacySummary：kind 缺省 / legacy 为真，episode 为假', () => {
  assert.equal(isLegacySummary({}), true);
  assert.equal(isLegacySummary({ kind: 'legacy' }), true);
  assert.equal(isLegacySummary({ kind: 'episode' }), false);
});
