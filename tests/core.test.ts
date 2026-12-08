import assert from 'node:assert/strict';
import test from 'node:test';
import { extractVariableUpdates, replaceMacros } from '../src/utils/macroEngine.ts';
import { retrieveRelevantHistory } from '../src/utils/ragMemory.ts';

test('macroEngine: replaces basic macros and variables', () => {
  const vars: Record<string, string | number> = { hp: 10 };
  const out = replaceMacros(
    '{{char}} 对 {{user}} 微笑。{{// 注释}}HP={{getvar::hp}}{{setvar::mood::开心}}{{incvar::hp}}',
    {
      charName: '林晚',
      userName: '旅人',
      mutableVars: vars,
    }
  );
  assert.equal(out, '林晚 对 旅人 微笑。HP=1011');
  assert.equal(vars.mood, '开心');
  assert.equal(vars.hp, 11);
});

test('macroEngine: extracts UpdateVariable and strips tags', () => {
  const { cleanedText, variables, changed } = extractVariableUpdates(
    '她收起了长剑。\n<UpdateVariable>\n_.set(\'trust\', 5)\n_.add(\'affinity\', 2)\n</UpdateVariable>',
    { affinity: 3 }
  );
  assert.equal(changed, true);
  assert.equal(cleanedText.trim(), '她收起了长剑。');
  assert.equal(variables.trust, 5);
  assert.equal(variables.affinity, 5);
});

test('ragMemory: retrieves relevant omitted history using Chinese bigram BM25', () => {
  const omitted = [
    { role: 'user' as const, content: '今天天气真不错，我们去城东买点热茶吧。' },
    { role: 'assistant' as const, content: '好呀，我把那把刻着银色星辰的青铜钥匙放在书桌抽屉里了。' },
    { role: 'user' as const, content: '晚上吃点清淡的面条就好。' },
  ];
  const query = [{ role: 'user' as const, content: '你还记得青铜钥匙放在哪里了吗？' }];
  const hits = retrieveRelevantHistory(omitted, query, 2);
  assert.ok(hits.length >= 1);
  assert.ok(hits[0].content.includes('青铜钥匙'));
});
