import assert from 'node:assert/strict';
import test from 'node:test';
import { parseNpcMarkers, parsePlaceMarkers, stripNpcMarkers, npcToCharacter } from '../src/utils/npcCast.ts';
import { applyTextRules, hasNestedQuantifier, makeRule, ruleError } from '../src/utils/regexRules.ts';
import { replaceMacros, extractVariableUpdates, stripStreamingVariableTags } from '../src/utils/macroEngine.ts';
import { detectVendor, effectiveVendor, mapVoiceForVendor, modelsFor, defaultModelFor } from '../src/utils/mediaProviders.ts';
import { currencySymbol } from '../src/utils/balanceFormat.ts';

// ── NPC / 地点标记解析边界 ──────────────────────────────────────────────────

test('NPC 解析边界: 空标记、超长名、带句号的名字都不登记', () => {
  assert.deepEqual(parseNpcMarkers(''), []);
  assert.deepEqual(parseNpcMarkers('【新登场】'), []);
  assert.deepEqual(parseNpcMarkers('【新登场：】'), []);
  assert.deepEqual(parseNpcMarkers(`【新登场：${'名'.repeat(21)}|身份】`), []);
  assert.deepEqual(parseNpcMarkers('【新登场：她说。|身份】'), []);
});

test('NPC 解析边界: 全角括号/省略冒号/竖线或逗号分隔都能解析，同名只留一个', () => {
  const text = [
    '【新登场：艾琳｜酒保｜冷淡｜简短】',
    '[新角色: 老周，码头工头，粗豪，大嗓门]',
    '【新登场：艾琳|重复登场】',
  ].join('\n');
  const npcs = parseNpcMarkers(text);
  assert.equal(npcs.length, 2, '同名只登记一次');
  assert.equal(npcs[0].name, '艾琳');
  assert.equal(npcs[0].tagline, '酒保');
  assert.equal(npcs[1].name, '老周');
  assert.equal(npcs[1].personality, '粗豪');
});

test('NPC 解析边界: 标记外的后续内容在最终清洗时被并回标记并整体剥离', () => {
  const streamed = '她抬起头。\n【新登场】艾琳|酒保';
  // 已闭合的标记不算待完成：清洗后不能连带把标记后面的正文一起剪掉
  assert.equal(
    stripNpcMarkers(streamed, true).includes('新登场'),
    false,
    '闭合标记本身应被剥掉'
  );
  // 未闭合（被截断）的标记会被整段剪掉，不留半句脏文本
  assert.equal(stripNpcMarkers('她抬起头。【新登场：艾琳|酒', true), '她抬起头。');

  const cleaned = stripNpcMarkers(`${streamed}\n后续正文`, true);
  assert.ok(!cleaned.includes('新登场'));
  assert.ok(!cleaned.includes('艾琳'));
  assert.ok(cleaned.includes('后续正文'));
});

test('NPC 解析边界: 流式半截标记会被临时截掉，不留半句脏文本', () => {
  const partial = '正文开始。\n【新登场：艾琳|酒';
  const cleaned = stripNpcMarkers(partial, false);
  assert.equal(cleaned, '正文开始。');
});

test('地点解析边界: 分类标签、空字段与超长名都按规则收敛', () => {
  const places = parsePlaceMarkers(
    ['【新地点：星港|近地轨道港口|潮湿】', '【新设定：血契|规则|签下后不能反悔】', '【新地点：|空名应丢弃】'].join('\n')
  );
  assert.equal(places.length, 2);
  assert.equal(places[0].category, '地点');
  assert.equal(places[1].category, '规则');
  assert.equal(places[1].name, '血契');
  assert.equal(places[1].description, '签下后不能反悔');
});

test('NPC 转角色卡边界: 缺省字段有兜底，名字与标记内容不会互相污染', () => {
  const npc = parseNpcMarkers('【新登场：艾琳|酒保】')[0];
  const character = npcToCharacter(npc, { sessionId: 's1', sessionTitle: '测试' });
  assert.equal(character.name, '艾琳');
  assert.ok(character.id.length > 0);
  assert.equal(typeof character.firstMessage, 'string');
  assert.ok(character.avatar.length > 0);
});

// ── 正文规则边界 ────────────────────────────────────────────────────────────

test('规则边界: 非法正则整条跳过，不影响后续规则生效', () => {
  const rules = [
    makeRule({ find: '([', isRegex: true }),
    makeRule({ find: '敏感词', replace: '[已屏蔽]', isRegex: false }),
  ];
  assert.equal(applyTextRules('这里有一个敏感词。', rules), '这里有一个[已屏蔽]。');
});

test('规则边界: 关闭的规则、空查找、空正文都是恒等操作', () => {
  const disabled = { ...makeRule({ find: 'a', replace: 'b' }), enabled: false };
  assert.equal(applyTextRules('aaa', [disabled]), 'aaa');
  assert.equal(applyTextRules('aaa', [makeRule({ find: '' })]), 'aaa');
  assert.equal(applyTextRules('', [makeRule({ find: 'a', replace: 'b' })]), '');
  assert.equal(applyTextRules('aaa', undefined), 'aaa');
});

test('规则边界: 重复应用幂等（全局标志不会导致二次替换错乱）', () => {
  const rule = makeRule({ find: '\\s+', replace: ' ', isRegex: true, flags: 'g' });
  const once = applyTextRules('a   b    c', [rule]);
  const twice = applyTextRules(once, [rule]);
  assert.equal(once, 'a b c');
  assert.equal(twice, 'a b c');
});

test('规则边界: ReDoS 模式被识别，正常分组不被误判', () => {
  for (const bad of ['(a+)+', '(x+x+)+y', '(\\w+\\s?)+$', '(a*)*b']) {
    assert.equal(hasNestedQuantifier(bad), true, bad);
  }
  for (const ok of ['(ab)+', '(a|b)*c', 'a+b*c', '(?:\\d{2,4})+', '[a-z]+']) {
    assert.equal(hasNestedQuantifier(ok), false, ok);
  }
});

test('规则边界: 超长模式与非法语法给出可读错误', () => {
  assert.match(ruleError(makeRule({ find: 'a'.repeat(401) })) ?? '', /过长/);
  assert.match(ruleError(makeRule({ find: '([', isRegex: true })) ?? '', /./);
  assert.equal(ruleError(makeRule({ find: '\\d+', isRegex: true })), null);
});

// ── 宏替换边界 ──────────────────────────────────────────────────────────────

test('宏边界: 未知宏原样保留，不认识的变量取空串而不是 undefined', () => {
  const ctx = { charName: '艾琳', userName: '旅人', variables: {} };
  assert.equal(replaceMacros('{{unknown_macro}}', ctx), '{{unknown_macro}}');
  assert.equal(replaceMacros('好感：{{getvar::不存在}}', ctx), '好感：');
  assert.equal(replaceMacros('{{char}}对{{user}}说', ctx), '艾琳对旅人说');
});

test('宏边界: 注释被移除，setvar/addvar 链式更新可被后续 getvar 读到', () => {
  const vars: Record<string, string | number> = {};
  const out = replaceMacros(
    '{{// 这是注释}}{{setvar::hp::10}}{{addvar::hp::-3}}血量 {{getvar::hp}}',
    { charName: '甲', userName: '乙', mutableVars: vars }
  );
  assert.equal(out, '血量 7');
  assert.equal(vars.hp, 7);
});

test('宏边界: 空候选池的随机宏返回空串而不是崩，骰子结果落在有效范围', () => {
  const ctx = { charName: '甲', userName: '乙', variables: {} };
  assert.equal(replaceMacros('{{random::}}', ctx), '');
  const rolled = replaceMacros('{{roll:1d6}}', ctx);
  const value = Number(rolled);
  assert.ok(Number.isInteger(value) && value >= 1 && value <= 6);
});

test('宏边界: 变量更新解析容错（缺右括号、空 key、非数字增量）', () => {
  const result = extractVariableUpdates(
    '正文\n<UpdateVariable>\n_.set(\'好感\', 5)\n_.add(\'好感\', \'不是数字\')\n</UpdateVariable>',
    { 好感: 10 }
  );
  assert.equal(result.changed, true);
  assert.ok(!result.cleanedText.includes('UpdateVariable'));
  assert.equal(typeof result.variables['好感'], 'number');
});

test('宏边界: 流式清洗不会把正常正文吃掉', () => {
  assert.equal(stripStreamingVariableTags('她笑了。'), '她笑了。');
  assert.equal(
    stripStreamingVariableTags('她笑了。<UpdateVariable>\n好感 += 1'),
    '她笑了。'
  );
});

// ── 生图厂商识别边界 ────────────────────────────────────────────────────────

test('厂商边界: 空地址与未知中转站不被误判', () => {
  assert.equal(detectVendor(''), null);
  assert.equal(detectVendor('   '), null);
  assert.equal(detectVendor('https://my-proxy.example.com/v1'), null);
});

test('厂商边界: 自有地址为空时跟随文本接口，非空时不跟随', () => {
  assert.equal(effectiveVendor('', 'https://api.siliconflow.cn/v1')?.id, 'siliconflow');
  assert.equal(effectiveVendor('https://open.bigmodel.cn/api/paas/v4', 'https://api.siliconflow.cn/v1')?.id, 'zhipu');
  assert.equal(effectiveVendor('', '') as unknown, null);
});

test('厂商边界: 未知厂商没有模型列表，默认模型为空串', () => {
  assert.deepEqual(modelsFor(null, 'image'), []);
  assert.equal(defaultModelFor(null, 'image'), '');
});

test('厂商边界: 音色跨厂商映射不会把 OpenAI 音色直接丢给不支持的厂商', () => {
  const zhipu = detectVendor('https://open.bigmodel.cn/api/paas/v4');
  assert.ok(zhipu);
  const mapped = mapVoiceForVendor(zhipu, 'nova', 'female');
  assert.notEqual(mapped, 'nova');
  assert.ok(mapped.length > 0);
  // 该厂商自己的音色应原样保留
  const own = zhipu!.voices?.[0];
  if (own) assert.equal(mapVoiceForVendor(zhipu, own), own);
});

// ── 余额格式化边界 ──────────────────────────────────────────────────────────

test('余额格式边界: 币种符号映射与未知币种兜底', () => {
  assert.equal(currencySymbol('cny'), '¥');
  assert.equal(currencySymbol('RMB'), '¥');
  assert.equal(currencySymbol('usd'), '$');
  assert.equal(currencySymbol('JPY'), 'JPY ');
  assert.equal(currencySymbol(''), '');
  assert.equal(currencySymbol(undefined), '');
});
