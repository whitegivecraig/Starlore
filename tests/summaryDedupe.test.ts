import assert from 'node:assert/strict';
import test from 'node:test';
import {
  absorbDuplicateSummary,
  fitSummarySections,
  sentenceSimilarity,
  summaryContainment,
} from '../src/utils/sessionMemory.ts';
import { addSummaryInState } from '../src/store/domains/personaAndSummaryActions.ts';
import type { SessionSummary } from '../src/types/index.ts';

const PREV = `【角色与人设锚点】
林雾冷静克制，在意旧怀表。
【关系现状】
与沈墨仍互相试探。
【关键事件】
修者隔砖探青石，底下中空，正中扁长木匣包铁皮；匣下压七块牌位，末块为新、刻字深。
艾琳定下名字的事先别往外说。
【未解决悬念】
第三枚钥匙下落不明。
【世界变化】
北境冰原的航道解冻。`;

// 典型场景：新快照把旧摘要换词重抄了一遍，又补了新剧情
const NEXT = `【角色与人设锚点】
林雾冷静克制，在意旧怀表。
【关系现状】
与沈墨依旧互相试探。
【关键事件】
修者隔砖探青石：底下中空，正中扁长木匣包铁皮，匣底刻不识之字；匣下压七块牌位，末块为新、刻字深。
艾琳定下名字的事先别往外说。
罗嫂报货箱自行往北让，偏北道观一窗见方干地。
【未解决悬念】
第三枚钥匙下落不明。
【世界变化】
北境冰原的航道解冻。`;

const FRESH = `【角色与人设锚点】
苏槿急性子，爱赌钱。
【关系现状】
与顾行正在冷战。
【关键事件】
地下拳场连夜搬空，看门的老狗被人毒死。
【未解决悬念】
赌场地契被谁拿走。
【世界变化】
河道封冻，渡船停摆。`;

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

test('sentenceSimilarity: 认得出换词改写，也分得开不同的事', () => {
  assert.equal(sentenceSimilarity(' abc ', 'abc'), 1);
  const pair = sentenceSimilarity(
    '修者隔砖探青石底下中空正中扁长木匣包铁皮',
    '修者隔砖探青石底下中空正中扁长木匣包铁皮盖缝透光'
  );
  assert.ok(pair > 0.7, `改写句相似度应较高，实际 ${pair}`);
  const diff = sentenceSimilarity('北境冰原的航道解冻', '第三枚钥匙下落不明');
  assert.ok(diff < 0.4, `无关句相似度应较低，实际 ${diff}`);
});

test('summaryContainment: 重抄的旧摘要覆盖率高，无关内容覆盖率低', () => {
  const contained = summaryContainment(PREV, NEXT);
  assert.ok(contained >= 0.7, `旧摘要应基本被新摘要覆盖，实际 ${contained}`);
  const disjoint = summaryContainment(PREV, FRESH);
  assert.ok(disjoint < 0.3, `无关摘要的覆盖率应很低，实际 ${disjoint}`);
});

test('absorbDuplicateSummary: 高度重复时吞掉旧卡片并合并区间，且尊重共享开关', () => {
  const prev = makeSummary({ id: 'sum-old', fromIndex: 8, toIndex: 20 });
  const next = makeSummary({
    id: 'sum-new',
    fromIndex: 20,
    toIndex: 45,
    content: NEXT,
    shareable: false,
  });
  const merged = absorbDuplicateSummary(prev, next);
  assert.ok(merged, '高度重复时应吸收');
  assert.equal(merged!.id, 'sum-new');
  assert.equal(merged!.fromIndex, 8, '新区间要并进旧区间');
  assert.equal(merged!.toIndex, 45);
  assert.equal(merged!.shareable, false, '旧摘要不允许共享时不能擅自放开');
});

test('absorbDuplicateSummary: 水位可能回退或内容不相关时不动旧卡片', () => {
  const prev = makeSummary({ id: 'sum-old', toIndex: 45 });
  const backward = absorbDuplicateSummary(
    prev,
    makeSummary({ id: 'sum-new', toIndex: 30, content: NEXT })
  );
  assert.equal(backward, null, '新区间更短时不能吞，否则待总结水位会回退');

  const fresh = makeSummary({ id: 'sum-fresh', fromIndex: 45, toIndex: 60, content: FRESH });
  assert.equal(absorbDuplicateSummary(prev, fresh), null, '内容不相干时保留两份');
});

test('fitSummarySections: 段内重复句只留一条', () => {
  const parts = [
    '【关键事件】\n星港交换了钥匙。\n星港交换了钥匙。\n两人在码头分别。',
    '【世界变化】\n北境冰原的航道解冻。',
  ];
  const out = fitSummarySections(parts, 3000);
  const events = out.split('【关键事件】')[1].split('【世界变化】')[0];
  assert.equal((events.match(/星港交换了钥匙/g) ?? []).length, 1);
  assert.ok(out.includes('两人在码头分别'));
});

test('addSummaryInState: 重复快照写入时被合并，不再堆叠卡片', () => {
  let state = { summaries: [] } as never;
  const prev = makeSummary({ id: 'sum-old', fromIndex: 8, toIndex: 20 });
  state = addSummaryInState(state, prev).state;

  const next = makeSummary({
    id: 'sum-new',
    fromIndex: 20,
    toIndex: 45,
    content: NEXT,
    source: 'manual',
  });
  const { state: mergedState, result } = addSummaryInState(state, next);

  assert.equal(mergedState.summaries.length, 1, '旧卡片应被吸收');
  assert.equal(mergedState.summaries[0].id, result.id);
  assert.notEqual(result.id, 'sum-old');
  assert.equal(result.fromIndex, 8);
  assert.equal(result.toIndex, 45);

  // 不相干的新摘要照常追加
  const fresh = makeSummary({ id: 'sum-fresh', fromIndex: 45, toIndex: 60, content: FRESH });
  const appended = addSummaryInState(mergedState, fresh);
  assert.equal(appended.state.summaries.length, 2);
});
