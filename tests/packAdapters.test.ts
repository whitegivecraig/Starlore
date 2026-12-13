import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adaptForeignPackText,
  adaptForeignPayload,
  adaptLorebookJson,
  detectForeignPayload,
} from '../src/utils/packAdapters.ts';
import { parseStarlorePack, summarizeStarlorePack } from '../src/utils/starlorePack.ts';
import { lintModPack } from '../src/utils/packLinter.ts';

/** SillyTavern V2/V3 常见结构：{ spec, data }，卡内嵌 character_book */
const V2_CARD = {
  spec: 'chara_card_v2',
  data: {
    name: '雾都侦探',
    description: '冷静的私家侦探。',
    first_mes: '雨下了整夜，码头的灯还亮着。',
    scenario: '终年多雾的港口城市',
    mes_example: '<START>\n{{char}}：说说你昨晚在哪。',
    character_book: {
      name: '雾都设定集',
      entries: [
        { name: '码头', keys: ['码头', '仓库'], content: '浓雾笼罩着码头。', constant: true },
        { comment: '旧案', keywords: ['旧案'], text: '三年前的悬案。', disable: true },
      ],
    },
    extensions: {
      regex_scripts: [{ scriptName: '去星号', findRegex: '/\\*.*?\\*/g', replaceString: '' }],
    },
  },
};

test('适配层：识别酒馆角色卡、独立 Lorebook 与其它无法识别的数据', () => {
  assert.equal(detectForeignPayload(V2_CARD)?.kind, 'characters');
  assert.equal(
    detectForeignPayload({ name: '海底档案馆', entries: [{ text: '深海。' }] })?.kind,
    'worldbook'
  );
  assert.equal(detectForeignPayload({ foo: 'bar' }), null);
  assert.equal(detectForeignPayload([1, 2, 3]), null);
  assert.equal(adaptForeignPayload({ hello: 'world' }, '坏包'), null);
  assert.equal(adaptForeignPackText('这不是 JSON', '坏包'), null);
});

test('适配层：V2 角色卡（含 character_book / 正则脚本）转成标准 StarlorePack', () => {
  const adapted = adaptForeignPayload(V2_CARD, '外部模组包');
  assert.ok(adapted, '应能适配');

  const { pack, warnings } = adapted;
  assert.equal(pack.format, 'starlorepack');
  assert.equal(pack.characters.length, 1);
  assert.equal(pack.worldbooks.length, 1);
  assert.equal(pack.textRules.length, 1);

  const [character] = pack.characters;
  assert.equal(character.name, '雾都侦探');
  assert.equal(character.firstMessage, '雨下了整夜，码头的灯还亮着。');
  assert.equal(character.worldbookId, pack.worldbooks[0].id);
  assert.match(character.id, /^char-adapt-/);

  const [book] = pack.worldbooks;
  assert.equal(book.name, '雾都设定集');
  assert.equal(book.entries.length, 2);
  // 别名归一：text → content；disable → enabled=false
  assert.equal(book.entries[1].content, '三年前的悬案。');
  assert.equal(book.entries[1].enabled, false);
  assert.equal(book.entries[0].alwaysActive, true);

  // 卡内正则默认不启用，且按 find=>replace 去重
  assert.equal(pack.textRules[0].enabled, false);
  assert.ok(Array.isArray(warnings));

  assert.equal(pack.adaptedFrom?.platform, 'sillytavern');
  assert.ok(pack.adaptedFrom?.note?.includes('酒馆角色卡'));

  // 产物必须能被既有解析 / 摘要 / lint 链路直接接受
  const parsed = parseStarlorePack(JSON.stringify(pack));
  assert.ok(parsed, '适配产物应能被 parseStarlorePack 接受');
  assert.equal(parsed.pack.characters[0].name, '雾都侦探');
  const summary = summarizeStarlorePack(parsed);
  assert.equal(summary.adaptedFrom?.platform, 'sillytavern');
  assert.equal(summary.worldbooks, 1);

  const issues = lintModPack({ character, worldbook: book });
  assert.ok(Array.isArray(issues));
});

test('适配层：独立 Lorebook（entries 为对象映射、字段别名）转成世界书', () => {
  const lorebook = {
    name: '海底档案馆',
    entries: {
      a: { triggers: ['档案'], body: '深海档案。' },
      b: { key: ['门'], desc: '青铜门', content: '门上刻着潮声。', enabled: false },
    },
  };

  const direct = adaptLorebookJson(lorebook, '兜底名', []);
  assert.ok(direct);
  assert.equal(direct.name, '海底档案馆');
  assert.equal(direct.entries.length, 2);
  assert.equal(direct.entries[0].keywords.join(','), '档案');
  assert.equal(direct.entries[0].content, '深海档案。');
  assert.equal(direct.entries[1].title, '青铜门');

  const adapted = adaptForeignPayload(lorebook, '海底档案馆');
  assert.ok(adapted);
  assert.equal(adapted.pack.characters.length, 0);
  assert.equal(adapted.pack.worldbooks.length, 1);
  assert.equal(adapted.pack.worldbooks[0].name, '海底档案馆');
  assert.equal(adapted.pack.worldbooks[0].entries.length, 2);
  assert.equal(adapted.pack.adaptedFrom?.note, 'Lorebook 世界书');
});

test('适配层：V1 平铺角色卡与多卡数组都能装进同一个包', () => {
  const v1 = { name: '旅者', description: '四处为家的旅人。', first_mes: '你好，旅人。' };
  const single = adaptForeignPayload(v1, '单卡');
  assert.ok(single);
  assert.equal(single.pack.characters[0].name, '旅者');

  const many = adaptForeignPayload([v1, { ...v1, name: '旅者二号' }], '多卡');
  assert.ok(many);
  assert.equal(many.pack.characters.length, 2);
  assert.equal(new Set(many.pack.characters.map((c) => c.id)).size, 2);
});

test('适配层：文本入口能吃下 JSON 字符串（远程下载场景）', () => {
  const adapted = adaptForeignPackText(JSON.stringify(V2_CARD), '远程卡');
  assert.ok(adapted);
  assert.equal(adapted.pack.characters.length, 1);
  assert.equal(adapted.pack.worldbooks.length, 1);
});
