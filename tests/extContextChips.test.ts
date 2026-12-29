import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EXT_CHIP_LABEL_MAX_CHARS,
  EXT_CHIP_MAX_ITEMS,
  EXT_CHIP_VALUE_MAX_CHARS,
  clipExtChipText,
  parseExtContextChips,
} from '../src/utils/extContextChips.ts';

test('parseExtContextChips: 仅提取有效的 ext_ctx:* 键并保留插入顺序', () => {
  const chips = parseExtContextChips({
    艾琳_好感: 52,
    'ext_ctx:行囊': '火折子x2、银两 35 两',
    'ext_ctx:状态': '  轻伤，\n体力  60%  ',
    'ext_ctx:': '无标签',
    'ext_ctx:空值': '   ',
    '__global__:flag': 'x',
  });
  assert.equal(chips.length, 2);
  assert.deepEqual(chips[0], {
    key: 'ext_ctx:行囊',
    label: '行囊',
    value: '火折子x2、银两 35 两',
    summary: '行囊：火折子x2、银两 35 两',
  });
  assert.equal(chips[1].key, 'ext_ctx:状态');
  assert.equal(chips[1].value, '轻伤， 体力 60%');
  assert.equal(chips[1].summary, '状态：轻伤， 体力 60%');
});

test('parseExtContextChips: 空变量表 / 无 ext_ctx 时返回空数组', () => {
  assert.deepEqual(parseExtContextChips(undefined), []);
  assert.deepEqual(parseExtContextChips({}), []);
  assert.deepEqual(parseExtContextChips({ 金币: 10, 'ext_ctx:a': '' }), []);
});

test('parseExtContextChips: 超长值截断为精简摘要，超长标签同步截断', () => {
  const longValue = '一二三四五六七八九十'.repeat(3);
  const chips = parseExtContextChips({
    'ext_ctx:行囊': longValue,
    'ext_ctx:一个特别特别长的扩展模块名称': 42,
  });
  assert.equal(chips[0].summary, `行囊：${longValue.slice(0, EXT_CHIP_VALUE_MAX_CHARS)}…`);
  assert.equal(chips[0].value, longValue);
  const longLabel = '一个特别特别长的扩展模块名称';
  assert.equal(
    chips[1].summary,
    `${longLabel.slice(0, EXT_CHIP_LABEL_MAX_CHARS)}…：42`
  );
});

test('parseExtContextChips: 按码点截断，不劈开 emoji 代理对', () => {
  const value = '🔥'.repeat(EXT_CHIP_VALUE_MAX_CHARS + 3);
  const [chip] = parseExtContextChips({ 'ext_ctx:火种': value });
  assert.equal(chip.summary, `火种：${'🔥'.repeat(EXT_CHIP_VALUE_MAX_CHARS)}…`);
  assert.ok(!chip.summary.includes('\uFFFD'));
});

test('parseExtContextChips: 最多返回 6 条，与提示词注入预算同口径', () => {
  const vars: Record<string, string> = {};
  for (let i = 1; i <= 10; i += 1) vars[`ext_ctx:面板${i}`] = `值${i}`;
  const chips = parseExtContextChips(vars);
  assert.equal(chips.length, EXT_CHIP_MAX_ITEMS);
  assert.equal(chips[0].label, '面板1');
  assert.equal(chips[EXT_CHIP_MAX_ITEMS - 1].label, '面板6');
});

test('clipExtChipText: 空白归一化、恰好在边界不追加省略号、非正上限返回空串', () => {
  assert.equal(clipExtChipText('  a\n b\tc  ', 10), 'a b c');
  assert.equal(clipExtChipText('12345', 5), '12345');
  assert.equal(clipExtChipText('123456', 5), '12345…');
  assert.equal(clipExtChipText('abc', 0), '');
  assert.equal(clipExtChipText('   ', 4), '');
});