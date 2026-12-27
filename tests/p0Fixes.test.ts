import assert from 'node:assert/strict';
import test from 'node:test';
import { TIDE_PACK } from '../src/data/tideBelow/index.ts';
import { BUILTIN_SAMPLE_EXTENSIONS } from '../src/utils/extensionRegistry.ts';
import {
  INLINE_CARD_READ_PERMISSIONS,
  INLINE_CARD_WRITE_PERMISSIONS,
  inlineCardNeedsVarsWrite,
  resolveInlineCardPermissions,
} from '../src/utils/inlineCardPerms.ts';
import { buildSyncBundle, parseSyncPayload } from '../src/utils/syncBundle.ts';
import {
  mapRegexScriptFind,
  parseTavernCardJson,
  sanitizeRegexFlags,
} from '../src/utils/cardImport.ts';
import { ruleError, makeRule } from '../src/utils/regexRules.ts';
import { parseImportText } from '../src/utils/importAssets.ts';
import { buildStarlorePack } from '../src/utils/starlorePack.ts';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG, FALLBACK_PERSONA } from '../src/data/defaults.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';
import type { Character, Worldbook } from '../src/types/index.ts';

/* ── 1. tideBelow 状态栏不再误用 getVars().then ─────────────────────── */

test('p0-1: tideBelow 状态栏扩展同步调用 getVars 并订阅 onVarsChange', () => {
  const statusBar = TIDE_PACK.extensions.find((ext) => ext.mount === 'side-panel');
  assert.ok(statusBar, '潮汐之下包应包含只读状态栏扩展');
  assert.doesNotMatch(
    statusBar.html,
    /getVars\s*\(\s*\)\s*\.then\s*\(/,
    'getVars() 是同步方法，不得再链式调用 .then()'
  );
  assert.match(statusBar.html, /Starlore\.onVarsChange\s*\(/);
  assert.match(statusBar.html, /render\s*\(\s*Starlore\.getVars\s*\(\s*\)\s*\)/);
});

/* ── 2. extensionRegistry 示例扩展不再调用 prompt() ─────────────────── */

test('p0-2: 示例行囊扩展移除 prompt()，改为内联输入框 + 确认/取消', () => {
  const sample = BUILTIN_SAMPLE_EXTENSIONS.find((ext) => ext.id === 'sample-rpg-bag');
  assert.ok(sample, '应存在 sample-rpg-bag 示例扩展');
  assert.doesNotMatch(sample.html, /\bprompt\s*\(/, '沙箱无 allow-modals，不得调用 prompt()');
  assert.match(sample.html, /<input[^>]*id="add-input"/);
  assert.match(sample.html, /onclick="confirmAdd\(\)"/);
  assert.match(sample.html, /onclick="closeAdd\(\)"/);
});

/* ── 3. 内联 HTML 卡片默认只读变量，逐卡授权后才可写 ────────────────── */

test('p0-3: 内联 HTML 卡片默认 vars:read，仅检测到写 API 且用户放行后才授予 vars:write', () => {
  const readOnlyHtml = '<div><span>HP: 100</span><script>Starlore.getVars();</script></div>';
  const writeHtml = '<div><button onclick="Starlore.setVar(\'hp\', 80)">扣血</button></div>';
  const batchWriteHtml = '<script>window.Starlore.updateVars({ gold: 5 });</script>';

  assert.equal(inlineCardNeedsVarsWrite(readOnlyHtml), false);
  assert.equal(inlineCardNeedsVarsWrite(writeHtml), true);
  assert.equal(inlineCardNeedsVarsWrite(batchWriteHtml), true);

  // 未授权时一律只读
  assert.deepEqual(resolveInlineCardPermissions(readOnlyHtml, false), INLINE_CARD_READ_PERMISSIONS);
  assert.deepEqual(resolveInlineCardPermissions(writeHtml, false), INLINE_CARD_READ_PERMISSIONS);
  // 即使误传 writeGranted=true，只读卡片也不会无端拿到写权限
  assert.deepEqual(resolveInlineCardPermissions(readOnlyHtml, true), INLINE_CARD_READ_PERMISSIONS);
  // 写卡片经用户显式授权后才拿到 vars:write
  assert.deepEqual(resolveInlineCardPermissions(writeHtml, true), INLINE_CARD_WRITE_PERMISSIONS);
  assert.deepEqual(resolveInlineCardPermissions(batchWriteHtml, true), INLINE_CARD_WRITE_PERMISSIONS);
});

/* ── 4. syncBundle 解析全量包时保留 mediaPool ───────────────────────── */

function minimalState(): PersistedState {
  const char: Character = {
    id: 'c1',
    name: '测试角色',
    avatar: '🌟',
    tagline: '',
    personality: '',
    scenario: '',
    speakingStyle: '',
    firstMessage: 'hi',
    exampleDialogue: '',
    createdAt: 1,
  };
  return {
    characters: [char],
    worldbooks: [],
    personas: [FALLBACK_PERSONA],
    sessions: [
      {
        id: 's1',
        title: '存档1',
        characterId: 'c1',
        personaId: FALLBACK_PERSONA.id,
        messages: [],
        updatedAt: 1,
      },
    ],
    summaries: [],
    activeSessionId: 's1',
    apiConfig: DEFAULT_API_CONFIG,
    mediaConfig: DEFAULT_MEDIA_CONFIG,
    balance: null,
    textRules: [],
    extensions: [],
    seededPresetIds: [],
  };
}

test('p0-4: syncBundle parseSyncPayload 往返保留 mediaPool 并过滤非法值/污染键', () => {
  const pool = { 'sha256:abc': 'data:image/png;base64,AAAA' };
  const bundle = buildSyncBundle(minimalState(), true, { mediaPool: pool });
  assert.deepEqual(bundle.mediaPool, pool);

  const parsed = parseSyncPayload(JSON.stringify(bundle));
  assert.equal(parsed.ok, true);
  assert.ok(!('format' in parsed.payload));
  assert.deepEqual(parsed.payload.mediaPool, pool);

  // 污染键与非字符串值应被过滤；数组形式 mediaPool 应被忽略
  const polluted = JSON.stringify({
    ...bundle,
    mediaPool: { 'sha256:ok': 'data:image/png;base64,BBBB', bad: 123, __proto__: { polluted: true } },
  });
  const parsedPolluted = parseSyncPayload(polluted);
  assert.equal(parsedPolluted.ok, true);
  assert.deepEqual(parsedPolluted.payload.mediaPool, {
    'sha256:ok': 'data:image/png;base64,BBBB',
  });
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);

  const arrayPool = JSON.stringify({ ...bundle, mediaPool: ['not-a-map'] });
  const parsedArray = parseSyncPayload(arrayPool);
  assert.equal(parsedArray.ok, true);
  assert.equal(parsedArray.payload.mediaPool, undefined);
});

/* ── 5. cardImport regex_scripts 保留合法 flags 且拦截 ReDoS ────────── */

test('p0-5: cardImport regex_scripts 保留原始 flags（i/m/s 等）并去重/防互斥', () => {
  assert.equal(sanitizeRegexFlags('gimmsx'), 'gims');
  assert.equal(sanitizeRegexFlags('uv'), 'u');
  assert.equal(sanitizeRegexFlags(''), 'g');
  assert.equal(sanitizeRegexFlags('xzq'), 'g');

  assert.deepEqual(mapRegexScriptFind('/hello/i'), {
    find: 'hello',
    isRegex: true,
    flags: 'i',
  });
  assert.deepEqual(mapRegexScriptFind('/^foo.*bar$/ims'), {
    find: '^foo.*bar$',
    isRegex: true,
    flags: 'ims',
  });
  assert.deepEqual(mapRegexScriptFind('plain'), {
    find: 'plain',
    isRegex: true,
    flags: 'g',
  });

  const parsed = parseTavernCardJson({
    spec: 'chara_card_v3',
    data: {
      name: 'Flags测试卡',
      first_mes: 'hi',
      extensions: {
        regex_scripts: [
          { scriptName: '忽略大小写', findRegex: '/secret/ims', replaceString: '[REDACTED]' },
          { scriptName: '危险正则', findRegex: '/(a+)+/i', replaceString: 'x' },
        ],
      },
    },
  });
  assert.ok(parsed);
  const rules = parsed.characters[0].importedTextRules ?? [];
  assert.equal(rules.length, 2);
  assert.equal(rules[0].flags, 'ims');
  assert.equal(rules[0].isRegex, true);
  assert.equal(rules[0].enabled, false);
  // ReDoS 检查仍然生效：ruleError 返回错误，且导入 warnings 明确提示风险
  assert.ok(ruleError(makeRule(rules[1])) !== null, '嵌套量词应被 ruleError 拦截');
  assert.ok(
    parsed.warnings.some((w) => w.includes('危险正则') && w.includes('嵌套量词')),
    '导入 warnings 应提示 ReDoS 风险'
  );
});

/* ── 6. importAssets 展开 starlorepack 不丢角色字段与包级元数据 ─────── */

test('p0-6: parseImportText 展开 starlorepack 保留角色扩展字段与包级元数据', async () => {
  const sharedPng = 'data:image/png;base64,' + 'Q'.repeat(300);
  const char: Character = {
    id: 'c-full',
    name: '全字段角色',
    avatar: sharedPng,
    tagline: '简介',
    personality: '温和',
    scenario: '港湾',
    speakingStyle: '平实',
    firstMessage: '早安',
    exampleDialogue: '',
    createdAt: 100,
    relationships: '旧识',
    initialAffection: 68,
    initialMood: 'calm',
    alternateGreetings: ['你好呀', '又见面了'],
    tags: ['科幻', '悬疑'],
    creatorNotes: '作者备注内容',
    tavernExtensions: { custom_key: 'kept' },
    emotionAvatars: { neutral: sharedPng, happy: 'data:image/png;base64,' + 'R'.repeat(300) },
    bgmUrl: 'https://cdn.example.com/theme.mp3',
    stageModel: {
      type: 'vrm',
      modelUrl: 'https://cdn.example.com/model.vrm',
      local: {
        kind: 'vrm',
        entryPath: 'C:/secret/local.vrm',
        displayName: 'local.vrm',
        importedAt: 1,
      },
    },
    innerThought: true,
  };
  const wb: Worldbook = {
    id: 'wb-full',
    name: '港湾设定',
    globalLore: '',
    entries: [],
  };

  const { pack } = await buildStarlorePack({
    name: '全字段模组包',
    description: '用于验证无损展开',
    characters: [char],
    worldbooks: [wb],
    trpgPreset: 'coc',
    uiSkinId: 'atelier',
    promptPresetName: '测试预设',
    adaptedFrom: { platform: 'starlore', note: 'roundtrip' },
  });

  const imported = parseImportText(JSON.stringify(pack), 'full.starlorepack');
  assert.equal(imported.characters.length, 1);
  const c = imported.characters[0];
  assert.equal(c.relationships, '旧识');
  assert.equal(c.initialAffection, 68);
  assert.equal(c.initialMood, 'calm');
  assert.deepEqual(c.alternateGreetings, ['你好呀', '又见面了']);
  assert.deepEqual(c.tags, ['科幻', '悬疑']);
  assert.equal(c.creatorNotes, '作者备注内容');
  assert.deepEqual(c.tavernExtensions, { custom_key: 'kept' });
  assert.equal(c.emotionAvatars?.neutral, sharedPng);
  assert.ok(c.emotionAvatars?.happy?.startsWith('data:image/png;base64,'));
  assert.equal(c.bgmUrl, 'https://cdn.example.com/theme.mp3');
  assert.deepEqual(c.stageModel, { type: 'vrm', modelUrl: 'https://cdn.example.com/model.vrm' });
  assert.equal(c.innerThought, true);

  // 包级元数据保留且不含已展开的 characters/worldbooks/mediaPool
  assert.ok(imported.pack, '应保留包级元数据');
  assert.equal(imported.pack.name, '全字段模组包');
  assert.equal(imported.pack.description, '用于验证无损展开');
  assert.equal(imported.pack.trpgPreset, 'coc');
  assert.equal(imported.pack.uiSkinId, 'atelier');
  assert.equal(imported.pack.promptPresetName, '测试预设');
  assert.deepEqual(imported.pack.adaptedFrom, { platform: 'starlore', note: 'roundtrip' });
  assert.equal('characters' in imported.pack, false);
  assert.equal('worldbooks' in imported.pack, false);
  assert.equal('mediaPool' in imported.pack, false);

  // 不安全的 bgmUrl / stageModel.modelUrl 应被丢弃
  const unsafePack = {
    ...pack,
    characters: [
      {
        ...char,
        bgmUrl: 'javascript:alert(1)',
        stageModel: { type: 'live2d', modelUrl: 'javascript:evil()' },
        initialAffection: 150,
      },
    ],
  };
  const importedUnsafe = parseImportText(JSON.stringify(unsafePack), 'unsafe.starlorepack');
  assert.equal(importedUnsafe.characters[0].bgmUrl, undefined);
  assert.deepEqual(importedUnsafe.characters[0].stageModel, { type: 'live2d' });
  assert.equal(importedUnsafe.characters[0].initialAffection, 100);
});
