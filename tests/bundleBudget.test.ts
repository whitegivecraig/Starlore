import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_BUDGETS,
  evaluateBudget,
  type ChunkSize,
} from '../scripts/bundleBudget.ts';

const chunk = (file: string, gzipKB: number): ChunkSize => ({
  file,
  rawBytes: gzipKB * 1024 * 3,
  gzipBytes: Math.round(gzipKB * 1024),
});

test('首屏预算：当前实测水位应通过（v0.7.4 收紧到 94 KB / 174 KB 之后）', () => {
  const { violations, totals } = evaluateBudget({
    entry: chunk('index-abc.js', 90),
    css: chunk('index-abc.css', 12),
    syncChunks: [chunk('react-abc.js', 65), chunk('icons-abc.js', 11)],
  });
  assert.deepEqual(violations, []);
  assert.equal(totals.firstScreen, Math.round((90 + 65 + 11) * 1024));
});

test('入口主包超预算会被拦下并给出具体数值', () => {
  const { violations } = evaluateBudget({
    entry: chunk('index-abc.js', 130),
    css: chunk('index-abc.css', 12),
    syncChunks: [chunk('react-abc.js', 40)],
  });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].metric, 'entryGzip');
  assert.equal(violations[0].limit, DEFAULT_BUDGETS.entryGzip);
});

test('首屏同步 JS 合计超预算也会失败（哪怕入口本身达标）', () => {
  const { violations } = evaluateBudget({
    entry: chunk('index-abc.js', 90),
    css: chunk('index-abc.css', 12),
    syncChunks: [chunk('react-abc.js', 65), chunk('vendor-abc.js', 60)],
  });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].metric, 'firstScreenGzip');
});

test('缺失产物（还没构建）不产生误报', () => {
  const { violations, totals } = evaluateBudget({ syncChunks: [] });
  assert.deepEqual(violations, []);
  assert.equal(totals.entry, 0);
});