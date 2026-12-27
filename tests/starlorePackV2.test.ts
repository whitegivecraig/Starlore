import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { FALLBACK_CHARACTER, FALLBACK_PERSONA } from '../src/data/defaults.ts';
import type { Character, StarloreExtension, Worldbook } from '../src/types/index.ts';
import { hydratePresetSeeds, needsPresetHydration } from '../src/utils/presetSeed.ts';
import {
  INSTALLED_PACK_LEDGER_KEY,
  STARLORE_PACK_VERSION,
  buildInstalledPackRecord,
  buildStarlorePack,
  deleteInstalledPackRecord,
  isStarlorePackPayload,
  parseStarlorePack,
  readInstalledPackLedger,
  removeInstalledPackEntities,
  sha256Hex,
  summarizeStarlorePack,
  upsertInstalledPackRecord,
} from '../src/utils/starlorePack.ts';
import {
  isSafeCssUrl,
  parseCustomUiInput,
  sanitizeCustomThemeCss,
} from '../src/utils/uiSkins.ts';
import type { StorageLike } from '../src/utils/uiPrefs.ts';

const SHARED_AUDIO = `data:audio/mpeg;base64,${'B'.repeat(300)}`;
const SHARED_IMAGE = `data:image/png;base64,${'A'.repeat(300)}`;

function makeMemoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function makeCharacter(id: string, overrides: Partial<Character> = {}): Character {
  return {
    id,
    name: `角色${id}`,
    avatar: '✨',
    tagline: '简介',
    personality: '温和',
    scenario: '场景',
    speakingStyle: '自然',
    firstMessage: '你好',
    createdAt: 1700000000000,
    ...overrides,
  };
}

function makeWorldbook(id: string, overrides: Partial<Worldbook> = {}): Worldbook {
  return {
    id,
    name: `世界书${id}`,
    description: '描述',
    globalLore: '总纲',
    entries: [],
    ...overrides,
  };
}

function makeExtension(id: string): StarloreExtension {
  return {
    id,
    name: `扩展${id}`,
    version: '1.0.0',
    description: '测试扩展',
    mount: 'side-panel',
    enabled: true,
    permissions: ['vars:read'],
    html: '<div>ok</div>',
    updatedAt: 1700000000000,
  };
}

test('starlorePack v2: v1 包只读完全兼容且保留 schemaVersion', () => {
  const v1 = {
    format: 'starlorepack',
    schemaVersion: 1,
    createdAt: 1700000000000,
    name: 'v1 老包',
    mediaPool: { h1: SHARED_IMAGE },
    characters: [makeCharacter('c1', { avatar: 'media://sha256/h1' })],
    worldbooks: [makeWorldbook('w1')],
    textRules: [],
    extensions: [],
  };
  assert.equal(isStarlorePackPayload(v1), true);
  const parsed = parseStarlorePack(JSON.stringify(v1));
  assert.ok(parsed);
  assert.equal(parsed.pack.schemaVersion, 1);
  assert.equal(parsed.pack.characters[0].avatar, SHARED_IMAGE);
  const summary = summarizeStarlorePack(parsed);
  assert.equal(summary.schemaVersion, 1);
  assert.equal(summary.characters, 1);
  assert.equal(summary.mediaRefs, 1);
  assert.equal(summary.deduplicatedMedia, 0);
});

test('starlorePack v2: 允许纯世界书 / 纯主题 / 纯预设 / 纯扩展包（无 characters）', async () => {
  assert.equal(STARLORE_PACK_VERSION, 2);

  const wbOnly = await buildStarlorePack({
    name: '纯世界书包',
    worldbooks: [makeWorldbook('wb-pure')],
  });
  assert.equal(wbOnly.pack.schemaVersion, 2);
  assert.deepEqual(wbOnly.pack.characters, []);
  const wbRaw = { ...wbOnly.pack } as Record<string, unknown>;
  delete wbRaw.characters;
  assert.equal(isStarlorePackPayload(wbRaw), true);
  assert.equal(parseStarlorePack(wbRaw)?.pack.worldbooks.length, 1);

  const themeOnly = await buildStarlorePack({
    name: '纯主题包',
    customTheme: {
      name: '深海玻璃',
      baseTheme: 'dark',
      tokens: { '--accent': '#06b6d4' },
    },
  });
  const themeRaw = { ...themeOnly.pack } as Record<string, unknown>;
  delete themeRaw.characters;
  assert.equal(isStarlorePackPayload(themeRaw), true);
  const themeParsed = parseStarlorePack(themeRaw);
  assert.ok(themeParsed);
  assert.equal(summarizeStarlorePack(themeParsed).hasCustomTheme, true);
  assert.equal(summarizeStarlorePack(themeParsed).customThemeName, '深海玻璃');

  const presetOnly = await buildStarlorePack({
    name: '纯预设包',
    promptBlocks: [{ id: 'p1', kind: 'system', content: '保持简洁' } as never],
    promptPresetName: '简洁风',
  });
  const presetRaw = { ...presetOnly.pack } as Record<string, unknown>;
  delete presetRaw.characters;
  assert.equal(isStarlorePackPayload(presetRaw), true);
  assert.equal(parseStarlorePack(presetRaw)?.pack.promptBlocks?.length, 1);

  const extOnly = await buildStarlorePack({
    name: '纯扩展包',
    extensions: [makeExtension('ext-pure')],
  });
  const extRaw = { ...extOnly.pack } as Record<string, unknown>;
  delete extRaw.characters;
  assert.equal(isStarlorePackPayload(extRaw), true);
  assert.equal(parseStarlorePack(extRaw)?.pack.extensions.length, 1);

  // 既无 characters 也无任何内容的空对象与非法版本应被拒绝
  assert.equal(isStarlorePackPayload({ format: 'starlorepack' }), false);
  assert.equal(isStarlorePackPayload({ format: 'starlorepack', schemaVersion: 99, characters: [] }), false);
  assert.equal(isStarlorePackPayload({ format: 'starlorepack', characters: 'bad' }), false);
});

test('starlorePack v2: mediaPool 补齐角色与世界书 bgmUrl 并去重已有 media:// 引用', async () => {
  const existingHash = await sha256Hex(SHARED_IMAGE);
  const existingRef = `media://sha256/${existingHash}`;

  const { pack, mediaRefsCount, uniqueMediaCount } = await buildStarlorePack({
    name: '媒体去重包',
    mediaPool: { [existingHash]: SHARED_IMAGE },
    characters: [
      makeCharacter('c1', {
        avatar: existingRef,
        emotionAvatars: { happy: existingRef },
        bgmUrl: SHARED_AUDIO,
      }),
    ],
    worldbooks: [
      makeWorldbook('wb1', {
        bgmUrl: SHARED_AUDIO,
      }),
    ],
  });

  // 2 处 existingRef + 2 处 SHARED_AUDIO = 4 处引用，2 份唯一资源
  assert.equal(mediaRefsCount, 4);
  assert.equal(uniqueMediaCount, 2);
  assert.equal(Object.keys(pack.mediaPool).length, 2);
  assert.equal(pack.characters[0].avatar, existingRef);
  assert.match(pack.characters[0].bgmUrl ?? '', /^media:\/\/sha256\//);
  assert.equal(pack.worldbooks[0].bgmUrl, pack.characters[0].bgmUrl);

  const parsed = parseStarlorePack(JSON.stringify(pack));
  assert.ok(parsed);
  assert.equal(parsed.mediaRefsCount, 4);
  assert.equal(parsed.deduplicatedMediaCount, 2);
  assert.equal(parsed.pack.characters[0].avatar, SHARED_IMAGE);
  assert.equal(parsed.pack.characters[0].emotionAvatars?.happy, SHARED_IMAGE);
  assert.equal(parsed.pack.characters[0].bgmUrl, SHARED_AUDIO);
  assert.equal(parsed.pack.worldbooks[0].bgmUrl, SHARED_AUDIO);
});

test('uiSkins & starlorePack v2: sanitizeCustomThemeCss 阻断外链 url()、@import 与危险表达式', async () => {
  const dirtyCss = [
    '@import url("https://tracker.example/theme.css");',
    '@import "https://tracker.example/other.css";',
    '.a { background-image: url("https://tracker.example/pixel.png"); }',
    ".b { background: url('http://127.0.0.1/leak.png'); }",
    '.c { background: url(//evil.example/proto-rel.png); }',
    '.d { background: url(\\68\\74\\74\\70://escape.example/x.png); }',
    '.e { background: url("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="); }',
    '.f { color: expression(alert(1)); }',
    '.g { background: url("data:image/png;base64,iVBORw0KGgo="); }',
    '.h { filter: url(#soft-glow); }',
  ].join('\n');

  const cleaned = sanitizeCustomThemeCss(dirtyCss);
  assert.doesNotMatch(cleaned, /@import/i);
  assert.doesNotMatch(cleaned, /tracker\.example/i);
  assert.doesNotMatch(cleaned, /127\.0\.0\.1/i);
  assert.doesNotMatch(cleaned, /evil\.example/i);
  assert.doesNotMatch(cleaned, /escape\.example/i);
  assert.doesNotMatch(cleaned, /image\/svg\+xml/i);
  assert.doesNotMatch(cleaned, /expression\s*\(/i);
  assert.match(cleaned, /data:image\/png;base64,iVBORw0KGgo=/);
  assert.match(cleaned, /url\(#soft-glow\)/);

  assert.equal(isSafeCssUrl('https://evil.example/a.png'), false);
  assert.equal(isSafeCssUrl('#glow'), true);

  const parsedUi = parseCustomUiInput(JSON.stringify({ name: '主题', customCss: dirtyCss }));
  assert.doesNotMatch(parsedUi.customCss ?? '', /tracker\.example/i);

  const { pack } = await buildStarlorePack({
    name: '主题安全包',
    customTheme: {
      name: '带外链的主题',
      tokens: {
        '--accent': '#22d3ee',
        '--bg-img': 'url("https://tracker.example/bg.png")',
      },
      customCss: dirtyCss,
    },
  });
  assert.equal(pack.customTheme?.tokens?.['--accent'], '#22d3ee');
  assert.doesNotMatch(pack.customTheme?.tokens?.['--bg-img'] ?? '', /tracker\.example/i);
  assert.doesNotMatch(pack.customTheme?.customCss ?? '', /tracker\.example/i);

  // 直接传入未经 build 清洗的恶意 JSON 也必须在 parse 阶段被阻断
  const reparsed = parseStarlorePack(
    JSON.stringify({
      format: 'starlorepack',
      schemaVersion: 2,
      name: '外部恶意主题包',
      customTheme: {
        name: '坏主题',
        customCss: 'body { background: url("https://ip-leak.example/p.png"); }',
      },
    })
  );
  assert.ok(reparsed?.pack.customTheme);
  assert.doesNotMatch(reparsed.pack.customTheme.customCss ?? '', /ip-leak\.example/i);
});

test('starlorePack v2: installedEntities 台账独立存储与按包卸载', async () => {
  const { pack } = await buildStarlorePack({
    id: 'pack-demo-1',
    version: '2.0.0',
    name: '演示组合包',
    characters: [makeCharacter('c-pack')],
    worldbooks: [makeWorldbook('w-pack')],
    textRules: [
      {
        id: 'r-pack',
        name: '包规则',
        find: 'a',
        replace: 'b',
        isRegex: false,
        flags: 'g',
        enabled: true,
      },
    ],
    extensions: [makeExtension('e-pack')],
    customTheme: { name: '主题', tokens: { '--accent': '#ff8800' } },
  });

  const record = buildInstalledPackRecord(pack, { installedAt: 1750000000000 });
  assert.equal(record.packId, 'pack-demo-1');
  assert.equal(record.version, '2.0.0');
  assert.deepEqual(record.entities.characterIds, ['c-pack']);
  assert.deepEqual(record.entities.worldbookIds, ['w-pack']);
  assert.deepEqual(record.entities.textRuleIds, ['r-pack']);
  assert.deepEqual(record.entities.extensionIds, ['e-pack']);
  assert.equal(record.entities.appliedCustomTheme, true);

  // 独立 storage 台账（不碰 PersistedState）
  const storage = makeMemoryStorage();
  upsertInstalledPackRecord(record, storage);
  assert.ok(storage.data.has(INSTALLED_PACK_LEDGER_KEY));
  const ledger = readInstalledPackLedger(storage);
  assert.equal(ledger['pack-demo-1']?.name, '演示组合包');

  // 按包卸载：只移除包内实体，不修改原 store 对象
  const store = {
    characters: [makeCharacter('c-user'), makeCharacter('c-pack')],
    worldbooks: [makeWorldbook('w-user'), makeWorldbook('w-pack')],
    textRules: [
      { id: 'r-user', name: '用户规则', find: 'x', replace: 'y', isRegex: false, flags: 'g', enabled: true },
      ...pack.textRules,
    ],
    extensions: [makeExtension('e-user'), makeExtension('e-pack')],
  };
  const { next, removed } = removeInstalledPackEntities(store, record);
  assert.equal(store.characters.length, 2, '原对象不得被 mutate');
  assert.deepEqual(removed, { characters: 1, worldbooks: 1, textRules: 1, extensions: 1 });
  assert.deepEqual(next.characters.map((c) => c.id), ['c-user']);
  assert.deepEqual(next.worldbooks.map((w) => w.id), ['w-user']);
  assert.deepEqual(next.textRules.map((r) => r.id), ['r-user']);
  assert.deepEqual(next.extensions.map((e) => e.id), ['e-user']);

  deleteInstalledPackRecord('pack-demo-1', storage);
  assert.equal(Object.keys(readInstalledPackLedger(storage)).length, 0);
});

test('tideBelow: 支持异步 hydrate，且业务代码不再静态引入 tideBelow/index.ts', async () => {
  const fresh = {
    characters: [FALLBACK_CHARACTER],
    worldbooks: [] as Worldbook[],
    personas: [FALLBACK_PERSONA],
    seededPresetIds: [] as string[],
  };
  assert.equal(needsPresetHydration(fresh), true);
  const hydrated = await hydratePresetSeeds(fresh);
  assert.ok(hydrated);
  assert.equal(hydrated.characters.length, 8);
  assert.equal(hydrated.worldbooks[0]?.id, 'wb-tide-below');
  assert.equal(needsPresetHydration(hydrated), false);

  // 独立轻量规则模块可按需单独动态加载
  const { TIDE_TEXT_RULES } = await import('../src/data/tideBelow/textRules.ts');
  assert.ok(TIDE_TEXT_RULES.length >= 3);

  // 扫描 src/ 下除 presets.ts 外不得再静态 runtime import data/tideBelow/index.ts
  const srcRoot = path.resolve(process.cwd(), 'src');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name)) continue;
      const rel = path.relative(srcRoot, full).replace(/\\/g, '/');
      if (rel === 'data/presets.ts' || rel.startsWith('data/tideBelow/')) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (/^\s*import\s+(?!type\b)[^;]*tideBelow\/index\.ts/m.test(text)) {
        offenders.push(rel);
      }
    }
  };
  walk(srcRoot);
  assert.deepEqual(offenders, [], `不应存在静态引入 tideBelow/index.ts 的文件: ${offenders.join(', ')}`);
});
