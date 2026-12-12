import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveStageSlotMaxWidth } from '../src/utils/vnStageLayout.ts';

test('VN 站位：单人占用更多舞台宽度', () => {
  assert.equal(resolveStageSlotMaxWidth(1), '62%');
});

test('VN 站位：两人与三人等分，三人更窄', () => {
  assert.equal(resolveStageSlotMaxWidth(2), '44%');
  assert.equal(resolveStageSlotMaxWidth(3), '32%');
});

test('VN 站位：非法人数收敛到合法区间', () => {
  assert.equal(resolveStageSlotMaxWidth(0), '62%');
  assert.equal(resolveStageSlotMaxWidth(-2), '62%');
  assert.equal(resolveStageSlotMaxWidth(9), '32%');
  assert.equal(resolveStageSlotMaxWidth(Number.NaN), '62%');
});
