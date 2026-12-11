import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWorldStatePatchPrompt,
  hasWorldStatePatch,
  parseWorldStatePatch,
} from '../src/utils/worldEvolve.ts';
import { applyWorldStatePatch, normalizeWorldLedger } from '../src/utils/worldState.ts';
import type { WorldLedger } from '../src/types/index.ts';

const CAST = [
  { id: 'char-lin', name: '林晚' },
  { id: 'char-chen', name: '陈默' },
];

test('worldEvolve: 提示词带上当前账本、可登记角色名与最近剧情', () => {
  const ledger: WorldLedger = {
    timeLabel: '黄昏',
    location: '旧城区天台',
    weather: '阴',
    presentCharacterIds: ['char-lin'],
  };
  const prompt = buildWorldStatePatchPrompt({
    ledger,
    recentMessages: [
      { role: 'assistant', content: '雨点砸在铁皮上。', speakerName: '林晚' },
      { role: 'user', content: '我推开天台的门。', personaName: '旅人' },
      { role: 'assistant', content: '她退后一步。', kind: 'directive' },
    ],
    cast: CAST,
  });

  assert.match(prompt, /【世界账本 · 增量更新】/);
  assert.match(prompt, /旧城区天台/);
  assert.match(prompt, /在场：林晚/);
  assert.match(prompt, /可登记的在场角色】林晚、陈默/);
  assert.match(prompt, /林晚：雨点砸在铁皮上。/);
  assert.match(prompt, /旅人：我推开天台的门。/);
  assert.match(prompt, /【导演指令】她退后一步。/);
  assert.match(prompt, /只输出一个 JSON 对象/);
});

test('worldEvolve: 解析带代码围栏与前后说明的 JSON 增量', () => {
  const raw = [
    '好的，这是本轮变化：',
    '```json',
    JSON.stringify({
      timeLabel: ' 深夜 ',
      weather: '暴雨',
      location: '旧城区天台',
      presentCharacters: ['林晚', '陈默'],
    }),
    '```',
    '以上。',
  ].join('\n');

  const patch = parseWorldStatePatch(raw, CAST);
  assert.equal(patch.timeLabel, '深夜');
  assert.equal(patch.weather, '暴雨');
  assert.equal(patch.location, '旧城区天台');
  assert.deepEqual(patch.presentCharacterIds, ['char-lin', 'char-chen']);
});

test('worldEvolve: 在场角色按名字映射 id，未知名字丢弃并支持直接写 id', () => {
  const patch = parseWorldStatePatch(
    '{"presentCharacters":["林晚","路人甲","char-chen","  "]}',
    CAST
  );
  assert.deepEqual(patch.presentCharacterIds, ['char-lin', 'char-chen']);
});

test('worldEvolve: 物品归属支持角色名与 player，脏数据被丢弃', () => {
  const patch = parseWorldStatePatch(
    '{"inventory":{"林晚":["染血的信","",42],"player":"旧钥匙","路人甲":["不该出现"],"__proto__":["污染"]},' +
      '"flags":{"追兵已到":true,"追踪计数":3,"无效值":{"nested":1},"空值":""}}',
    CAST
  );

  assert.deepEqual(patch.inventory, {
    'char-lin': ['染血的信', '42'],
    player: ['旧钥匙'],
  });
  assert.deepEqual(patch.flags, { 追兵已到: true, 追踪计数: 3 });
  assert.equal(Object.prototype.hasOwnProperty.call(patch.inventory, '__proto__'), false);
});

test('worldEvolve: 非法输入与空变化都收敛为空补丁', () => {
  assert.deepEqual(parseWorldStatePatch('完全没有 JSON'), {});
  assert.deepEqual(parseWorldStatePatch('{"timeLabel":"   "}'), {});
  assert.deepEqual(parseWorldStatePatch('{"location": 42}'), {});
  assert.deepEqual(
    parseWorldStatePatch('{"presentCharacters":["不存在的人"],"inventory":{"不存在的人":["x"]}}', CAST),
    {}
  );
  assert.deepEqual(parseWorldStatePatch('{}', CAST), {});
  assert.deepEqual(parseWorldStatePatch(undefined as unknown as string), {});
});

test('worldEvolve: hasWorldStatePatch 只认真正有内容的补丁', () => {
  assert.equal(hasWorldStatePatch(null), false);
  assert.equal(hasWorldStatePatch({}), false);
  assert.equal(hasWorldStatePatch({ presentCharacterIds: [] }), false);
  assert.equal(hasWorldStatePatch({ flags: {} }), false);
  assert.equal(hasWorldStatePatch({ weather: '雨' }), true);
  assert.equal(hasWorldStatePatch({ flags: { a: 1 } }), true);
});

test('worldEvolve: 演化补丁合并时允许在场角色离场（replacePresent）', () => {
  const base = normalizeWorldLedger({
    timeLabel: '黄昏',
    location: '天台',
    presentCharacterIds: ['char-lin', 'char-chen'],
    flags: { 已锁门: true },
    inventory: { player: ['旧钥匙'] },
  });

  const patch = parseWorldStatePatch(
    JSON.stringify({
      timeLabel: '深夜',
      presentCharacters: ['林晚'],
      inventory: { 林晚: ['染血的信'] },
      flags: { 追兵已到: true },
    }),
    CAST
  );

  const merged = applyWorldStatePatch(base, patch, { replacePresent: true });
  assert.deepEqual(merged.presentCharacterIds, ['char-lin']);
  assert.equal(merged.timeLabel, '深夜');
  assert.equal(merged.location, '天台');
  assert.deepEqual(merged.flags, { 已锁门: true, 追兵已到: true });
  assert.deepEqual(merged.inventory, { player: ['旧钥匙'], 'char-lin': ['染血的信'] });

  // 默认仍是并集：不传 replacePresent 时陈默不会被移除
  const union = applyWorldStatePatch(base, patch);
  assert.deepEqual(union.presentCharacterIds, ['char-lin', 'char-chen']);
});
