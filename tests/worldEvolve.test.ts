import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWorldStatePatchPrompt,
  hasWorldStatePatch,
  parseWorldStatePatch,
} from '../src/utils/worldEvolve.ts';
import {
  applyWorldStatePatch,
  MAX_STANCE_CHARS,
  MAX_WORLD_FLAGS,
  normalizeWorldLedger,
} from '../src/utils/worldState.ts';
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

// ── NPC 一行式当前立场（stances）────────────────────────────────────────────

test('worldEvolve: 提示词允许可选输出 stances，并把旧立场压进当前账本摘要', () => {
  const prompt = buildWorldStatePatchPrompt({
    ledger: { presentCharacterIds: ['char-lin'], stances: { 'char-lin': '想留住玩家，但嘴上不肯说' } },
    recentMessages: [{ role: 'assistant', content: '她挡在门口。', speakerName: '林晚' }],
    cast: CAST,
  });
  assert.match(prompt, /"stances"/);
  assert.match(prompt, /15~30 字/);
  assert.match(prompt, /立场：林晚=想留住玩家，但嘴上不肯说/);
  assert.match(prompt, /【最近剧情】/);
});

test('worldEvolve: stances 按在场角色名映射 id，空白值表示清空，未登记角色与原型键丢弃', () => {
  const patch = parseWorldStatePatch(
    '{"stances":{"林晚":"  想留住玩家，但嘴上不肯说  ","陈默":"","路人甲":"不该出现","__proto__":"污染"}}',
    CAST
  );
  assert.deepEqual(patch.stances, {
    'char-lin': '想留住玩家，但嘴上不肯说',
    'char-chen': '',
  });
  assert.equal(Object.prototype.hasOwnProperty.call(patch.stances, '__proto__'), false);
});

test('worldEvolve: stances 数值非法 / 纯标点被丢弃，超长意图按码点限长', () => {
  const patch = parseWorldStatePatch(
    JSON.stringify({
      stances: {
        林晚: 42,
        陈默: '“…”',
        'char-chen': '想'.repeat(MAX_STANCE_CHARS + 30),
      },
    }),
    CAST
  );
  const stances = patch.stances ?? {};
  assert.equal('char-lin' in stances, false);
  // “…” 清洗后为空但原文非空白，不当成删除
  assert.equal(Object.keys(stances).length, 1);
  assert.equal(Array.from(stances['char-chen']).length, MAX_STANCE_CHARS);
});

test('worldEvolve: stances 增量合并 / 显式删除，不修改入参账本', () => {
  const base = normalizeWorldLedger({
    location: '旧城天台',
    stances: { 'char-lin': '旧意图', 'char-chen': '想撤了' },
  });
  const patch = parseWorldStatePatch(
    '{"stances":{"林晚":"","陈默":"追查那封信的作者"}}',
    CAST
  );
  const merged = applyWorldStatePatch(base, patch);
  assert.deepEqual(merged.stances, { 'char-chen': '追查那封信的作者' });
  assert.equal(merged.location, '旧城天台');
  // 入参不被改写
  assert.deepEqual(base.stances, { 'char-lin': '旧意图', 'char-chen': '想撤了' });

  // 全部删掉时直接移除字段，避免存档里留下空对象
  const cleared = applyWorldStatePatch(base, { stances: { 'char-lin': '   ', 'char-chen': '' } });
  assert.equal('stances' in cleared, false);

  // 原型链键不会被写进账本
  const polluted = applyWorldStatePatch(base, {
    stances: JSON.parse('{"__proto__":"污染","constructor":"污染"}') as Record<string, string>,
  });
  assert.deepEqual(polluted.stances, base.stances);
});

test('worldEvolve: hasWorldStatePatch 认 stances（含显式删除），旧账本缺字段不报错', () => {
  assert.equal(hasWorldStatePatch({ stances: { 'char-lin': '想走' } }), true);
  assert.equal(hasWorldStatePatch({ stances: { 'char-lin': '' } }), true);
  assert.equal(hasWorldStatePatch({ stances: {} }), false);

  const legacy = normalizeWorldLedger({ timeLabel: '黄昏' });
  assert.equal('stances' in legacy, false);
  const upgraded = applyWorldStatePatch(legacy, { location: '码头' });
  assert.equal(upgraded.location, '码头');
  assert.equal('stances' in upgraded, false);
});

test('worldEvolve: 过滤一次性对话微动作标记、限制单轮条数与值长，并支持 flagsRemove 与上限淘汰', () => {
  const patch = parseWorldStatePatch(
    JSON.stringify({
      flags: {
        林小满已道歉: true,
        林小满已提议闲聊: true,
        林小满已透露封印异常: true,
        封印状态: '潮汐四十七号封印补完后，读数下降至一半停滞，疑似下方有东西顶住',
        雾港封锁: true,
        潮汐警报: 2,
        多余第四条: true,
      },
      flagsRemove: ['旧过期标记', '__proto__'],
    }),
    CAST
  );
  const keys = Object.keys(patch.flags ?? {});
  assert.deepEqual(keys, ['封印状态', '雾港封锁', '潮汐警报'], '应过滤对话小动作并限制单轮最多 3 条');
  assert.ok(Array.from(String(patch.flags?.封印状态)).length <= 25, '超长标记值应截短');
  assert.deepEqual(patch.flagsRemove, ['旧过期标记']);
  assert.equal(hasWorldStatePatch({ flagsRemove: ['旧过期标记'] }), true);

  // 合并时先删除 flagsRemove，再淘汰超出 MAX_WORLD_FLAGS 的最老条目
  const baseFlags: Record<string, string | number | boolean> = { 旧过期标记: true };
  for (let i = 1; i <= MAX_WORLD_FLAGS; i += 1) {
    baseFlags[`标记${i}`] = i;
  }
  const merged = applyWorldStatePatch(
    normalizeWorldLedger({ flags: baseFlags }),
    patch
  );
  const mergedFlags = merged.flags ?? {};
  assert.equal('旧过期标记' in mergedFlags, false, 'flagsRemove 应从账本删除');
  assert.equal(Object.keys(mergedFlags).length, MAX_WORLD_FLAGS, '合并后总数严格受 MAX_WORLD_FLAGS 约束');
  assert.equal(mergedFlags.雾港封锁, true, '新写入的标记必须保留');

  // 提示词应展示超过 8 条的现存标记，防止模型看不见而重复造近义键
  const prompt = buildWorldStatePatchPrompt({
    ledger: { flags: baseFlags },
    recentMessages: [{ role: 'user', content: '继续观察。' }],
    cast: CAST,
  });
  assert.ok(prompt.includes('标记10=10'), '第 9 条以后的已有标记也应喂给模型防重');
});
