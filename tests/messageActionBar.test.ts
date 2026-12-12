import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTION_BAR_ITEMS,
  DEFAULT_ACTION_ORDER,
  moveActionItem,
  moveActionToIndex,
  normalizeActionPrefs,
  resolveVisibleActions,
  toggleActionHidden,
  type MessageActionId,
} from '../src/utils/messageActionBar.ts';
import {
  REPLY_SUGGEST_COUNT,
  REPLY_SUGGEST_MAX_CHARS,
  buildReplySuggestPrompt,
  fallbackReplySuggestions,
  parseReplySuggestions,
} from '../src/utils/replySuggest.ts';
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';

test('默认操作条顺序与旧版硬编码顺序一致', () => {
  assert.deepEqual(DEFAULT_ACTION_ORDER, [
    'swipe',
    'regenerate',
    'continue',
    'replySuggest',
    'speak',
    'image',
    'visibility',
    'edit',
    'copy',
    'branch',
    'delete',
  ]);
  // 每个操作都要有中文名称，设置面板直接用它渲染
  for (const item of ACTION_BAR_ITEMS) {
    assert.ok(item.label.trim().length > 0, `${item.id} 缺少名称`);
  }
  assert.equal(new Set(DEFAULT_ACTION_ORDER).size, DEFAULT_ACTION_ORDER.length);
  assert.equal(ACTION_BAR_ITEMS.length, DEFAULT_ACTION_ORDER.length);
});

test('存档缺字段 / 脏数据回落到默认顺序', () => {
  assert.deepEqual(normalizeActionPrefs(undefined), {
    order: DEFAULT_ACTION_ORDER,
    hidden: [],
  });
  assert.deepEqual(normalizeActionPrefs('broken'), {
    order: DEFAULT_ACTION_ORDER,
    hidden: [],
  });
  assert.deepEqual(normalizeActionPrefs({ order: 'copy', hidden: 42 }), {
    order: DEFAULT_ACTION_ORDER,
    hidden: [],
  });
});

test('自定义顺序保留已知项、丢弃未知项、补齐缺失项', () => {
  const prefs = normalizeActionPrefs({
    order: ['copy', 'copy', 'not-an-action', 7, 'edit'],
    hidden: ['speak', 'speak', 'bogus'],
  });
  assert.deepEqual(prefs.order.slice(0, 2), ['copy', 'edit']);
  assert.equal(prefs.order.length, DEFAULT_ACTION_ORDER.length);
  assert.equal(new Set(prefs.order).size, DEFAULT_ACTION_ORDER.length);
  assert.deepEqual(prefs.hidden, ['speak']);
});

test('隐藏项不出现在渲染列表里，顺序按偏好生效', () => {
  const visible = resolveVisibleActions({
    order: ['branch', 'copy', ...DEFAULT_ACTION_ORDER],
    hidden: ['branch'],
  });
  assert.equal(visible[0], 'copy');
  assert.equal(visible.includes('branch' as MessageActionId), false);
  assert.equal(visible.length, DEFAULT_ACTION_ORDER.length - 1);

  // 全部隐藏是合法偏好：操作条留空，设置里随时能勾回来
  assert.deepEqual(
    resolveVisibleActions({ order: DEFAULT_ACTION_ORDER, hidden: DEFAULT_ACTION_ORDER }),
    []
  );
});

test('勾选显隐与上下移动的纯函数行为', () => {
  assert.deepEqual(toggleActionHidden([], 'speak'), ['speak']);
  assert.deepEqual(toggleActionHidden(['speak'], 'speak'), []);

  const moved = moveActionItem(DEFAULT_ACTION_ORDER, 'copy', -1);
  assert.equal(moved.indexOf('copy'), DEFAULT_ACTION_ORDER.indexOf('copy') - 1);
  assert.equal(moved.length, DEFAULT_ACTION_ORDER.length);

  // 越界或未知项不产生新数组，避免无意义重渲染
  assert.equal(moveActionItem(DEFAULT_ACTION_ORDER, 'swipe', -1), DEFAULT_ACTION_ORDER);
  assert.equal(moveActionItem(DEFAULT_ACTION_ORDER, 'delete', 1), DEFAULT_ACTION_ORDER);
  assert.equal(moveActionItem(DEFAULT_ACTION_ORDER, 'nope' as MessageActionId, 1), DEFAULT_ACTION_ORDER);
});

test('拖拽排序：移动到目标下标 / 夹取边界 / 原位不动', () => {
  const last = DEFAULT_ACTION_ORDER[DEFAULT_ACTION_ORDER.length - 1];
  const toTop = moveActionToIndex(DEFAULT_ACTION_ORDER, last, 0);
  assert.equal(toTop[0], last);
  assert.equal(toTop.length, DEFAULT_ACTION_ORDER.length);

  const toMiddle = moveActionToIndex(DEFAULT_ACTION_ORDER, 'delete', 2);
  assert.equal(toMiddle[2], 'delete');

  // 超界夹到两端
  assert.equal(moveActionToIndex(DEFAULT_ACTION_ORDER, 'delete', 999)[DEFAULT_ACTION_ORDER.length - 1], 'delete');
  assert.equal(moveActionToIndex(DEFAULT_ACTION_ORDER, 'delete', -5)[0], 'delete');

  // 位置没变 / 未知 id 都返回原数组，避免无意义提交
  assert.equal(moveActionToIndex(DEFAULT_ACTION_ORDER, 'delete', DEFAULT_ACTION_ORDER.length - 1), DEFAULT_ACTION_ORDER);
  assert.equal(moveActionToIndex(DEFAULT_ACTION_ORDER, 'nope' as MessageActionId, 0), DEFAULT_ACTION_ORDER);
});

test('持久化状态收敛操作条偏好', () => {
  const legacy = normalizePersistedState({});
  assert.deepEqual(legacy.actionBarPrefs, { order: DEFAULT_ACTION_ORDER, hidden: [] });

  const dirty = normalizePersistedState({
    actionBarPrefs: { order: ['copy', 'nope'], hidden: ['speak', 'nope'] } as never,
  });
  assert.equal(dirty.actionBarPrefs?.order[0], 'copy');
  assert.equal(dirty.actionBarPrefs?.order.length, DEFAULT_ACTION_ORDER.length);
  assert.deepEqual(dirty.actionBarPrefs?.hidden, ['speak']);
});

test('接话候选解析：去掉编号 / 引号 / 代码围栏并去重', () => {
  const raw = [
    '```',
    '1. “我轻轻敲门。”',
    '2) *后退半步，观察他的表情*',
    '- 低声问：“你还好吗？”',
    '1. “我轻轻敲门。”',
    '```',
  ].join('\n');
  const items = parseReplySuggestions(raw);
  assert.deepEqual(items, ['我轻轻敲门。', '*后退半步，观察他的表情*', '低声问：“你还好吗？”']);
});

test('接话候选解析：限条数、限长度、空输入返回空数组', () => {
  assert.deepEqual(parseReplySuggestions(''), []);
  assert.deepEqual(parseReplySuggestions('   \n\n'), []);

  const many = ['选项1：A 方案', '选项2：B 方案', '选项3：C 方案', '选项4：D 方案'].join('\n');
  const limited = parseReplySuggestions(many);
  assert.equal(limited.length, REPLY_SUGGEST_COUNT);
  assert.deepEqual(limited, ['A 方案', 'B 方案', 'C 方案']);

  const long = '字'.repeat(REPLY_SUGGEST_MAX_CHARS + 20);
  const [clamped] = parseReplySuggestions(long);
  assert.equal(Array.from(clamped).length, REPLY_SUGGEST_MAX_CHARS + 1);
  assert.ok(clamped.endsWith('…'));
});

test('接话提示词带上玩家身份、角色名、最近一句与条数', () => {
  const prompt = buildReplySuggestPrompt({
    personaName: '旅人',
    characterName: '林晚',
    messages: [
      { id: 'm1', role: 'assistant', content: '她把伞往你这边偏了偏。', timestamp: 1 },
      { id: 'm2', role: 'user', content: '谢谢。', timestamp: 2 },
    ],
  });
  assert.ok(prompt.includes('旅人'));
  assert.ok(prompt.includes('林晚'));
  assert.ok(prompt.includes('她把伞往你这边偏了偏。'));
  assert.ok(prompt.includes('谢谢。'));
  assert.ok(prompt.includes(String(REPLY_SUGGEST_COUNT)));
  // 只产出候选，不允许模型替玩家直接推进后续剧情
  assert.ok(prompt.includes('不要替玩家'));
});

test('离线演示接话给三条可直接发送的候选', () => {
  const items = fallbackReplySuggestions('林晚');
  assert.equal(items.length, REPLY_SUGGEST_COUNT);
  assert.ok(items.some((s) => s.includes('林晚')));
  for (const s of items) assert.ok(s.trim().length > 0);
});
