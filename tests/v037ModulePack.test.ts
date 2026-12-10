import assert from 'node:assert/strict';
import test from 'node:test';
import type { Character, TrpgRulePreset, Worldbook } from '../src/types/index.ts';
import {
  buildStarlorePack,
  isStarlorePackPayload,
  parseStarlorePack,
  summarizeStarlorePack,
} from '../src/utils/starlorePack.ts';

function makeCharacter(id: string, avatar: string, overrides: Partial<Character> = {}): Character {
  return {
    id,
    name: `角色${id}`,
    avatar,
    tagline: '标签',
    personality: '性格',
    scenario: '场景',
    speakingStyle: '说话风格',
    firstMessage: '开场白',
    exampleDialogue: '示例对白',
    createdAt: 1700000000000,
    ...overrides,
  };
}

const SHARED_DATA_URL = `data:image/png;base64,${'A'.repeat(300)}`;

test('模组包携带 PromptPreset / uiSkinId / trpgPreset 并在解析后原样保留', async () => {
  const ch = makeCharacter('c1', SHARED_DATA_URL);
  const { pack } = await buildStarlorePack({
    name: '  完整模组  ',
    description: ' 带预设 ',
    characters: [ch],
    trpgPreset: 'coc7' as TrpgRulePreset,
    uiSkinId: 'parchment',
    promptBlocks: [{ id: 'b1', kind: 'system', content: '你是管家' } as never],
    promptPresetName: '我的预设',
  });

  assert.equal(pack.name, '完整模组');
  assert.equal(pack.description, '带预设');
  assert.equal(pack.trpgPreset, 'coc7');
  assert.equal(pack.uiSkinId, 'parchment');
  assert.equal(pack.promptBlocks?.length, 1);
  assert.equal(pack.promptPresetName, '我的预设');

  const parsed = parseStarlorePack(JSON.stringify(pack));
  assert.ok(parsed, '应能解析');
  assert.equal(parsed.pack.trpgPreset, 'coc7');
  assert.equal(parsed.pack.uiSkinId, 'parchment');
  assert.equal(parsed.pack.promptBlocks?.length, 1);
  assert.equal(parsed.pack.promptPresetName, '我的预设');
});

test('媒体按内容哈希去重，引用数与唯一数、摘要统计一致', async () => {
  const c1 = makeCharacter('c1', SHARED_DATA_URL, {
    emotionAvatars: { happy: SHARED_DATA_URL, sad: SHARED_DATA_URL },
  });
  const c2 = makeCharacter('c2', SHARED_DATA_URL);
  const worldbooks: Worldbook[] = [
    { id: 'w1', name: '世界书', entries: [], createdAt: 1700000000000 } as Worldbook,
  ];

  const { pack, mediaRefsCount, uniqueMediaCount } = await buildStarlorePack({
    name: '去重测试',
    characters: [c1, c2],
    worldbooks,
  });

  // c1.avatar + 2 个差分 + c2.avatar = 4 处引用，同一内容 → 1 份
  assert.equal(mediaRefsCount, 4);
  assert.equal(uniqueMediaCount, 1);
  assert.equal(Object.keys(pack.mediaPool).length, 1);
  assert.match(pack.characters[0].avatar, /^media:\/\/sha256\//);
  assert.equal(pack.characters[1].avatar, pack.characters[0].avatar);

  const parsed = parseStarlorePack(pack);
  assert.ok(parsed);
  const summary = summarizeStarlorePack(parsed);
  assert.equal(summary.characters, 2);
  assert.equal(summary.worldbooks, 1);
  assert.equal(summary.mediaRefs, 4);
  assert.equal(summary.deduplicatedMedia, 3);
  assert.equal(summary.uiSkinId, undefined);
});

test('解析拒绝非模组包数据且对旧版包（无预设字段）向后兼容', async () => {
  assert.equal(isStarlorePackPayload({ hello: 'world' }), false);
  assert.equal(parseStarlorePack('not json'), null);

  const legacy = {
    format: 'starlorepack',
    schemaVersion: 1,
    createdAt: 1700000000000,
    name: '旧包',
    mediaPool: {},
    characters: [makeCharacter('c1', '')],
    worldbooks: [],
    textRules: [],
    extensions: [],
  };
  const parsed = parseStarlorePack(JSON.stringify(legacy));
  assert.ok(parsed, '旧包应可解析');
  const summary = summarizeStarlorePack(parsed);
  assert.equal(summary.characters, 1);
  assert.equal(summary.promptBlocks, 0);
  assert.equal(summary.trpgPreset, undefined);
});
