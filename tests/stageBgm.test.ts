import test from 'node:test';
import assert from 'node:assert/strict';
import { bgmPlayer, resolveSceneBgmUrl } from '../src/utils/bgmPlayer.ts';
import type { Character, Worldbook, WorldLedger } from '../src/types/index.ts';

function makeCharacter(overrides: Partial<Character> = {}): Character {
  return {
    id: 'c1',
    name: '林晚',
    avatar: '🌙',
    tagline: '',
    personality: '',
    scenario: '',
    speakingStyle: '',
    firstMessage: '',
    exampleDialogue: '',
    createdAt: 1700000000000,
    ...overrides,
  };
}

function makeWorldbook(overrides: Partial<Worldbook> = {}): Worldbook {
  return {
    id: 'w1',
    name: '雨夜都市',
    description: '',
    globalLore: '',
    entries: [],
    ...overrides,
  };
}

test('stageBgm: 世界状态里的场景曲优先级最高（含首尾空白清理）', () => {
  const character = makeCharacter({ bgmUrl: 'https://cdn.example.com/char.mp3' });
  const worldbook = makeWorldbook({ bgmUrl: 'https://cdn.example.com/world.mp3' });
  const worldState: WorldLedger = {
    weather: '暴雨',
    location: '旧城区天台',
    flags: { sceneBgmUrl: '  https://cdn.example.com/scene.mp3  ' },
  };

  assert.equal(
    resolveSceneBgmUrl(worldState, character, worldbook, '极度厌恶'),
    'https://cdn.example.com/scene.mp3'
  );

  // sceneBgmUrl 缺省时按 sceneBgm → bgmUrl → bgm 的顺序取第一个非空值
  assert.equal(
    resolveSceneBgmUrl(
      { flags: { bgm: 'https://cdn.example.com/bgm.mp3', bgmUrl: 'https://cdn.example.com/bgm-url.mp3' } },
      character,
      worldbook,
      '平静'
    ),
    'https://cdn.example.com/bgm-url.mp3'
  );
});

test('stageBgm: 情绪鲜明时用角色专属曲，情绪平静时用世界观环境声', () => {
  const character = makeCharacter({ bgmUrl: 'https://cdn.example.com/char.mp3' });
  const worldbook = makeWorldbook({ bgmUrl: 'https://cdn.example.com/world.mp3' });

  assert.equal(
    resolveSceneBgmUrl(undefined, character, worldbook, '她忍不住笑出声'),
    'https://cdn.example.com/char.mp3'
  );
  assert.equal(
    resolveSceneBgmUrl(undefined, character, worldbook, '眼眶发酸，快要哭了'),
    'https://cdn.example.com/char.mp3'
  );
  assert.equal(
    resolveSceneBgmUrl(undefined, character, worldbook, '平静'),
    'https://cdn.example.com/world.mp3'
  );
  assert.equal(
    resolveSceneBgmUrl(undefined, character, worldbook, ''),
    'https://cdn.example.com/world.mp3'
  );

  // 情绪鲜明但角色没配专属曲：自然退回世界观环境声
  assert.equal(
    resolveSceneBgmUrl(undefined, makeCharacter(), worldbook, '怒不可遏'),
    'https://cdn.example.com/world.mp3'
  );
});

test('stageBgm: 配置缺级时逐级降级，全缺省返回空串交给合成氛围音', () => {
  const character = makeCharacter({ bgmUrl: 'https://cdn.example.com/char.mp3' });

  // 只有角色曲
  assert.equal(resolveSceneBgmUrl(undefined, character, undefined, '平静'), character.bgmUrl);
  // 只有世界观环境声
  assert.equal(
    resolveSceneBgmUrl(undefined, undefined, makeWorldbook({ bgmUrl: 'https://cdn.example.com/world.mp3' }), '平静'),
    'https://cdn.example.com/world.mp3'
  );
  // 全都没有：空串（bgmPlayer 会退回内置 WebAudio 氛围音）
  assert.equal(resolveSceneBgmUrl(undefined, makeCharacter(), makeWorldbook(), '开心'), '');
});

test('stageBgm: null / 空白 / 非字符串配置均视为未配置，且不抛错', () => {
  assert.equal(resolveSceneBgmUrl(null, null, null, undefined), '');
  assert.equal(resolveSceneBgmUrl(null, null, null), '');

  const dirtyCharacter = makeCharacter({ bgmUrl: '   ' });
  const dirtyWorldbook = makeWorldbook({ bgmUrl: '' });
  const dirtyState: WorldLedger = {
    flags: { sceneBgmUrl: '   ', sceneBgm: 42, bgmUrl: true, bgm: null as unknown as string },
  };

  assert.equal(resolveSceneBgmUrl(dirtyState, dirtyCharacter, dirtyWorldbook, '平静'), '');
});

test('stageBgm: 无浏览器音频运行时 fadeTransition / crossfade 同步降级且不抛错', () => {
  bgmPlayer.stop();
  assert.equal(bgmPlayer.isPlaying(), false);

  bgmPlayer.fadeTransition('https://cdn.example.com/rain.mp3');
  assert.equal(bgmPlayer.isPlaying(), true);

  // 同一首曲子重复切歌：保持现状，不重建音层
  bgmPlayer.fadeTransition('  https://cdn.example.com/rain.mp3  ');
  assert.equal(bgmPlayer.isPlaying(), true);

  // fadeMs 为 0 与 crossfade 均应安全走立即切换路径
  bgmPlayer.fadeTransition('https://cdn.example.com/night.mp3', { fadeMs: 0 });
  bgmPlayer.crossfade('https://cdn.example.com/dawn.mp3', { fadeMs: 900 });
  bgmPlayer.crossfade('');
  assert.equal(bgmPlayer.isPlaying(), true);

  bgmPlayer.stop();
  assert.equal(bgmPlayer.isPlaying(), false);
});
