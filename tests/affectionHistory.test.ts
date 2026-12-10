import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage } from '../src/types/index.ts';
import {
  buildAffectionHistory,
  formatAffectionHistory,
  summarizeAffectionHistory,
} from '../src/utils/affectionHistory.ts';

function msg(
  id: string,
  variables: Record<string, string | number> | undefined,
  content = '剧情正文',
  timestamp = 1700000000000
): ChatMessage {
  return { id, role: 'assistant', content, timestamp, ...(variables ? { variables } : {}) };
}

test('没有消息快照时记录为空', () => {
  assert.deepEqual(
    buildAffectionHistory([msg('m1', undefined), msg('m2', {}, '开场')], [{ name: '小林' }]),
    []
  );
});

test('从角色初始好感基线记录每一次变化（含心情-only 变化）', () => {
  const entries = buildAffectionHistory(
    [
      msg('m1', { 小林_好感: 40 }, '第一次互动', 1700000000000),
      msg('m2', { 小林_好感: 45, 小林_心情: '微动' }, '并肩作战', 1700000100000),
      msg('m3', { 小林_好感: 45, 小林_心情: '开心' }, '只是心情变了', 1700000200000),
    ],
    [{ name: '小林', initialAffection: 35, initialMood: '平静' }]
  );

  assert.equal(entries.length, 3);
  assert.deepEqual(
    entries.map((e) => [e.from, e.to, e.delta, e.fromMood, e.mood]),
    [
      [35, 40, 5, '平静', '平静'],
      [40, 45, 5, '平静', '微动'],
      [45, 45, 0, '微动', '开心'],
    ]
  );
  assert.equal(entries[1]?.excerpt, '并肩作战');
  assert.equal(entries[0]?.id, 'm1:小林');
});

test('多角色分别追踪，互不串台', () => {
  const entries = buildAffectionHistory(
    [
      msg('m1', { 小林_好感: 50, 阿珍_好感: 20 }, '两人同场'),
      msg('m2', { 小林_好感: 48, 阿珍_好感: 25 }, '第二次互动'),
    ],
    [
      { name: '小林', initialAffection: 50 },
      { name: '阿珍', initialAffection: 20 },
    ]
  );

  assert.equal(entries.length, 2);
  assert.equal(entries[0]?.characterName, '小林');
  assert.equal(entries[0]?.delta, -2);
  assert.equal(entries[1]?.characterName, '阿珍');
  assert.equal(entries[1]?.delta, 5);
});

test('删消息/回滚式快照变化会自然反映为负向记录', () => {
  const entries = buildAffectionHistory(
    [
      msg('m1', { 小林_好感: 60 }, '升温'),
      msg('m2', { 小林_好感: 55 }, '回落'),
    ],
    [{ name: '小林', initialAffection: 30 }]
  );
  assert.deepEqual(
    entries.map((e) => e.delta),
    [30, -5]
  );
  const summary = summarizeAffectionHistory(entries)[0];
  assert.equal(summary?.net, 25);
  assert.equal(summary?.positiveTotal, 30);
  assert.equal(summary?.negativeTotal, 5);
  assert.equal(summary?.peak, 60);
  assert.equal(summary?.end, 55);
});

test('导出文本包含变化、心情与剧情摘录', () => {
  const entries = buildAffectionHistory(
    [msg('m1', { 小林_好感: 38, 小林_心情: '微动' }, '雨夜递伞', 1700000000000)],
    [{ name: '小林', initialAffection: 35, initialMood: '平静' }]
  );
  const text = formatAffectionHistory(entries);
  assert.match(text, /小林 35 → 38 \(\+3\)/);
  assert.match(text, /心情 平静 → 微动/);
  assert.match(text, /雨夜递伞/);
  assert.equal(formatAffectionHistory([]), '本场还没有好感度变化记录。');
});
