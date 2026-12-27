import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILTIN_MACROS,
  createMacroRegistry,
  createReplyDirectiveRegistry,
  defaultMacroRegistry,
  defaultReplyDirectiveRegistry,
  deriveStreamingPrefixRe,
  registerMacro,
  registerReplyDirective,
  type VariableMap,
} from '../src/utils/macroRegistry.ts';
import {
  extractVariableUpdates,
  replaceMacros,
  stripStreamingVariableTags,
} from '../src/utils/macroEngine.ts';
import { finalizeTurnReply } from '../src/components/chat/turnPipeline.ts';

function makeEvalCtx(overrides: Partial<{ charName: string; userName: string; variables: VariableMap }> = {}) {
  return {
    charName: overrides.charName ?? '林晚',
    userName: overrides.userName ?? '旅人',
    variables: overrides.variables ?? {},
    now: new Date('2026-12-27T09:30:00'),
  };
}

// ── MacroDef 注册、别名与生命周期 ───────────────────────────────────────────

test('macroRegistry: 支持自定义 MacroDef 注册、别名、参数与取消注册', () => {
  const reg = createMacroRegistry(BUILTIN_MACROS);
  const off = reg.register({
    name: 'greet',
    aliases: ['hi', 'hello'],
    eval: (body, ctx) => `你好，${body.trim() || ctx.userName}`,
  });

  const ctx = makeEvalCtx({ userName: '阿澈' });
  assert.equal(reg.replace('{{greet}}', ctx), '你好，阿澈');
  assert.equal(reg.replace('{{greet::艾琳}}', ctx), '你好，艾琳');
  assert.equal(reg.replace('{{hi:旅人}}', ctx), '你好，旅人');
  assert.equal(reg.replace('{{HELLO::世界}}', ctx), '你好，世界');
  // 前缀相似但非已注册宏名时原样保留
  assert.equal(reg.replace('{{greet_other}}', ctx), '{{greet_other}}');

  // 取消注册后恢复原样
  off();
  assert.equal(reg.replace('{{greet::艾琳}}', ctx), '{{greet::艾琳}}');
  assert.equal(reg.replace('{{hi:旅人}}', ctx), '{{hi:旅人}}');
});

test('macroRegistry: 全局 registerMacro 立即作用于 replaceMacros 与流式隐藏', () => {
  const off = registerMacro({
    name: 'secretvar',
    aliases: ['svar'],
    argSyntax: 'doubleColon',
    streamingHide: true,
    eval: (body, ctx) => {
      const idx = body.indexOf('::');
      if (idx > 0) ctx.variables[body.slice(0, idx).trim()] = body.slice(idx + 2).trim();
      return '';
    },
  });

  try {
    const vars: VariableMap = {};
    assert.equal(
      replaceMacros('前{{secretvar::code::42}}后{{getvar::code}}', {
        charName: '甲',
        userName: '乙',
        mutableVars: vars,
      }),
      '前后42'
    );
    assert.equal(vars.code, '42');
    // 新增 streamingHide 宏自动获得流式隐藏（含别名与未闭合尾部）
    assert.equal(stripStreamingVariableTags('正文{{secretvar::code::42}}继续'), '正文继续');
    assert.equal(stripStreamingVariableTags('正文{{svar::code::4'), '正文');
  } finally {
    off();
  }
  assert.equal(defaultMacroRegistry.get('secretvar'), undefined);
});

test('macroRegistry: 内置宏大小写、{{setvar}}{{getvar}} 单遍顺序与嵌套无参宏', () => {
  const vars: VariableMap = { hp: 5 };
  const out = replaceMacros(
    '{{// 忽略}}{{CHAR}}{{char}}对{{user}}说：' +
      '{{setvar::hp::10}}{{getvar::hp}}/{{addvar::hp::4}}{{getvar::hp}}/' +
      '{{incvar::hp}}/{{decvar::hp}}/' +
      '{{setvar::label::来自{{user}}}}{{getvar::label}}',
    { charName: '白苏苏', userName: '旅人', mutableVars: vars }
  );
  assert.equal(out, '{{CHAR}}白苏苏对旅人说：10/14/15/14/来自旅人');
  assert.equal(vars.hp, 14);
  assert.equal(vars.label, '来自旅人');

  // random 别名 pick 支持 :: 与逗号分隔
  const picked = replaceMacros('{{pick::甲::甲}} / {{random:乙,乙}}', {
    charName: 'a',
    userName: 'b',
  });
  assert.equal(picked, '甲 / 乙');

  // 骰子宏支持 : / :: / 空格
  for (const expr of ['{{roll:1d6}}', '{{roll::1d6}}', '{{roll 1d6}}']) {
    const n = Number(replaceMacros(expr, { charName: 'a', userName: 'b' }));
    assert.ok(Number.isInteger(n) && n >= 1 && n <= 6, expr);
  }
});

// ── ReplyDirective 单一数据源（流式隐藏 + 结算剥离） ────────────────────────

test('replyDirective: 新增 <MyTag>...</MyTag> 只需 1 处注册即可获得流式隐藏与结算剥离', () => {
  const off = registerReplyDirective<string>({
    id: 'my-tag',
    pattern: /<MyTag>([\s\S]*?)<\/MyTag>/gi,
    parse: (m) => m[1].trim(),
  });

  try {
    // 1) 流式隐藏：完整标签与未闭合尾部均被自动隐藏（无需手写 streamingPrefixRe）
    assert.equal(stripStreamingVariableTags('她笑了。<MyTag>内部状态</MyTag>'), '她笑了。');
    assert.equal(stripStreamingVariableTags('她笑了。<MyTag>内部状态'), '她笑了。');
    assert.equal(stripStreamingVariableTags('她笑了。<MyTag'), '她笑了。');
    assert.equal(
      stripStreamingVariableTags('她笑了。<MyTag>a</MyTag>继续<MyTag>半截'),
      '她笑了。继续'
    );
    // 不同标签前缀不误伤
    assert.equal(stripStreamingVariableTags('看<MyTagName>x'), '看<MyTagName>x');

    // 2) 结算剥离 + 结构化结果提取
    const settled = finalizeTurnReply({
      raw: '她笑了。<MyTag>隐藏动作</MyTag>\n<MyTag>情绪:开心</MyTag>',
    });
    assert.equal(settled.cleanText, '她笑了。');
    assert.equal(settled.textChanged, true);
    assert.deepEqual(settled.directives, {
      'my-tag': ['隐藏动作', '情绪:开心'],
    });
  } finally {
    off();
  }
  assert.equal(defaultReplyDirectiveRegistry.get('my-tag'), undefined);
});

test('replyDirective: deriveStreamingPrefixRe 与局部注册表隔离 / 优先级覆盖', () => {
  assert.ok(deriveStreamingPrefixRe(/<Note>([\s\S]*?)<\/Note>/gi));
  assert.equal(deriveStreamingPrefixRe(/【备注：([^】]+)】/g), null);

  const local = createReplyDirectiveRegistry();
  local.register({
    id: 'stage',
    pattern: /\[舞台:([^\]]+)\]/g,
    streamingPrefixRe: /\[舞台[^\]]*$/,
    parse: (m) => m[1].trim(),
  });

  assert.equal(stripStreamingVariableTags('台词[舞台:灯光暗下]', local), '台词');
  assert.equal(stripStreamingVariableTags('台词[舞台:灯光', local), '台词');

  const settled = finalizeTurnReply({
    raw: '台词[舞台:灯光暗下]',
    directiveRegistry: local,
  });
  assert.equal(settled.cleanText, '台词');
  assert.deepEqual(settled.directives, { stage: ['灯光暗下'] });
});

// ── 现有 MVU 与宏边界回归 ───────────────────────────────────────────────────

test('macroEngine: extractVariableUpdates 保持 MVU 更新、空块剥离与非法键保留语义', () => {
  const updated = extractVariableUpdates(
    [
      '她合上账本。',
      '<UpdateVariable>',
      "_.set('信任', 4)",
      "_.add('好感', 2)",
      '心情 = 警惕',
      '</UpdateVariable>',
      '{{setvar::金币::10}}{{addvar::金币::5}}{{incvar::回合}}{{decvar::耐力}}',
    ].join('\n'),
    { 好感: 3, 耐力: 5 }
  );
  assert.equal(updated.changed, true);
  assert.equal(updated.cleanedText, '她合上账本。');
  assert.deepEqual(updated.variables, {
    好感: 5,
    信任: 4,
    心情: '警惕',
    金币: 15,
    回合: 1,
    耐力: 4,
  });

  // 空 UpdateVariable 块：剥离标签，但 changed 为 false
  const emptyBlock = extractVariableUpdates('正文<UpdateVariable>  // 仅注释  </UpdateVariable>', {
    a: 1,
  });
  assert.equal(emptyBlock.cleanedText, '正文');
  assert.equal(emptyBlock.changed, false);
  assert.deepEqual(emptyBlock.variables, { a: 1 });

  // key 含冒号的 setvar 保持与原正则一致：不消费、不剥离
  const badKey = extractVariableUpdates('前{{setvar::bad:key::1}}后', {});
  assert.equal(badKey.changed, false);
  assert.equal(badKey.cleanedText, '前{{setvar::bad:key::1}}后');

  // 流式隐藏兼容 <UpdateVariable> 与变量宏
  assert.equal(
    stripStreamingVariableTags('正文<UpdateVariable>\n好感 += 1'),
    '正文'
  );
  assert.equal(stripStreamingVariableTags('正文{{setvar::a::1}}'), '正文');
  assert.equal(stripStreamingVariableTags('正文{{decvar::hp'), '正文');
});
