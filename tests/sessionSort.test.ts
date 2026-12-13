import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatSessionTimelineBadge,
  sortSessionsInGroup,
  type SessionGroupSortMode,
} from '../src/utils/sessionSort.ts';

interface SortableSession {
  id: string;
  timelineOrder?: number;
  updatedAt: number;
}

const make = (id: string, timelineOrder: number | undefined, updatedAt: number): SortableSession => ({
  id,
  timelineOrder,
  updatedAt,
});

test('formatSessionTimelineBadge：序号 + 时期', () => {
  assert.equal(
    formatSessionTimelineBadge({ timelineOrder: 2120, timelineEra: '二十年前' }),
    '2120 · 二十年前'
  );
});

test('formatSessionTimelineBadge：只有时期', () => {
  assert.equal(formatSessionTimelineBadge({ timelineEra: '二十年前·旧港' }), '二十年前·旧港');
});

test('formatSessionTimelineBadge：只有序号（负数 / 正数 / 零）', () => {
  assert.equal(formatSessionTimelineBadge({ timelineOrder: -20 }), '#-20');
  assert.equal(formatSessionTimelineBadge({ timelineOrder: 2140 }), '#2140');
  assert.equal(formatSessionTimelineBadge({ timelineOrder: 0 }), '#0');
});

test('formatSessionTimelineBadge：都没有 → 空串；NaN / Infinity / 空白时期视为未设置', () => {
  assert.equal(formatSessionTimelineBadge({}), '');
  assert.equal(formatSessionTimelineBadge({ timelineOrder: Number.NaN }), '');
  assert.equal(formatSessionTimelineBadge({ timelineOrder: Number.POSITIVE_INFINITY }), '');
  assert.equal(formatSessionTimelineBadge({ timelineEra: '   ' }), '');
  assert.equal(formatSessionTimelineBadge({ timelineOrder: Number.NaN, timelineEra: '旧港' }), '旧港');
});

test('sortSessionsInGroup recent：按 updatedAt 降序，不改入参', () => {
  const src = [make('a', -20, 100), make('b', undefined, 300), make('c', 2140, 200)];
  const snapshot = [...src];
  const out = sortSessionsInGroup(src, 'recent');
  assert.deepEqual(out.map((s) => s.id), ['b', 'c', 'a']);
  assert.notEqual(out, src);
  assert.deepEqual(src, snapshot);
});

test('sortSessionsInGroup timeline：有锚点在前按 order 升序，同序按 updatedAt 降序', () => {
  const src = [
    make('a', -20, 500),
    make('b', 2140, 100),
    make('d', -20, 800),
    make('e', 0, 50),
  ];
  const out = sortSessionsInGroup(src, 'timeline');
  // -20(d,800) → -20(a,500) → 0(e) → 2140(b)
  assert.deepEqual(out.map((s) => s.id), ['d', 'a', 'e', 'b']);
});

test('sortSessionsInGroup timeline：无锚点排在最后并按 updatedAt 降序，不改入参', () => {
  const src = [
    make('a', -20, 500),
    make('b', 2140, 100),
    make('c', undefined, 900),
    make('f', Number.NaN, 700),
    make('g', undefined, 1000),
  ];
  const snapshot = [...src];
  const out = sortSessionsInGroup(src, 'timeline');
  assert.deepEqual(out.map((s) => s.id), ['a', 'b', 'g', 'c', 'f']);
  assert.notEqual(out, src);
  assert.deepEqual(src, snapshot);
});

test('sortSessionsInGroup timeline：全部无锚点时退化为 updatedAt 降序', () => {
  const src = [make('x', undefined, 1), make('y', undefined, 3), make('z', undefined, 2)];
  assert.deepEqual(
    sortSessionsInGroup(src, 'timeline').map((s) => s.id),
    ['y', 'z', 'x']
  );
});

test('sortSessionsInGroup：空数组安全返回新数组', () => {
  const src: SortableSession[] = [];
  for (const mode of ['recent', 'timeline'] as SessionGroupSortMode[]) {
    const out = sortSessionsInGroup(src, mode);
    assert.deepEqual(out, []);
    assert.notEqual(out, src);
  }
});
