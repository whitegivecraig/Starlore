import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG, PRESET_PERSONAS } from '../src/data/presets.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';
import type { Character, Worldbook } from '../src/types/index.ts';
import { parseTavernCardJson } from '../src/utils/cardImport.ts';
import { parseImportText } from '../src/utils/importAssets.ts';
import { buildStarlorePack, parseStarlorePack } from '../src/utils/starlorePack.ts';
import { applySyncDelta, buildSyncManifest, computeSyncDelta } from '../src/utils/syncDelta.ts';
import {
  compactWorldbookLosslessAsync,
  retrieveRelevantHistoryAsync,
} from '../src/utils/workerBridge.ts';

test('starlorePack: deduplicates shared media by sha256 and roundtrips via parseImportText', async () => {
  const sharedPng = 'data:image/png;base64,' + 'A'.repeat(300);
  const char: Character = {
    id: 'c-mod',
    name: '星语测试角色',
    avatar: sharedPng,
    tagline: '测试',
    personality: '冷静',
    scenario: '酒馆',
    speakingStyle: '简短',
    firstMessage: '你好',
    emotionAvatars: {
      neutral: sharedPng,
      happy: 'data:image/png;base64,' + 'B'.repeat(300),
    },
  };
  const wb: Worldbook = {
    id: 'wb-mod',
    name: '测试世界书',
    globalLore: '测试总纲',
    entries: [
      {
        id: 'e1',
        title: '星港',
        keywords: ['星港'],
        content: '近地轨道港口。',
        enabled: true,
        alwaysActive: false,
      },
    ],
  };

  const { pack, mediaRefsCount, uniqueMediaCount } = await buildStarlorePack({
    name: '星港模组包',
    characters: [char],
    worldbooks: [wb],
  });

  assert.equal(mediaRefsCount, 3);
  assert.equal(uniqueMediaCount, 2);
  assert.ok(pack.characters[0].avatar.startsWith('media://sha256/'));

  const parsed = parseStarlorePack(JSON.stringify(pack));
  assert.ok(parsed);
  assert.equal(parsed.deduplicatedMediaCount, 1);
  assert.equal(parsed.pack.characters[0].avatar, sharedPng);
  assert.equal(parsed.pack.characters[0].emotionAvatars?.neutral, sharedPng);

  const imported = parseImportText(JSON.stringify(pack), 'test.starlorepack');
  assert.equal(imported.characters.length, 1);
  assert.equal(imported.worldbooks.length, 1);
  assert.equal(imported.characters[0].avatar, sharedPng);
});

test('cardImport: extracts V3 emotion assets and group_only_greetings', () => {
  const happyUri = 'data:image/png;base64,HAPPY123';
  const angryUri = 'https://example.com/angry.png';
  const v3Json = JSON.stringify({
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: 'V3测试角色',
      description: '测试描述',
      first_mes: '初次见面。',
      group_only_greetings: ['群聊开场白 A', '群聊开场白 B'],
      assets: [
        { type: 'emotion', name: 'happy_smile', uri: happyUri, ext: 'png' },
        { type: 'emotion', name: 'angry', uri: angryUri, ext: 'png' },
        { type: 'icon', name: 'main', uri: 'ccdefault:', ext: 'png' },
      ],
    },
  });

  const parsed = parseTavernCardJson(JSON.parse(v3Json));
  assert.ok(parsed);
  assert.equal(parsed.characters.length, 1);
  const c = parsed.characters[0];
  assert.equal(c.emotionAvatars?.happy, happyUri);
  // 外链立绘不再导入：打开卡片就会向卡作者域名发请求，等于白送 IP 与访问时间
  assert.equal(c.emotionAvatars?.angry, undefined);
  assert.ok(parsed.warnings.some((w) => w.includes('外链立绘')));
  assert.deepEqual(c.tavernExtensions?.group_only_greetings, ['群聊开场白 A', '群聊开场白 B']);
});

test('syncDelta: computes minimal delta and applies updates & deletions cleanly', async () => {
  const baseState: PersistedState = {
    characters: [
      {
        id: 'c1',
        name: '角色1',
        avatar: '🌟',
        tagline: '',
        personality: '',
        scenario: '',
        speakingStyle: '',
        firstMessage: 'hi',
      },
    ],
    worldbooks: [],
    personas: PRESET_PERSONAS,
    sessions: [
      {
        id: 's1',
        title: '存档1',
        characterId: 'c1',
        personaId: PRESET_PERSONAS[0].id,
        messages: [{ id: 'm1', role: 'assistant', content: 'hi', createdAt: 100 }],
        createdAt: 100,
        updatedAt: 100,
      },
      {
        id: 's2',
        title: '存档2',
        characterId: 'c1',
        personaId: PRESET_PERSONAS[0].id,
        messages: [{ id: 'm2', role: 'assistant', content: 'hello', createdAt: 100 }],
        createdAt: 100,
        updatedAt: 100,
      },
    ],
    summaries: [],
    activeSessionId: 's1',
    apiConfig: { ...DEFAULT_API_CONFIG, apiKey: 'local-secret-key' },
    mediaConfig: DEFAULT_MEDIA_CONFIG,
    balance: null,
    textRules: [],
    extensions: [],
    seededPresetIds: [],
  };

  const baseManifest = await buildSyncManifest(baseState);
  const modifiedState: PersistedState = {
    ...baseState,
    sessions: [
      {
        ...baseState.sessions[0],
        updatedAt: 200,
        messages: [
          ...baseState.sessions[0].messages,
          { id: 'm3', role: 'user', content: '新消息', createdAt: 200 },
        ],
      },
    ],
  };

  const { delta } = await computeSyncDelta(modifiedState, baseManifest);
  assert.equal(delta.sessions.length, 1);
  assert.equal(delta.sessions[0].id, 's1');
  assert.deepEqual(delta.deletedSessionIds, ['s2']);

  const merged = applySyncDelta(baseState, delta);
  assert.equal(merged.sessions.length, 1);
  assert.equal(merged.sessions[0].messages.length, 2);
  assert.equal(merged.apiConfig.apiKey, 'local-secret-key');
});

test('workerBridge: async RAG and lossless worldbook compaction work with fallback', async () => {
  const hits = await retrieveRelevantHistoryAsync(
    [
      { role: 'user', content: '我们在星尘酒馆地下室找到了旧帝国的银色怀表和星图密钥。' },
      { role: 'assistant', content: '艾琳点点头，把怀表收进风衣内侧。' },
    ],
    [{ role: 'user', content: '你还记得地下室找到的银色怀表吗？' }],
    2
  );
  assert.ok(hits.length >= 1);
  assert.ok(hits[0].content.includes('银色怀表'));

  const compactRes = await compactWorldbookLosslessAsync({
    id: 'wb-w',
    name: '测试',
    globalLore: '  总纲\n\n\n  ',
    entries: [
      {
        id: 'e1',
        title: '条目',
        keywords: ['测试', '测试'],
        content: '正文内容   \n\n\n   第二段',
        enabled: true,
        alwaysActive: false,
      },
    ],
  });
  assert.ok(compactRes.afterChars < compactRes.beforeChars);
});
