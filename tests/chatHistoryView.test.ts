import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expandEarlierMessageRange,
  resolveAroundMessageRange,
  resolveRecentMessageRange,
} from '../src/utils/chatHistoryView.ts';

test('最近消息窗口：默认从尾部截取，消息不足时包含全部', () => {
  assert.deepEqual(resolveRecentMessageRange(120, 50), { start: 70, end: 120 });
  assert.deepEqual(resolveRecentMessageRange(20, 50), { start: 0, end: 20 });
  assert.deepEqual(resolveRecentMessageRange(0, 50), { start: 0, end: 0 });
});

test('跳转窗口：目标前后保留上下文，并受会话首尾边界约束', () => {
  assert.deepEqual(resolveAroundMessageRange(1000, 500), { start: 480, end: 521 });
  assert.deepEqual(resolveAroundMessageRange(1000, 0), { start: 0, end: 21 });
  assert.deepEqual(resolveAroundMessageRange(1000, 999), { start: 979, end: 1000 });
  assert.deepEqual(resolveAroundMessageRange(10, 4), { start: 0, end: 10 });
});

test('跳转窗口：非法目标返回 null，由界面回退到最新消息', () => {
  assert.equal(resolveAroundMessageRange(100, -1), null);
  assert.equal(resolveAroundMessageRange(100, 100), null);
  assert.equal(resolveAroundMessageRange(100, Number.NaN), null);
});

test('加载更早：只向前扩展且不越过第一条，已在开头时复用原范围', () => {
  const range = { start: 70, end: 120 };
  assert.deepEqual(expandEarlierMessageRange(range, 40), { start: 30, end: 120 });
  assert.deepEqual(expandEarlierMessageRange({ start: 10, end: 120 }, 40), {
    start: 0,
    end: 120,
  });
  assert.equal(expandEarlierMessageRange({ start: 0, end: 120 }, 40).start, 0);
});
