import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AMBIENT_KINDS,
  AMBIENT_LABELS,
  ambientPlayer,
  bgmPlayer,
  clampAmbientPrefs,
  DEFAULT_AMBIENT_PREFS,
  readAmbientPrefs,
  resolveAmbientGain,
  resolveAmbientKindFromWorldState,
  resolveSceneBgmUrl,
  saveAmbientPrefs,
} from '../src/utils/bgmPlayer.ts';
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

test('声景 2.0: 世界状态天气/地点推断环境声景（雨 → 炉火 → 酒馆 → 风）', () => {
  assert.equal(resolveAmbientKindFromWorldState({ weather: '暴雨' }), 'rain');
  assert.equal(resolveAmbientKindFromWorldState({ location: '酒馆二楼' }), 'tavern');
  assert.equal(resolveAmbientKindFromWorldState({ location: '壁炉旁' }), 'fire');
  assert.equal(resolveAmbientKindFromWorldState({ weather: '凛冽的风' }), 'wind');
  // 雨优先于风（同一句里都出现时）
  assert.equal(resolveAmbientKindFromWorldState({ weather: '风雨交加' }), 'rain');
  // 没有可识别线索：不自动铺底噪
  assert.equal(resolveAmbientKindFromWorldState({ location: '书房' }), null);
  assert.equal(resolveAmbientKindFromWorldState({}), null);
  assert.equal(resolveAmbientKindFromWorldState(null), null);
  assert.equal(resolveAmbientKindFromWorldState(undefined), null);
});

test('声景 2.0: 四种声景与标签齐全，独立音量按乘法收敛', () => {
  assert.deepEqual(AMBIENT_KINDS, ['rain', 'fire', 'wind', 'tavern']);
  for (const kind of AMBIENT_KINDS) {
    assert.ok(AMBIENT_LABELS[kind].trim().length > 0);
  }

  const gain = resolveAmbientGain(0.6, 0.5);
  assert.ok(gain > 0 && gain <= 0.5);
  assert.equal(resolveAmbientGain(0, 1), 0);
  assert.equal(resolveAmbientGain(1, 1), resolveAmbientGain(1, 1));
  // 越界 / 脏数据收敛到合法区间，且不超过环境层上限
  assert.equal(resolveAmbientGain(2, 2), 0.5);
  assert.equal(resolveAmbientGain(-1, 0.5), 0);
  assert.equal(resolveAmbientGain('x' as unknown as number, NaN), 0.6 * 0.45 * 0.5);
});

test('声景 2.0: 偏好收敛与持久化（Node 无 localStorage 时安全降级）', () => {
  const normalized = clampAmbientPrefs({
    enabled: true,
    kind: 'tavern',
    kindVolume: 2,
    masterVolume: -1,
  });
  assert.equal(normalized.enabled, true);
  assert.equal(normalized.kind, 'tavern');
  assert.equal(normalized.kindVolume, 1);
  assert.equal(normalized.masterVolume, 0);

  const dirty = clampAmbientPrefs({ enabled: 'yes', kind: 'storm', kindVolume: 'loud' });
  assert.equal(dirty.enabled, false);
  assert.equal(dirty.kind, DEFAULT_AMBIENT_PREFS.kind);
  assert.equal(dirty.kindVolume, DEFAULT_AMBIENT_PREFS.kindVolume);

  assert.deepEqual(readAmbientPrefs(), DEFAULT_AMBIENT_PREFS);
  assert.deepEqual(saveAmbientPrefs({ kind: 'wind' }), {
    ...DEFAULT_AMBIENT_PREFS,
    kind: 'wind',
  });
});

test('声景 2.0: 无音频运行时只维护状态，切换与停止都不抛错', () => {
  ambientPlayer.stop();
  assert.equal(ambientPlayer.isPlaying(), false);
  assert.equal(ambientPlayer.currentKind(), null);

  ambientPlayer.play('rain', { volume: 0.3, fadeMs: 200 });
  assert.equal(ambientPlayer.isPlaying(), true);
  assert.equal(ambientPlayer.currentKind(), 'rain');

  // 同音色重复调用只更新音量，不重建音层
  ambientPlayer.play('rain', { volume: 0.5 });
  assert.equal(ambientPlayer.currentKind(), 'rain');

  ambientPlayer.play('tavern');
  assert.equal(ambientPlayer.currentKind(), 'tavern');

  ambientPlayer.setVolume(0.8);
  ambientPlayer.stop(120);
  assert.equal(ambientPlayer.isPlaying(), false);
  assert.equal(ambientPlayer.currentKind(), null);

  // 已停止再 stop 也不应抛错
  ambientPlayer.stop();
  assert.equal(ambientPlayer.isPlaying(), false);
});
