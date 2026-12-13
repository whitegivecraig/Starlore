import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PRESET_CHARACTERS,
  PRESET_PERSONAS,
  PRESET_WORLDBOOKS,
} from '../src/data/presets.ts';
import {
  TIDE_CHARACTERS,
  TIDE_PACK,
  TIDE_PLAYER_PERSONA,
  TIDE_PLOT,
  TIDE_WORLDBOOK,
  DIRECTOR,
} from '../src/data/tideBelow/index.ts';
import { summarizeStarlorePack, parseStarlorePack } from '../src/utils/starlorePack.ts';
import { lintModPack } from '../src/utils/packLinter.ts';
import { exportSessionBundleJson, parseImportText } from '../src/utils/importAssets.ts';

/** 《潮汐之下》内置预设：六模块内容完整，且已真正并入全局内置列表 */
test('潮汐之下: 世界书词条完整，分层真相与导演手册齐备', () => {
  assert.equal(TIDE_WORLDBOOK.id, 'wb-tide-below');
  assert.ok(TIDE_WORLDBOOK.entries.length >= 20, '世界书词条应覆盖六模块');
  assert.ok(TIDE_WORLDBOOK.shareMemory, '跑团世界观应开启共享记忆');

  const titles = new Set(TIDE_WORLDBOOK.entries.map((e) => e.title));
  for (const key of [
    '潮汐与潮涌区（常驻）',
    '潮涌等级（常驻）',
    '引潮者与觉醒',
    '盐蚀五期与潮盐',
    '四种引潮表现',
    '中层真相 · 封印失败（条件词条）',
    '深层真相 · 潮汐意识的低语',
    '导演手册 · 三幕大纲',
    '导演手册 · 第一场逐场脚本',
    '导演手册 · 潮涌区随机生成表',
    '导演手册 · 结局分支',
  ]) {
    assert.ok(titles.has(key), `缺少词条：${key}`);
  }

  // 进阶写法齐备：逻辑门 / 世界账本条件 / 深度插入 / 常驻
  const entries = TIDE_WORLDBOOK.entries;
  assert.ok(entries.some((e) => e.logicMode && (e.secondaryKeywords?.length ?? 0) > 0));
  assert.ok(entries.some((e) => (e.worldConditions?.length ?? 0) > 0));
  assert.ok(entries.some((e) => e.position === 'at_depth'));
  assert.ok(entries.some((e) => e.alwaysActive));
});

test('潮汐之下: 导演卡 + 7 张 NPC 卡绑定世界书，无空字段', () => {
  assert.equal(TIDE_CHARACTERS.length, 8);
  assert.ok(TIDE_CHARACTERS[0].id === 'char-tide-director');
  for (const c of TIDE_CHARACTERS) {
    assert.equal(c.worldbookId, TIDE_WORLDBOOK.id, `${c.name} 应绑定潮汐世界书`);
    for (const field of ['tagline', 'personality', 'scenario', 'speakingStyle', 'firstMessage']) {
      assert.ok((c as unknown as Record<string, string>)[field]?.trim(), `${c.name} 缺 ${field}`);
    }
    assert.ok(c.firstMessage.includes('{{user}}'), `${c.name} 的开场白应称呼玩家`);
    assert.ok(c.systemPrompt?.includes('潮汐之下'), `${c.name} 应有导演向系统提示`);
  }
});

test('潮汐之下: 已并入内置预设且 id 无冲突，初始会话不受影响', () => {
  assert.equal(PRESET_WORLDBOOKS.filter((w) => w.id === TIDE_WORLDBOOK.id).length, 1);
  assert.equal(PRESET_CHARACTERS.filter((c) => c.id === TIDE_CHARACTERS[0].id).length, 1);
  assert.equal(PRESET_PERSONAS.filter((p) => p.id === TIDE_PLAYER_PERSONA.id).length, 1);

  const charIds = PRESET_CHARACTERS.map((c) => c.id);
  assert.equal(new Set(charIds).size, charIds.length, '角色 id 不得重复');
  const personaIds = PRESET_PERSONAS.map((p) => p.id);
  assert.equal(new Set(personaIds).size, personaIds.length, '面具 id 不得重复');

  // 内置预设只保留《潮汐之下》一套完整世界观，默认开局即导演 + 玩家面具
  assert.equal(PRESET_WORLDBOOKS.length, 1);
  assert.equal(PRESET_CHARACTERS.length, 8);
  assert.equal(PRESET_PERSONAS.length, 1);
  assert.equal(PRESET_CHARACTERS[0].id, 'char-tide-director');
  assert.equal(PRESET_PERSONAS[0].id, 'persona-tide-awakened');
});

test('潮汐之下: .starlorepack 可解析、摘要正确、静态体检无 error', () => {
  const parsed = parseStarlorePack(JSON.stringify(TIDE_PACK));
  assert.ok(parsed, 'TIDE_PACK 必须能被标准解析器解析');
  const { pack } = parsed!;
  assert.equal(pack.format, 'starlorepack');
  assert.equal(pack.characters.length, 8);
  assert.equal(pack.worldbooks.length, 1);

  const summary = summarizeStarlorePack(parsed!);
  assert.equal(summary.characters, 8);
  assert.equal(summary.mediaRefs, 0);
  assert.equal(summary.hasPlot, true);

  // 包携带的剧情规划应完整且阶段目标齐备
  const packPlot = parsed!.pack.plot;
  assert.ok(packPlot?.enabled);
  assert.ok(packPlot.premise.includes('潮汐'));
  assert.ok(packPlot.rules.includes('{{user}}'));
  assert.ok(packPlot.goals.length >= 7);
  assert.equal(packPlot.trpgPreset, 'custom');
  assert.deepEqual(TIDE_PLOT.goals.map((g) => g.id), [
    'tide-g1',
    'tide-g2',
    'tide-g3',
    'tide-g4',
    'tide-g5',
    'tide-g6',
    'tide-g7',
  ]);

  const issues = lintModPack({
    character: pack.characters[0],
    worldbook: pack.worldbooks[0],
    regexRules: pack.textRules,
  });
  assert.deepEqual(
    issues.filter((i) => i.severity === 'error'),
    [],
    '不应有静态体检错误'
  );

  // 状态栏扩展：只读 + 含 Starlore API
  for (const ext of pack.extensions) {
    assert.equal(ext.mount, 'side-panel');
    assert.ok(ext.permissions.includes('vars:read'));
    assert.equal(ext.permissions.includes('vars:write'), false);
    assert.ok(ext.html.includes('Starlore.'));
  }
});

test('潮汐之下: 初始开团档可被导入器完整读出（含剧情大纲）', () => {
  const bundle = exportSessionBundleJson({
    session: {
      id: 'sess-tide-below-prologue',
      title: '潮汐之下 · 第一场：晚高峰',
      characterId: DIRECTOR.id,
      personaId: TIDE_PLAYER_PERSONA.id,
      worldbookId: TIDE_WORLDBOOK.id,
      castIds: TIDE_CHARACTERS.filter((c) => c.id !== DIRECTOR.id).map((c) => c.id),
      sceneMode: 'multi',
      trackAffection: true,
      plot: TIDE_PLOT,
      messages: [
        { id: 'msg-tide-prologue', role: 'assistant', content: DIRECTOR.firstMessage, timestamp: Date.now() },
      ],
      updatedAt: Date.now(),
    },
    characters: TIDE_CHARACTERS,
    worldbooks: [TIDE_WORLDBOOK],
    personas: [TIDE_PLAYER_PERSONA],
    summaries: [],
  });
  const parsed = parseImportText(bundle, 'tide-below.session.json');
  assert.equal(parsed.stories.length, 1);
  const draft = parsed.stories[0]!;
  assert.equal(draft.title, '潮汐之下 · 第一场：晚高峰');
  assert.ok(draft.messages.length >= 1);
  assert.ok(draft.plot?.enabled);
  assert.ok(draft.plot.goals.length >= 7);
  assert.equal(draft.sourceWorldbookName, TIDE_WORLDBOOK.name);
  assert.equal(draft.sourceCharacterName, DIRECTOR.name);
});
