import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeFourSegmentBudget } from '../src/utils/sessionMemory/budget.ts';

describe('computeFourSegmentBudget', () => {
  it('正常预算内四段均不超限且汇总正确', () => {
    const report = computeFourSegmentBudget({
      totalCharsBudget: 10000,
      staticChars: 3000,
      memoryChars: 1500,
      worldbookAndRagChars: 1800,
      windowChars: 2500,
    });
    assert.equal(report.overBudget, false);
    assert.equal(report.totalUsedChars, 8800);
    assert.ok(report.estimatedTokens > 0);
    assert.equal(report.segments.length, 4);
    assert.ok(report.segments.every((s) => !s.overBudget));
  });

  it('记忆段单独超限时精准标出 overBudget', () => {
    const report = computeFourSegmentBudget({
      totalCharsBudget: 10000,
      staticChars: 3000,
      memoryChars: 2600,
      worldbookAndRagChars: 1000,
      windowChars: 2000,
    });
    assert.equal(report.overBudget, true);
    const mem = report.segments.find((s) => s.key === 'memory')!;
    assert.equal(mem.overBudget, true);
    assert.equal(report.segments.find((s) => s.key === 'window')!.overBudget, false);
  });

  it('非法/零预算安全夹取到最小可用值', () => {
    const report = computeFourSegmentBudget({
      totalCharsBudget: 0,
      staticChars: 200,
      memoryChars: 100,
      worldbookAndRagChars: 100,
      windowChars: 200,
    });
    assert.equal(report.totalCharsBudget, 1000);
    assert.equal(report.overBudget, false);
  });
});
