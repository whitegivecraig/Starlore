import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PREFETCH_ORDER,
  rankPrefetchKeys,
  type PrefetchHabits,
} from '../src/utils/prefetchHabits.ts';

test('rankPrefetchKeys: 无历史记录时保持默认预热顺序', () => {
  assert.deepEqual(rankPrefetchKeys({}), [...DEFAULT_PREFETCH_ORDER]);
});

test('rankPrefetchKeys: 优先预热用户高频与近期打开的面板', () => {
  const now = 10_000_000_000;
  const habits: PrefetchHabits = {
    agent: { count: 12, lastUsedAt: now - 60_000 },
    room: { count: 5, lastUsedAt: now - 120_000 },
    sessions: { count: 1, lastUsedAt: now - 30 * 24 * 60 * 60 * 1000 },
  };
  const ranked = rankPrefetchKeys(habits, DEFAULT_PREFETCH_ORDER, now);
  assert.equal(ranked[0], 'agent');
  assert.equal(ranked[1], 'room');
  assert.equal(ranked[2], 'sessions');
  // 未打开过的项目保持默认相对顺序排在后面
  assert.equal(ranked[3], 'moreMenu');
});

test('rankPrefetchKeys: 近期使用可反超同频次的陈旧习惯', () => {
  const now = 10_000_000_000;
  const habits: PrefetchHabits = {
    room: { count: 3, lastUsedAt: now - 20 * 24 * 60 * 60 * 1000 },
    characters: { count: 3, lastUsedAt: now - 10_000 },
  };
  const ranked = rankPrefetchKeys(habits, DEFAULT_PREFETCH_ORDER, now);
  assert.equal(ranked[0], 'characters');
  assert.equal(ranked[1], 'room');
});
