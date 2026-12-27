import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG } from '../src/data/presets.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';
import { createVaultMirror } from '../src/store/vaultMirror.ts';
import { isLocalBaseUrl } from '../src/utils/llmClient.ts';
import {
  DEFAULT_IMAGE_STRIP_RULES,
  DEFAULT_TTS_STRIP_RULES,
  buildImageRequestSpec,
  buildTtsRequestSpec,
  detectVendor,
  findStripField,
  getMediaProviderAdapter,
  getSttConfig,
  listMediaProviderAdapters,
  listMediaVendors,
  mapVoiceForVendor,
  registerMediaProviderAdapter,
  resetMediaProviderAdaptersToDefaults,
  vendorById,
} from '../src/utils/mediaProviders.ts';
import { generateImage } from '../src/utils/mediaImage.ts';
import { synthesizeSpeech, transcribeAudio } from '../src/utils/mediaSpeech.ts';
import {
  PORT_BACKEND_MAP,
  detectModelFamily,
  inferBackendFromBaseUrl,
  isDashScopeBaseUrl,
  isDeepSeekV4Model,
  isForcedThinkingModel,
  isLocalishBaseUrl,
  isOllamaBaseUrl,
  isOpenRouterBaseUrl,
  portOfBaseUrl,
} from '../src/utils/modelDialects.ts';
import { resolveSamplerBackend } from '../src/utils/samplingProfile.ts';
import { resolveDisableThinking } from '../src/utils/thinkingControl.ts';
import {
  getAvailableVaultAdapters,
  getVaultAdapter,
  listVaultAdapters,
  registerVaultAdapter,
  resetVaultAdaptersToDefaults,
  type VaultAdapter,
} from '../src/utils/vaultAdapter.ts';

function makePersistedState(title = '第一幕'): PersistedState {
  return {
    characters: [],
    worldbooks: [],
    personas: [],
    sessions: [
      {
        id: 's1',
        title,
        characterId: 'c1',
        personaId: 'p1',
        messages: [],
        updatedAt: 1,
      },
    ],
    summaries: [],
    activeSessionId: 's1',
    apiConfig: { ...DEFAULT_API_CONFIG, apiKey: '' },
    mediaConfig: structuredClone(DEFAULT_MEDIA_CONFIG),
    balance: null,
    textRules: [],
    extensions: [],
    seededPresetIds: [],
  };
}

// ── 1. modelDialects 复用一致性 ─────────────────────────────────────────────

test('modelDialects: isLocalishBaseUrl matches llmClient.isLocalBaseUrl across edge cases', () => {
  const cases = [
    '',
    '   ',
    'http://localhost:11434/v1',
    'http://127.0.0.1:8080/v1',
    'http://0.0.0.0:8000/v1',
    'http://[::1]:1234/v1',
    'http://host.docker.internal:8080/v1',
    'http://10.0.0.5:8080/v1',
    'http://192.168.1.9:9000/v1',
    'http://172.16.0.2:8000/v1',
    'http://172.31.255.1:8000/v1',
    'http://172.32.0.1:8000/v1',
    'https://api.deepseek.com/v1',
    'https://example.com:11434/v1',
  ];
  for (const url of cases) {
    assert.equal(isLocalishBaseUrl(url), isLocalBaseUrl(url), `mismatch for ${url}`);
  }
});

test('modelDialects: port extraction, backend inference, and sampler/thinking stay aligned', () => {
  assert.equal(portOfBaseUrl('http://127.0.0.1:11434/v1'), 11434);
  assert.equal(portOfBaseUrl('https://api.openai.com/v1'), null);
  assert.equal(portOfBaseUrl(''), null);

  for (const [port, expected] of Object.entries(PORT_BACKEND_MAP)) {
    const url = `http://127.0.0.1:${port}/v1`;
    assert.equal(inferBackendFromBaseUrl(url), expected, url);
    assert.equal(resolveSamplerBackend({ baseUrl: url }), expected, url);
  }
  assert.equal(inferBackendFromBaseUrl('http://127.0.0.1:9999/llama-server/v1'), 'llamacpp');
  assert.equal(inferBackendFromBaseUrl('http://127.0.0.1:9999/ollama/v1'), 'ollama');
  assert.equal(inferBackendFromBaseUrl('http://192.168.1.2:9000/v1'), 'vllm');
  assert.equal(inferBackendFromBaseUrl('https://example.com:11434/v1'), 'generic');

  assert.equal(isOpenRouterBaseUrl('https://openrouter.ai/api/v1'), true);
  assert.equal(isOllamaBaseUrl('https://ollama-proxy.example.com/v1'), true);
  assert.equal(isOllamaBaseUrl('https://example.com:11434/v1'), true);
  assert.equal(isDashScopeBaseUrl('https://dashscope.aliyuncs.com/compatible-mode/v1'), true);

  assert.equal(detectModelFamily('qwen3-32b'), 'qwen3');
  assert.equal(detectModelFamily('deepseek-v4-qwen3'), 'qwen3');
  assert.equal(detectModelFamily('DeepSeek-V4.1-Flash'), 'deepseek-v4');
  assert.equal(detectModelFamily('glm-4.6'), 'glm');
  assert.equal(detectModelFamily('kimi-k2.6'), 'kimi');
  assert.equal(detectModelFamily('MiniMax-M3'), 'minimax');
  assert.equal(detectModelFamily('gpt-4o-mini'), 'other');
  assert.equal(isDeepSeekV4Model('deepseek-1017'), true);
  assert.equal(isForcedThinkingModel('glm-5.4'), true);
  assert.equal(isForcedThinkingModel('o3-mini'), true);
  assert.equal(isForcedThinkingModel('gpt-4o-mini'), false);

  assert.equal(
    resolveDisableThinking({
      model: 'deepseek-chat',
      baseUrl: 'https://example.com:11434/v1',
      disableThinking: true,
    }).strategy,
    'ollama'
  );
  assert.equal(
    resolveDisableThinking({
      model: 'qwen3-max',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      disableThinking: true,
    }).strategy,
    'qwen3-dashscope'
  );
});

// ── 2. VaultAdapter 注册、选路与异常隔离 ────────────────────────────────────

test('vaultAdapter: registers defaults in priority order and supports custom plug-ins', async () => {
  resetVaultAdaptersToDefaults();
  try {
    const defaultIds = listVaultAdapters().map((a) => a.id);
    assert.deepEqual(defaultIds, ['native', 'directory', 'opfs']);
    assert.equal(getVaultAdapter('native')?.exclusive, true);
    assert.equal(getVaultAdapter('directory')?.adoptOnRestore, false);

    const custom: VaultAdapter = {
      id: 'custom-mem',
      priority: 5,
      exclusive: true,
      isAvailable: async () => true,
      getInfo: async () => ({ id: 'custom-mem', available: true, exists: true, ts: 42 }),
      readShard: async () => '{"ok":true}',
      writeSharded: async () => true,
    };
    const dispose = registerVaultAdapter(custom);

    const picked = await getAvailableVaultAdapters();
    assert.deepEqual(picked.map((a) => a.id), ['custom-mem']);
    assert.equal(await picked[0].readShard('meta'), '{"ok":true}');

    dispose();
    assert.equal(getVaultAdapter('custom-mem'), undefined);
  } finally {
    resetVaultAdaptersToDefaults();
  }
});

test('vaultAdapter: isolates sync throw and async reject during availability probing', async () => {
  resetVaultAdaptersToDefaults();
  try {
    registerVaultAdapter({
      id: 'native',
      priority: 10,
      exclusive: true,
      isAvailable: () => {
        throw new Error('sync probe boom');
      },
      getInfo: async () => null,
      readShard: async () => null,
      writeSharded: async () => false,
    });
    registerVaultAdapter({
      id: 'directory',
      priority: 20,
      isAvailable: async () => {
        throw new Error('async probe boom');
      },
      getInfo: async () => null,
      readShard: async () => null,
      writeSharded: async () => false,
    });
    registerVaultAdapter({
      id: 'opfs',
      priority: 30,
      isAvailable: () => false,
      getInfo: async () => null,
      readShard: async () => null,
      writeSharded: async () => false,
    });
    registerVaultAdapter({
      id: 'healthy-cloud',
      priority: 40,
      isAvailable: async () => true,
      getInfo: async () => null,
      readShard: async () => null,
      writeSharded: async () => true,
    });

    const available = await getAvailableVaultAdapters();
    assert.deepEqual(available.map((a) => a.id), ['healthy-cloud']);
  } finally {
    resetVaultAdaptersToDefaults();
  }
});

test('vaultMirror: uses adapter registry, isolates write failures, and honors adoptOnRestore', async () => {
  resetVaultAdaptersToDefaults();
  try {
    // 禁用默认适配器，避免依赖浏览器/Tauri 全局
    for (const id of ['native', 'directory', 'opfs']) {
      registerVaultAdapter({
        id,
        isAvailable: () => false,
        getInfo: async () => null,
        readShard: async () => null,
        writeSharded: async () => false,
      });
    }

    const calls: Record<string, Array<PersistedState | null>> = { a: [], b: [] };
    let failB = true;

    registerVaultAdapter({
      id: 'a',
      priority: 10,
      adoptOnRestore: true,
      isAvailable: () => true,
      getInfo: async () => null,
      readShard: async () => null,
      writeSharded: async (prev) => {
        calls.a.push(prev);
        return true;
      },
    });
    registerVaultAdapter({
      id: 'b',
      priority: 20,
      adoptOnRestore: false,
      isAvailable: () => true,
      getInfo: async () => null,
      readShard: async () => null,
      writeSharded: async (prev) => {
        calls.b.push(prev);
        if (failB) throw new Error('disk full');
        return true;
      },
    });

    const errors: Array<string | null> = [];
    const mirror = createVaultMirror((msg) => errors.push(msg), 0);

    const restored = makePersistedState('已恢复');
    const next1 = makePersistedState('第1次');
    const next2 = makePersistedState('第2次');
    mirror.adopt(restored);

    mirror.maybeMirror(next1, 1000);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls.a[0], restored, 'adoptOnRestore=true should seed prev');
    assert.equal(calls.b[0], null, 'adoptOnRestore=false should keep prev=null');
    assert.ok(errors[0]?.includes('失败'));

    failB = false;
    mirror.maybeMirror(next2, 2000);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls.a[1], next1, 'healthy adapter should advance baseline');
    assert.equal(calls.b[1], null, 'failed adapter should keep old baseline for retry');
    assert.equal(errors[1], null, 'error banner should clear once all adapters succeed');
  } finally {
    resetVaultAdaptersToDefaults();
  }
});

// ── 3. MediaProviderAdapter 即插即用与现有厂商回归 ──────────────────────────

test('mediaProviders: built-in adapter behaviors match openai / zhipu / volc contracts', () => {
  resetMediaProviderAdaptersToDefaults();
  const zhipu = vendorById('zhipu')!;
  const volc = vendorById('volc')!;
  const openai = vendorById('openai')!;

  assert.equal(mapVoiceForVendor(zhipu, 'nova', 'female'), 'tongtong');
  assert.equal(mapVoiceForVendor(zhipu, 'onyx', 'male'), 'xiaochen');
  assert.equal(mapVoiceForVendor(zhipu, 'chuichui', 'male'), 'chuichui');
  assert.equal(mapVoiceForVendor(volc, 'alloy', 'male'), 'multi_male_youyoujunzi_v3_uranus_bigtts');
  assert.equal(mapVoiceForVendor(volc, 'nova', 'female'), 'multi_female_wenrouxiaoya_v3_uranus_bigtts');
  assert.equal(mapVoiceForVendor(openai, 'unknown-voice', 'male'), 'onyx');

  const openaiTts = buildTtsRequestSpec({
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-1',
    model: 'gpt-4o-mini-tts',
    text: '你好',
    voiceId: 'alloy',
    speed: 1.2,
    direction: '轻声',
    vendor: openai,
  });
  assert.equal(openaiTts.body.speed, 1.2);
  assert.equal(openaiTts.body.instructions, '轻声');
  assert.equal(openaiTts.body.response_format, 'mp3');

  const zhipuTts = buildTtsRequestSpec({
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    apiKey: 'zk-1',
    model: 'glm-tts',
    text: '你好',
    voiceId: 'tongtong',
    speed: 1.5,
    direction: '',
    vendor: zhipu,
  });
  assert.equal('speed' in zhipuTts.body, false);
  assert.equal(zhipuTts.body.response_format, 'wav');

  const volcTts = buildTtsRequestSpec({
    baseUrl: 'https://proxy.example.com/volc-tts/',
    apiKey: 'vk-1',
    model: 'doubao-seed-tts-3.0',
    text: '你好',
    voiceId: 'multi_female_tuanzi_v3_uranus_bigtts',
    speed: 1,
    direction: '',
    vendor: volc,
  });
  assert.equal(volcTts.protocol, 'jsonl-stream');
  assert.equal(volcTts.stream, true);
  assert.equal(volcTts.headers['X-Api-Key'], 'vk-1');
  assert.equal(
    volcTts.url,
    'https://proxy.example.com/volc-tts/api/v3/text-to-speech/multi_female_tuanzi_v3_uranus_bigtts/streaming'
  );
  assert.match(volcTts.describeError?.(404, 'not found', {
    baseUrl: '',
    apiKey: 'vk-1',
    model: 'doubao-seed-tts-3.0',
    text: 'hi',
    voiceId: 'v_bad',
    speed: 1,
    direction: '',
    vendor: volc,
  }) ?? '', /v_bad/);

  const zhipuImg = buildImageRequestSpec({
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    apiKey: 'zk-1',
    model: 'cogview-4',
    prompt: '星空',
    size: '1024x1024',
    vendor: zhipu,
  });
  assert.equal('response_format' in zhipuImg.body, false);

  const openaiImg = buildImageRequestSpec({
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-1',
    model: 'gpt-image-1',
    prompt: '星空',
    size: '1024x1024',
    vendor: openai,
  });
  assert.equal(openaiImg.body.response_format, 'b64_json');

  assert.equal(getSttConfig(zhipu).preferWav, true);
  assert.deepEqual(getSttConfig(zhipu).formFields, { stream: 'false' });
  assert.equal(getSttConfig(openai).preferWav, false);
  assert.deepEqual(getSttConfig(openai).formFields, { language: 'zh' });

  assert.equal(
    findStripField(400, 'unknown field: response_format', { response_format: 'mp3' }, DEFAULT_TTS_STRIP_RULES),
    'response_format'
  );
  assert.equal(
    findStripField(400, 'invalid 尺寸', { size: '1024x1024' }, DEFAULT_IMAGE_STRIP_RULES),
    'size'
  );
  assert.equal(
    findStripField(500, 'response_format', { response_format: 'mp3' }, DEFAULT_TTS_STRIP_RULES),
    null
  );
});

test('mediaProviders: custom plug-in adapter works end-to-end across detect/TTS/image/STT', async () => {
  resetMediaProviderAdaptersToDefaults();
  const originalFetch = globalThis.fetch;
  const originalImage = (globalThis as { Image?: unknown }).Image;
  const dispose = registerMediaProviderAdapter({
    id: 'acme-media',
    vendor: {
      id: 'acme-media',
      label: 'Acme Media',
      baseUrl: 'https://media.acme.test/v1',
      hostPattern: /media\.acme\.test/i,
      models: { image: ['acme-img-1'], tts: ['acme-tts-1'], stt: ['acme-stt-1'] },
      voices: ['acme-hero', 'acme-heroine'],
      ttsFormat: 'ogg',
    },
    mapVoice: (_req, gender) => (gender === 'male' ? 'acme-hero' : 'acme-heroine'),
    supportsTtsSpeed: false,
    supportsImageResponseFormat: false,
    ttsStripRules: [{ field: 'custom_flag', pattern: /custom_flag/i }],
    buildTtsRequest: (ctx) => ({
      url: `${ctx.baseUrl}/custom/tts`,
      headers: { 'Content-Type': 'application/json', 'X-Acme-Key': ctx.apiKey },
      body: { model: ctx.model, text: ctx.text, voice: ctx.voiceId, custom_flag: true },
      stripRules: [{ field: 'custom_flag', pattern: /custom_flag/i }],
    }),
    imageStripRules: [{ field: 'size', pattern: /size/i }],
    stt: { formFields: { lang: 'zh-CN', mode: 'fast' } },
  });

  try {
    assert.ok(listMediaProviderAdapters().some((a) => a.id === 'acme-media'));
    assert.ok(listMediaVendors().some((v) => v.id === 'acme-media'));
    assert.equal(detectVendor('https://media.acme.test/v1')?.id, 'acme-media');
    assert.equal(getMediaProviderAdapter('acme-media')?.id, 'acme-media');
    assert.equal(mapVoiceForVendor(detectVendor('https://media.acme.test/v1'), 'nova', 'female'), 'acme-heroine');

    const ttsBodies: Array<Record<string, unknown>> = [];
    const imgBodies: Array<Record<string, unknown>> = [];
    let sttForm: FormData | null = null;
    const fakeB64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    (globalThis as { Image?: unknown }).Image = class MockImage {
      onerror: (() => void) | null = null;
      set src(_val: string) {
        queueMicrotask(() => this.onerror?.());
      }
    };

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/custom/tts')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        ttsBodies.push(body);
        if (ttsBodies.length === 1) {
          return new Response(JSON.stringify({ error: { message: 'unsupported custom_flag' } }), { status: 400 });
        }
        return new Response(new Blob(['audio'], { type: 'audio/ogg' }), { status: 200 });
      }
      if (url.endsWith('/images/generations')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        imgBodies.push(body);
        if (imgBodies.length === 1) {
          return new Response(JSON.stringify({ error: { message: 'size not allowed' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ data: [{ b64_json: fakeB64 }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/audio/transcriptions')) {
        sttForm = init?.body as FormData;
        return new Response(JSON.stringify({ text: '测试识别结果' }), { status: 200 });
      }
      throw new Error(`unexpected fetch url: ${url}`);
    }) as typeof fetch;

    const voiceCfg = {
      ...DEFAULT_MEDIA_CONFIG.voice,
      ttsBaseUrl: 'https://media.acme.test/v1',
      ttsApiKey: 'ak-1',
      ttsModel: 'acme-tts-1',
      sttBaseUrl: 'https://media.acme.test/v1',
      sttApiKey: 'ak-1',
      sttModel: 'acme-stt-1',
    };
    const blobUrl = await synthesizeSpeech({
      voice: voiceCfg,
      apiConfig: { ...DEFAULT_API_CONFIG, apiKey: '' },
      text: '你好世界',
      gender: 'female',
    });
    assert.ok(blobUrl.startsWith('blob:'));
    URL.revokeObjectURL(blobUrl);
    assert.equal(ttsBodies.length, 2);
    assert.equal(ttsBodies[0].voice, 'acme-heroine');
    assert.equal(ttsBodies[0].custom_flag, true);
    assert.equal('custom_flag' in ttsBodies[1], false);

    const img = await generateImage({
      image: {
        ...DEFAULT_MEDIA_CONFIG.image,
        baseUrl: 'https://media.acme.test/v1',
        apiKey: 'ak-1',
        model: 'acme-img-1',
      },
      apiConfig: { ...DEFAULT_API_CONFIG, apiKey: '' },
      prompt: '月下竹林',
    });
    assert.equal(imgBodies.length, 2);
    assert.equal('response_format' in imgBodies[0], false);
    assert.equal('size' in imgBodies[1], false);
    assert.ok(img.url.startsWith('data:image/'));

    const text = await transcribeAudio({
      voice: voiceCfg,
      apiConfig: { ...DEFAULT_API_CONFIG, apiKey: '' },
      blob: new Blob([new Uint8Array(1000)], { type: 'audio/wav' }),
    });
    assert.equal(text, '测试识别结果');
    assert.equal(sttForm?.get('lang'), 'zh-CN');
    assert.equal(sttForm?.get('mode'), 'fast');
    assert.equal(sttForm?.get('language'), null);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalImage === undefined) delete (globalThis as { Image?: unknown }).Image;
    else (globalThis as { Image?: unknown }).Image = originalImage;
    dispose();
    assert.equal(detectVendor('https://media.acme.test/v1'), null);
    resetMediaProviderAdaptersToDefaults();
  }
});

test('synthesizeSpeech: decodes volc jsonl-stream chunks via adapter protocol', async () => {
  resetMediaProviderAdaptersToDefaults();
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedKey = '';

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedKey = ((init?.headers ?? {}) as Record<string, string>)['X-Api-Key'] ?? '';
    const line = JSON.stringify({ audio: btoa('ID3mock') }) + '\n';
    return new Response(line, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;

  try {
    const url = await synthesizeSpeech({
      voice: {
        ...DEFAULT_MEDIA_CONFIG.voice,
        ttsBaseUrl: 'https://proxy.example.com/volc-tts',
        ttsApiKey: 'vk-test',
        ttsModel: 'doubao-seed-tts-3.0',
        ttsVoice: 'nova',
      },
      apiConfig: { ...DEFAULT_API_CONFIG, apiKey: '' },
      text: '你好',
      gender: 'female',
    });
    assert.ok(url.startsWith('blob:'));
    URL.revokeObjectURL(url);
    assert.equal(capturedKey, 'vk-test');
    assert.match(capturedUrl, /multi_female_wenrouxiaoya_v3_uranus_bigtts\/streaming$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
