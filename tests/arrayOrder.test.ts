import test from 'node:test';
import assert from 'node:assert/strict';
import { moveItem, moveById, orderedKeys } from '../src/utils/arrayOrder.ts';

test('moveItem 移动元素并保持其余顺序', () => {
  assert.deepEqual(moveItem(['a', 'b', 'c', 'd'], 0, 2), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveItem(['a', 'b', 'c', 'd'], 3, 0), ['d', 'a', 'b', 'c']);
});

test('moveItem 越界 / 同源返回副本原序且不改原数组', () => {
  const src = ['a', 'b'];
  assert.deepEqual(moveItem(src, 0, 0), ['a', 'b']);
  assert.deepEqual(moveItem(src, -1, 1), ['a', 'b']);
  assert.deepEqual(moveItem(src, 0, 5), ['a', 'b']);
  assert.deepEqual(src, ['a', 'b']);
});

test('moveById 按 id 定位移动', () => {
  const list = [{ id: 'x' }, { id: 'y' }, { id: 'z' }];
  const next = moveById(list, (item) => item.id, 'z', 'x');
  assert.deepEqual(next.map((i) => i.id), ['z', 'x', 'y']);
  // 找不到 id 时保持原序
  assert.deepEqual(moveById(list, (i) => i.id, 'q', 'x').map((i) => i.id), ['x', 'y', 'z']);
});

test('orderedKeys 以显式顺序为首、缺失键补尾、旧键剔除', () => {
  assert.deepEqual(orderedKeys(['a', 'b', 'c'], ['c', 'a']), ['c', 'a', 'b']);
  assert.deepEqual(orderedKeys(['a', 'b'], undefined), ['a', 'b']);
  assert.deepEqual(orderedKeys(['a', 'b'], []), ['a', 'b']);
  assert.deepEqual(orderedKeys(['a', 'b', 'c'], ['b', 'gone', 'a']), ['b', 'a', 'c']);
});
