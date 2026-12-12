import assert from 'node:assert/strict';
import test from 'node:test';
import { STARTER_PACKS } from '../src/data/starterPacks.ts';
import {
  annotatePackIndex,
  buildHardwarePresetPatch,
  buildHardwarePresetPlotPatch,
  compareSemver,
  HARDWARE_PRESETS,
  isNewerVersion,
  parseDiscoverFeedJson,
  parseSemver,
  readInstalledPackVersions,
  recordInstalledPackVersion,
  resolveHardwarePreset,
  resolvePackUpdateState,
  toImportedCharacter,
} from '../src/utils/discoverFeed.ts';

test('starterPacks: all built-in packs use MIT license and convert cleanly with worldbook', () => {
  assert.ok(STARTER_PACKS.length >= 3);
  for (const pack of STARTER_PACKS) {
    assert.ok(pack.license.includes('MIT'));
    assert.ok(pack.name.trim().length > 0);
    assert.ok(pack.firstMessage.trim().length > 0);
    const imported = toImportedCharacter(pack);
    assert.equal(imported.name, pack.name);
    if (pack.worldbook) {
      assert.ok(imported.attachWorldbook);
      assert.equal(imported.attachWorldbook?.entries.length, pack.worldbook.entries.length);
    }
  }
});

test('discoverFeed: parses valid JSON feed with license and worldbook entries', () => {
  const raw = JSON.stringify({
    name: '测试开源源',
    license: 'CC0-1.0',
    items: [
      {
        name: '测试角色',
        avatar: '📖',
        tagline: '图书管理员',
        tags: ['日常'],
        personality: '安静',
        speakingStyle: '轻声细语',
        scenario: '旧书店',
        firstMessage: '欢迎光临。',
        worldbook: {
          name: '旧书店设定',
          entries: [
            { title: '地下书库', keywords: ['书库', '钥匙'], content: '藏着绝版书。' },
          ],
        },
      },
    ],
  });

  const feed = parseDiscoverFeedJson(raw);
  assert.equal(feed.name, '测试开源源');
  assert.equal(feed.license, 'CC0-1.0');
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items[0].license, 'CC0-1.0');
  assert.equal(feed.items[0].worldbook?.entries.length, 1);
});

test('discoverFeed: rejects malformed JSON or missing items', () => {
  assert.throws(() => parseDiscoverFeedJson('{bad json'), /合法的 JSON/);
  assert.throws(() => parseDiscoverFeedJson('{"name":"empty"}'), /缺少 items/);
});

test('discoverFeed: 解析工坊模组包索引（内联包 / 下载地址 / 硬件预设）', () => {
  const raw = JSON.stringify({
    name: '工坊测试源',
    license: 'MIT',
    items: [],
    packs: [
      {
        id: 'pack-mist',
        name: '雾港谜案',
        version: '1.2.0',
        description: '悬疑剧本包',
        tags: ['悬疑'],
        license: 'CC-BY-4.0',
        minAppVersion: '0.3.0',
        sizeBytes: 2048,
        downloadUrl: 'https://example.com/mist.starlorepack',
        hardwarePresets: ['cloudSaver'],
        pack: undefined,
      },
      {
        id: 'pack-inn',
        name: '旧书店夜话',
        version: '0.9.1',
        pack: { format: 'starlorepack', schemaVersion: 1, characters: [] },
      },
      // 既没有内联包也没有下载地址：无法直装，应被丢弃
      { id: 'pack-broken', name: '坏包', version: '1.0.0' },
    ],
  });

  const feed = parseDiscoverFeedJson(raw);
  assert.equal(feed.items.length, 0);
  assert.equal(feed.packs.length, 2);

  const mist = feed.packs[0];
  assert.equal(mist.name, '雾港谜案');
  assert.equal(mist.version, '1.2.0');
  assert.equal(mist.downloadUrl, 'https://example.com/mist.starlorepack');
  assert.deepEqual(mist.hardwarePresets, ['cloudSaver']);
  assert.equal(mist.sizeBytes, 2048);

  // 缺省硬件预设时所有档位都可用
  assert.deepEqual(
    feed.packs[1].hardwarePresets,
    HARDWARE_PRESETS.map((p) => p.id)
  );
  assert.ok(feed.packs[1].pack);
});

test('discoverFeed: 语义化版本解析、比较与更新状态', () => {
  assert.deepEqual(parseSemver('v1.2.3'), [1, 2, 3]);
  assert.deepEqual(parseSemver('0.4.0-beta'), [0, 4, 0]);
  assert.deepEqual(parseSemver('2'), [2, 0, 0]);
  assert.equal(parseSemver('latest'), null);
  assert.equal(parseSemver(42 as unknown as string), null);

  assert.equal(compareSemver('1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('1.0.0', '1.0'), 0);
  assert.equal(compareSemver('0.9', '1.0.0'), -1);
  assert.equal(compareSemver('bad', '1.0.0'), 0);

  assert.equal(isNewerVersion('1.0.1', '1.0.0'), true);
  assert.equal(isNewerVersion('1.0.0', '1.0.0'), false);

  assert.equal(resolvePackUpdateState('1.2.0'), 'new');
  assert.equal(resolvePackUpdateState('1.2.0', '1.1.0'), 'update');
  assert.equal(resolvePackUpdateState('1.2.0', '1.2.0'), 'same');
  assert.equal(resolvePackUpdateState('1.0.0', '1.2.0'), 'downgrade');
  assert.equal(resolvePackUpdateState('latest', '1.0.0'), 'unknown');
});

test('discoverFeed: 索引按本地已装版本标注更新状态', () => {
  const packs = parseDiscoverFeedJson(
    JSON.stringify({
      packs: [
        { id: 'a', name: 'A', version: '2.0.0', pack: { format: 'starlorepack', characters: [] } },
        { id: 'b', name: 'B', version: '1.0.0', pack: { format: 'starlorepack', characters: [] } },
        { id: 'c', name: 'C', version: '1.0.0', pack: { format: 'starlorepack', characters: [] } },
      ],
    })
  ).packs;

  const annotated = annotatePackIndex(packs, { a: '1.0.0', b: '1.0.0' });
  assert.deepEqual(
    annotated.map((p) => [p.id, p.updateState, p.installedVersion]),
    [
      ['a', 'update', '1.0.0'],
      ['b', 'same', '1.0.0'],
      ['c', 'new', undefined],
    ]
  );
});

test('discoverFeed: 硬件预设一键补丁按接口族决定是否改模型名', () => {
  assert.equal(HARDWARE_PRESETS.length, 5);
  assert.ok(resolveHardwarePreset('local8g'));
  assert.equal(resolveHardwarePreset('unknown'), null);

  const localPatch = buildHardwarePresetPatch('local8g', {
    baseUrl: 'http://127.0.0.1:1234/v1',
  });
  assert.equal(localPatch?.model, 'qwen2.5-7b-instruct');
  assert.equal(localPatch?.contextWindow, 8192);
  assert.equal(localPatch?.antiRepeat, 'mild');

  // 本地预设套到云端接口：保留参数但不覆盖模型名
  const crossPatch = buildHardwarePresetPatch('local8g', {
    baseUrl: 'https://api.deepseek.com/v1',
  });
  assert.equal('model' in (crossPatch ?? {}), false);
  assert.equal(crossPatch?.maxTokens, 768);

  // 云端预设套到本地接口：同样不改模型名
  const cloudOnLocal = buildHardwarePresetPatch('cloudSaver', {
    baseUrl: 'http://localhost:11434/v1',
  });
  assert.equal('model' in (cloudOnLocal ?? {}), false);

  assert.equal(buildHardwarePresetPatch('nope', { baseUrl: '' }), null);
});

test('discoverFeed: 核显防超时预设放宽等待上限，并不覆盖已有旁路密钥', () => {
  const patch = buildHardwarePresetPatch('igpuTimeout', {
    baseUrl: 'http://127.0.0.1:8080/v1',
    sidecar: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: 'sk-sidecar',
      model: 'qwen2.5:3b',
      tasks: { summary: false },
    },
  });
  assert.ok(patch);
  assert.equal(patch?.firstTokenTimeoutSec, 300);
  assert.equal(patch?.idleTimeoutSec, 120);
  assert.equal(patch?.disableThinking, true);
  assert.equal(patch?.autoRefineCards, false);
  // 旁路只合并任务开关：地址、密钥、模型原样保留
  assert.equal(patch?.sidecar?.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(patch?.sidecar?.apiKey, 'sk-sidecar');
  assert.equal(patch?.sidecar?.model, 'qwen2.5:3b');
  assert.equal(patch?.sidecar?.enabled, true);
  assert.equal(patch?.sidecar?.tasks?.innerThought, true);
  assert.equal(patch?.sidecar?.tasks?.summary, true);
  assert.equal(patch?.sidecar?.tasks?.mediaDirector, false);
  // 核显档不改模型名（本地模型名千差万别）
  assert.equal('model' in (patch ?? {}), false);
});

test('discoverFeed: 跑团预设写入当前存档的 plot，且不动接口与采样以外的存档数据', () => {
  const coc = buildHardwarePresetPlotPatch('coc7e', {
    premise: '旧港的连环失踪案',
    goals: [{ id: 'g1', text: '找到灯塔看守', done: false }],
  });
  assert.ok(coc);
  assert.equal(coc?.trpgPreset, 'coc7');
  assert.equal(coc?.enabled, true);
  assert.equal(coc?.premise, '旧港的连环失踪案');
  assert.equal(coc?.goals[0]?.text, '找到灯塔看守');

  const dnd = buildHardwarePresetPlotPatch('dnd5e');
  assert.equal(dnd?.trpgPreset, 'dnd5e');

  // 非跑团预设不该碰存档
  assert.equal(buildHardwarePresetPlotPatch('cloudSaver'), null);
  assert.equal(buildHardwarePresetPlotPatch('nope'), null);
});

test('discoverFeed: 已装版本表在 Node 环境安全降级', () => {
  assert.deepEqual(readInstalledPackVersions(), {});
  assert.deepEqual(recordInstalledPackVersion('pack-a', '1.0.0'), { 'pack-a': '1.0.0' });
  // 空 id 不写入（Node 无持久化，返回的仍是空表）
  assert.deepEqual(recordInstalledPackVersion('  ', '2.0.0'), {});
});
