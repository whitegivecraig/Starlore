import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG } from '../src/data/presets.ts';
import {
  releaseAutoTask,
  tryAcquireAutoTask,
} from '../src/utils/autoTaskLock.ts';
import { dedupeContinuation } from '../src/utils/continuation.ts';
import {
  buildAnthropicPayload,
  buildGeminiPayload,
  extractNonStreamText,
  parseStreamChunkByProtocol,
  resolveProtocol,
} from '../src/utils/llmProtocols.ts';
import { compareSemver, parseUpdatePayload } from '../src/utils/appUpdater.ts';
import {
  affectionTier,
  buildAffectionPrompt,
  inferInitialAffection,
  readCharacterAffection,
  readCustomVariables,
} from '../src/utils/affection.ts';
import { buildExportBlobParts, saveShardedNativeVault } from '../src/utils/localVault.ts';
import {
  buildSyncBundle,
  mergePersistedState,
  parseSyncInput,
} from '../src/utils/syncBundle.ts';
import { extractSyncToken } from '../src/utils/syncClient.ts';
import { resolveProxiedRequest } from '../src/utils/llmClient.ts';
import { buildSyncShareUrl, extractSyncCodeFromUrl } from '../src/utils/syncUrl.ts';
import { cosineSimilarity } from '../src/utils/hybridMemory.ts';
import { stripStreamingVariableTags } from '../src/utils/macroEngine.ts';
import { parseSpeakerMarker } from '../src/utils/speakerMarker.ts';
import { matchWorldbook } from '../src/utils/worldbookMatch.ts';

test('llmProtocols: resolves protocol from explicit setting or URL', () => {
  assert.equal(
    resolveProtocol({ protocol: undefined, baseUrl: 'https://api.anthropic.com/v1' }),
    'anthropic'
  );
  assert.equal(
    resolveProtocol({
      protocol: undefined,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    }),
    'gemini'
  );
  assert.equal(
    resolveProtocol({ protocol: 'openai', baseUrl: 'https://api.anthropic.com/v1' }),
    'openai'
  );
});

test('llmProtocols: builds Anthropic payload with system caching & turn merging', () => {
  const longSystem = '设定'.repeat(600);
  const { path, headers, body } = buildAnthropicPayload(
    { ...DEFAULT_API_CONFIG, protocol: 'anthropic', apiKey: 'sk-ant-test', model: 'claude-sonnet-4' },
    [
      { role: 'system', content: longSystem },
      { role: 'user', content: '你好' },
      { role: 'user', content: '再问一句' },
      { role: 'assistant', content: '她抬起头：' },
    ],
    true
  );
  assert.equal(path, '/messages');
  assert.equal(headers['x-api-key'], 'sk-ant-test');
  assert.ok(Array.isArray(body.system));
  const msgs = body.messages as Array<{ role: string; content: string }>;
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].content, '你好\n\n再问一句');
  assert.equal(msgs[1].role, 'assistant');
});

test('llmProtocols: builds Gemini payload and parses stream/non-stream chunks', () => {
  const { path, headers, body } = buildGeminiPayload(
    { ...DEFAULT_API_CONFIG, protocol: 'gemini', apiKey: 'gem-key', model: 'gemini-2.5-flash' },
    [
      { role: 'system', content: '你是导演' },
      { role: 'user', content: '开场吧' },
    ],
    true
  );
  assert.equal(path, '/models/gemini-2.5-flash:streamGenerateContent?alt=sse');
  assert.equal(headers['x-goog-api-key'], 'gem-key');
  assert.ok(body.systemInstruction);

  const chunk = parseStreamChunkByProtocol('gemini', {
    candidates: [
      {
        content: {
          parts: [
            { text: '先思考一下', thought: true },
            { text: '风吹过走廊。' },
          ],
        },
        finishReason: 'MAX_TOKENS',
      },
    ],
  });
  assert.equal(chunk.reasoning, '先思考一下');
  assert.equal(chunk.text, '风吹过走廊。');
  assert.equal(chunk.finishReason, 'length');

  const nonStream = extractNonStreamText('anthropic', {
    content: [{ type: 'text', text: '回答完成' }],
    stop_reason: 'end_turn',
  });
  assert.equal(nonStream.text, '回答完成');
  assert.equal(nonStream.finishReason, 'end_turn');
});

test('speakerMarker & continuation: parses speaker tags and dedupes overlap', () => {
  const parsed = parseSpeakerMarker('【发言人：林晚】\n她轻轻合上书本。');
  assert.equal(parsed.name, '林晚');
  assert.equal(parsed.clean, '她轻轻合上书本。');

  const deduped = dedupeContinuation(
    '夜色渐深，走廊尽头的灯火闪烁不定',
    '夜色渐深，走廊尽头的灯火闪烁不定，远方传来钟声。'
  );
  assert.equal(deduped, '，远方传来钟声。');
});

test('autoTaskLock: enforces global mutual exclusion across different task keys', () => {
  assert.equal(tryAcquireAutoTask('card-refine'), true);
  // 另一个不同 key 的自动任务也必须被阻塞
  assert.equal(tryAcquireAutoTask('session-summary'), false);
  // 非持有者不能释放锁：锁仍被 card-refine 占着
  releaseAutoTask('session-summary');
  assert.equal(tryAcquireAutoTask('session-summary'), false);
  // 持有者释放后才可重新获取
  releaseAutoTask('card-refine');
  assert.equal(tryAcquireAutoTask('session-summary'), true);
  releaseAutoTask('session-summary');
  assert.equal(tryAcquireAutoTask('card-refine'), true);
  releaseAutoTask('card-refine');
});

test('worldbookMatch: supports keyword, regex, scanDepth, and 2-layer recursion', () => {
  const wb = {
    id: 'wb-test',
    name: '测试世界书',
    description: '',
    globalLore: '',
    entries: [
      {
        id: 'e1',
        title: '星辰酒馆',
        keywords: ['/酒馆|吧台/i'],
        alwaysActive: false,
        recursive: true,
        content: '酒馆地下室通往蒸汽机房。',
        enabled: true,
        order: 10,
      },
      {
        id: 'e2',
        title: '蒸汽机房',
        keywords: ['蒸汽机房'],
        alwaysActive: false,
        content: '机房里运转着古老的黄铜齿轮。',
        enabled: true,
        order: 20,
      },
      {
        id: 'e3',
        title: '过期地名',
        keywords: ['旧码头'],
        alwaysActive: false,
        content: '很久之前提过的地方。',
        enabled: true,
        scanDepth: 1,
        order: 30,
      },
    ],
  };

  const recent = ['我们在旧码头分别。', '今晚先去吧台坐坐。'];
  const matched = matchWorldbook(wb, {
    fullText: recent.join('\n'),
    recent,
    seed: 'msg-1',
  });

  const titles = matched.entries.map((e) => e.title);
  assert.deepEqual(titles, ['星辰酒馆', '蒸汽机房']);
});

test('appUpdater: compares semver and parses mirror/github payloads', () => {
  assert.equal(compareSemver('v0.2.1', '0.2.0'), 1);
  assert.equal(compareSemver('0.2.0', 'v0.2.0'), 0);
  assert.equal(compareSemver('0.1.9', '0.2.0'), -1);

  const mirror = parseUpdatePayload(
    {
      version: '0.3.0',
      notes: '新增向量检索',
      releaseUrl: 'https://example.com/releases',
      assets: {
        androidApk: 'https://example.com/app.apk',
        windowsSetup: 'https://example.com/setup.exe',
      },
    },
    '0.2.0',
    'android',
    'mirror'
  );
  assert.equal(mirror?.hasUpdate, true);
  assert.equal(mirror?.downloadUrl, 'https://example.com/app.apk');

  const gh = parseUpdatePayload(
    {
      tag_name: 'v0.2.0',
      body: '当前版本',
      html_url: 'https://github.com/whitegivecraig/Starlore/releases/tag/v0.2.0',
      assets: [{ name: 'Starlore-Setup-x64.exe', browser_download_url: 'https://gh/setup.exe' }],
    },
    '0.2.0',
    'windows',
    'github'
  );
  assert.equal(gh?.hasUpdate, false);
  assert.equal(gh?.downloadUrl, 'https://gh/setup.exe');
});

test('affection: reads scores, clamps tiers, filters custom vars, and builds prompt', () => {
  const vars = {
    '林雾_好感': 75,
    '林雾_心情': '欣慰',
    '沈墨_好感': -5,
    金币: 120,
    线索: '旧怀表',
  };

  const lin = readCharacterAffection(vars, '林雾');
  assert.equal(lin.score, 75);
  assert.equal(lin.mood, '欣慰');
  assert.equal(lin.tier.label, '亲近信赖');
  assert.equal(lin.tier.tone, 'success');

  const shen = readCharacterAffection(vars, '沈墨');
  assert.equal(shen.score, 0);
  assert.equal(shen.tier.label, '戒备疏离');
  assert.equal(affectionTier(150).label, '倾心深信');

  const custom = readCustomVariables(vars);
  assert.deepEqual(custom, [
    { key: '金币', value: 120 },
    { key: '线索', value: '旧怀表' },
  ]);

  const prompt = buildAffectionPrompt({
    charName: '林雾',
    castNames: ['陆远'],
    variables: vars,
  });
  assert.ok(prompt.includes('林雾：好感 75/100（亲近信赖），当前心情「欣慰」'));
  assert.ok(prompt.includes('陆远：好感 30/100（礼貌试探），当前心情「平静」'));
  assert.ok(prompt.includes('<UpdateVariable>'));
});

test('macroEngine: stripStreamingVariableTags hides complete and trailing unclosed tags', () => {
  assert.equal(
    stripStreamingVariableTags('她笑了笑。<UpdateVariable>\n林雾_好感 += 3\n</UpdateVariable>'),
    '她笑了笑。'
  );
  assert.equal(
    stripStreamingVariableTags('她轻声说道。<UpdateVariable>\n林雾_好感 += 2'),
    '她轻声说道。'
  );
  assert.equal(
    stripStreamingVariableTags('递给你一杯茶。{{setvar::林雾_心情::温柔}}'),
    '递给你一杯茶。'
  );
  assert.equal(
    stripStreamingVariableTags('递给你一杯茶。{{addvar::林雾_好感'),
    '递给你一杯茶。'
  );
});

test('affection: infers initial affection from relationships/persona and respects overrides', () => {
  assert.deepEqual(
    inferInitialAffection({ relationships: '两家是百年世仇，见面就想拔刀。' }),
    { score: 5, mood: '敌视' }
  );
  assert.deepEqual(
    inferInitialAffection({ relationships: '青梅竹马的恋人，彼此深爱。' }),
    { score: 82, mood: '温柔' }
  );
  assert.deepEqual(
    inferInitialAffection({
      relationships: '百年世仇',
      initialAffection: 15,
      initialMood: '冷笑',
    }),
    { score: 15, mood: '冷笑' }
  );

  const feud = readCharacterAffection(undefined, '谢渊', {
    name: '谢渊',
    relationships: '与 {{user}} 是不共戴天的宿敌。',
  });
  assert.equal(feud.score, 5);
  assert.equal(feud.mood, '敌视');
  assert.equal(feud.tier.label, '戒备疏离');

  const prompt = buildAffectionPrompt({
    charName: '谢渊',
    characters: [{ name: '谢渊', relationships: '宿敌' }],
    variables: {},
  });
  assert.ok(prompt.includes('谢渊：好感 5/100（戒备疏离），当前心情「敌视」'));
});

test('localVault: buildExportBlobParts produces valid JSON across multi-session chunks', () => {
  const msgs = Array.from({ length: 1050 }, (_, i) => ({
    id: `m${i}`,
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `msg-${i}`,
    createdAt: 1000 + i,
  }));
  const parts = buildExportBlobParts({
    characters: [],
    worldbooks: [],
    personas: [],
    summaries: [],
    sessions: [
      {
        id: 's1',
        title: '长线',
        characterId: 'c1',
        personaId: 'p1',
        createdAt: 1,
        updatedAt: 2,
        messages: msgs,
      },
      {
        id: 's2',
        title: '短线',
        characterId: 'c1',
        personaId: 'p1',
        createdAt: 3,
        updatedAt: 4,
        messages: [],
      },
    ],
    activeSessionId: 's1',
    apiConfig: {
      baseUrl: '',
      apiKey: '',
      model: '',
      temperature: 0.7,
      maxTokens: 1000,
    },
    mediaConfig: {
      imageBaseUrl: '',
      imageApiKey: '',
      imageModel: '',
      ttsBaseUrl: '',
      ttsApiKey: '',
      ttsModel: '',
      ttsVoice: '',
    },
    balance: null,
    textRules: [],
    extensions: [
      {
        id: 'ext-backup',
        name: '备份扩展',
        version: '1.0.0',
        description: '',
        mount: 'side-panel',
        enabled: true,
        permissions: [],
        html: '<p>backup</p>',
        updatedAt: 1,
      },
    ],
    seededPresetIds: ['preset-deleted'],
  });
  const parsed = JSON.parse(parts.join('')) as {
    version: number;
    state: {
      sessions: Array<{ id: string; messages: Array<{ id: string }> }>;
      extensions: Array<{ id: string }>;
      seededPresetIds: string[];
    };
  };
  assert.equal(parsed.version, 1);
  assert.equal(parsed.state.sessions.length, 2);
  assert.equal(parsed.state.sessions[0].messages.length, 1050);
  assert.equal(parsed.state.sessions[0].messages[1049].id, 'm1049');
  assert.equal(parsed.state.sessions[1].messages.length, 0);
  assert.equal(parsed.state.extensions[0].id, 'ext-backup');
  assert.deepEqual(parsed.state.seededPresetIds, ['preset-deleted']);
});

test('nativeVault: a failed data shard does not commit meta and is retried', async () => {
  const globals = globalThis as typeof globalThis & { window?: unknown };
  const previousWindow = globals.window;
  const calls: Array<{ cmd: string; shardType?: string }> = [];
  let failCharacters = true;
  globals.window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        calls.push({ cmd, shardType: args?.shardType as string | undefined });
        if (cmd === 'vault_write_shard' && args?.shardType === 'characters' && failCharacters) {
          throw new Error('disk full');
        }
      },
    },
  };
  const state = {
    characters: [{ id: 'c1' }],
    worldbooks: [],
    personas: [],
    sessions: [{ id: 's1', messages: [], updatedAt: 1 }],
    summaries: [],
    activeSessionId: 's1',
    apiConfig: DEFAULT_API_CONFIG,
    mediaConfig: DEFAULT_MEDIA_CONFIG,
    balance: null,
    textRules: [],
    extensions: [],
    seededPresetIds: [],
  };
  try {
    assert.equal(await saveShardedNativeVault(null, state, 1000), false);
    assert.equal(calls.some((call) => call.shardType === 'meta'), false);

    failCharacters = false;
    assert.equal(await saveShardedNativeVault(null, state, 2000), true);
    assert.equal(
      calls.filter((call) => call.cmd === 'vault_write_shard' && call.shardType === 'characters').length,
      2
    );
    assert.equal(calls.filter((call) => call.shardType === 'meta').length, 1);
  } finally {
    if (previousWindow === undefined) delete globals.window;
    else globals.window = previousWindow;
  }
});

test('syncBundle: preserves extensions and preset tombstones through export, import, and merge', () => {
  const extension = {
    id: 'ext-sync',
    name: '同步扩展',
    version: '1.0.0',
    description: '',
    mount: 'side-panel' as const,
    enabled: true,
    permissions: [],
    html: '<p>sync</p>',
    updatedAt: 1,
  };
  const state = {
    characters: [
      {
        id: 'c1',
        name: '角色',
        avatar: '',
        tagline: '',
        personality: '',
        scenario: '',
        speakingStyle: '',
        firstMessage: '你好',
        exampleDialogue: '',
        createdAt: 1,
      },
    ],
    worldbooks: [],
    personas: [{ id: 'p1', name: '用户', avatar: '', description: '' }],
    sessions: [
      {
        id: 's1',
        title: '存档',
        characterId: 'c1',
        personaId: 'p1',
        messages: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    summaries: [],
    activeSessionId: 's1',
    apiConfig: DEFAULT_API_CONFIG,
    mediaConfig: DEFAULT_MEDIA_CONFIG,
    balance: null,
    textRules: [],
    extensions: [extension],
    seededPresetIds: ['preset-local'],
  };
  const parsed = parseSyncInput(JSON.stringify(buildSyncBundle(state)));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.bundle.state.extensions?.[0].id, 'ext-sync');
  assert.deepEqual(parsed.bundle.state.seededPresetIds, ['preset-local']);

  const merged = mergePersistedState(
    { ...state, extensions: [], seededPresetIds: ['preset-local'] },
    {
      ...parsed.bundle.state,
      extensions: [{ ...extension, enabled: false }],
      seededPresetIds: ['preset-remote'],
    },
    { mode: 'merge' }
  );
  assert.equal(merged.extensions?.[0].enabled, false);
  assert.deepEqual(new Set(merged.seededPresetIds), new Set(['preset-local', 'preset-remote']));
});

test('llmClient: sends the proxy token only through a header on proxied requests', () => {
  const proxied = resolveProxiedRequest(
    'https://api.example.com/v1',
    '/models',
    { Authorization: 'Bearer api-key' },
    '/__llm_proxy',
    'proxy-secret'
  );
  assert.equal(proxied.url, '/__llm_proxy/models');
  assert.equal(proxied.headers['X-Proxy-Token'], 'proxy-secret');
  assert.equal(proxied.headers.Authorization, 'Bearer api-key');
  assert.equal(proxied.url.includes('proxy-secret'), false);

  const direct = resolveProxiedRequest(
    'http://127.0.0.1:1234/v1',
    '/models',
    {},
    '/__llm_proxy',
    'proxy-secret'
  );
  assert.equal(direct.url, 'http://127.0.0.1:1234/v1/models');
  assert.equal(direct.headers['X-Proxy-Token'], undefined);

  const directWorker = resolveProxiedRequest(
    'https://proxy.example/v1',
    '/models',
    {},
    undefined,
    'proxy-secret'
  );
  assert.equal(directWorker.headers['X-Proxy-Token'], 'proxy-secret');
});

test('syncUrl: keeps the decryption key out of the request URL and reads legacy links', () => {
  const code = 'SL-ABC12345.test-key';
  const shared = buildSyncShareUrl('https://example.com', '/rp/', code);
  const parsed = new URL(shared);
  assert.equal(parsed.search, '');
  assert.equal(parsed.hash, `#sync=${encodeURIComponent(code)}`);
  assert.equal(extractSyncCodeFromUrl(shared), code);
  assert.equal(extractSyncToken(shared), code);

  const legacy = 'https://example.com/rp/?sync=SL-legacy.key';
  assert.equal(extractSyncCodeFromUrl(legacy), 'SL-legacy.key');
  assert.equal(extractSyncCodeFromUrl(`${legacy}#sync=SL-fragment.key`), 'SL-fragment.key');
  assert.equal(extractSyncCodeFromUrl('not a url'), null);
});

test('hybridMemory: cosineSimilarity scores identical and orthogonal vectors accurately', () => {
  assert.ok(Math.abs(cosineSimilarity([1, 2, 3], [2, 4, 6]) - 1) < 1e-6);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([], []), 0);
});
