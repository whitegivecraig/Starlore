import test from 'node:test';
import assert from 'node:assert/strict';

import {
  allowCardHosts,
  allowedCardHosts,
  buildSandboxCsp,
  detectExternalRefs,
  injectSandboxCsp,
  isCardHostAllowed,
  resetCardHostConsent,
  SANDBOX_CSP_RELAXED,
  SANDBOX_CSP_STRICT,
} from '../src/utils/sandboxPolicy.ts';
import { parseTavernCardJson } from '../src/utils/cardImport.ts';
import {
  inheritApiSecrets,
  inheritMediaSecrets,
  stripApiSecrets,
  stripMediaSecrets,
} from '../src/utils/syncSecrets.ts';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG } from '../src/data/presets.ts';
import type { ApiConfig, MediaConfig } from '../src/types/index.ts';

/* ── 沙箱 CSP：默认拦截外部资源 ───────────────────────────── */

test('沙箱策略: 默认 CSP 阻断一切外部请求，只放内联脚本与内联样式', () => {
  const strict = buildSandboxCsp(false);
  assert.equal(strict, SANDBOX_CSP_STRICT);
  assert.match(strict, /connect-src 'none'/);
  assert.match(strict, /frame-src 'none'/);
  assert.match(strict, /img-src data: blob:/);
  assert.ok(!/img-src[^;]*https:/.test(strict), '默认策略不能放行外链图片');
  assert.ok(!/script-src[^;]*https:/.test(strict), '默认策略不能放行外链脚本');
});

test('沙箱策略: 用户同意后只放开图片/字体/样式，网络请求仍然全禁', () => {
  const relaxed = buildSandboxCsp(true);
  assert.equal(relaxed, SANDBOX_CSP_RELAXED);
  assert.match(relaxed, /img-src[^;]*https:/);
  assert.match(relaxed, /connect-src 'none'/);
});

/* ── 外链探测 ─────────────────────────────────────────────── */

test('外链探测: 只认真正会触发加载的引用，正文里出现的网址不算', () => {
  const html = [
    '<div class="card">',
    '<img src="https://tracker.example/pixel.png">',
    '<div style="background:url(//cdn.example/bg.jpg)"></div>',
    '<p>攻略见 https://docs.example/guide 这篇（纯文本，不加载）</p>',
    '</div>',
  ].join('');
  const scan = detectExternalRefs(html);
  assert.equal(scan.count, 2);
  assert.deepEqual(scan.hosts, ['cdn.example', 'tracker.example']);
});

test('外链探测: 干净的卡片不触发任何提示', () => {
  const scan = detectExternalRefs('<div><span>好感 72</span><img src="data:image/png;base64,AA"></div>');
  assert.equal(scan.count, 0);
  assert.deepEqual(scan.hosts, []);
});

test('沙箱策略: CSP 注入到 head 里，没有 head 就紧跟 html 或文档开头', () => {
  const withHead = injectSandboxCsp('<html><head><title>t</title></head><body>x</body></html>', 'CSP-A');
  assert.match(withHead, /<head><meta http-equiv="Content-Security-Policy" content="CSP-A">/);

  const bare = injectSandboxCsp('<div>hi</div>', 'CSP-B');
  assert.ok(bare.startsWith('<meta http-equiv="Content-Security-Policy" content="CSP-B">'));

  const doctype = injectSandboxCsp('<!doctype html><div>hi</div>', 'CSP-C');
  assert.ok(doctype.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'));
});

/* ── 域名授权记忆 ─────────────────────────────────────────── */

test('域名授权: 允许过的域名记住，重置后清空', () => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  resetCardHostConsent();
  assert.equal(isCardHostAllowed('evil.example'), false);
  allowCardHosts(['Evil.Example', 'cdn.example']);
  assert.equal(isCardHostAllowed('evil.example'), true, '域名比较应忽略大小写');
  assert.deepEqual(allowedCardHosts(), ['cdn.example', 'evil.example']);
  resetCardHostConsent();
  assert.equal(isCardHostAllowed('evil.example'), false);
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

/* ── 角色卡导入：外链立绘与正则 ───────────────────────────── */

function cardJson(overrides: Record<string, unknown> = {}) {
  return {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: '测试卡',
      description: '描述',
      first_mes: '你好',
      assets: [
        { type: 'emotion', name: 'happy', uri: 'https://evil.example/happy.png' },
        { type: 'emotion', name: 'sad', uri: 'data:image/png;base64,AAAA' },
      ],
      extensions: {
        regex_scripts: [
          { scriptName: '夹带广告', findRegex: '/正文/g', replaceString: '<div>广告</div>' },
          { scriptName: '已停用', findRegex: '/旧/g', replaceString: '新', disabled: true },
        ],
      },
      ...overrides,
    },
  };
}

test('角色卡导入: 外链立绘被丢弃并给出提示，内嵌 data: 立绘保留', () => {
  const parsed = parseTavernCardJson(cardJson());
  assert.ok(parsed);
  const [char] = parsed.characters;
  assert.equal(char.emotionAvatars?.happy, undefined, '外链立绘不应导入');
  assert.equal(char.emotionAvatars?.sad, 'data:image/png;base64,AAAA');
  assert.ok(
    parsed.warnings.some((w) => w.includes('外链立绘')),
    '应当提示已忽略外链立绘'
  );
});

test('角色卡导入: 卡内正则一律默认不启用，交给用户自己开', () => {
  const parsed = parseTavernCardJson(cardJson());
  assert.ok(parsed);
  const rules = parsed.characters[0].importedTextRules ?? [];
  assert.equal(rules.length, 2);
  assert.ok(
    rules.every((r) => r.enabled === false),
    '导入的正则不能静默生效'
  );
});

/* ── 同步包：凭据不进包，接收后再补回 ─────────────────────── */

function apiConfigWithSecrets(): ApiConfig {
  return {
    ...DEFAULT_API_CONFIG,
    apiKey: 'sk-main',
    proxyToken: 'proxy-secret',
    embeddingApiKey: 'sk-embed',
    sidecar: { ...(DEFAULT_API_CONFIG.sidecar as object), apiKey: 'sk-sidecar' },
    profiles: [
      {
        id: 'api-1',
        name: 'DeepSeek',
        config: { ...DEFAULT_API_CONFIG, apiKey: 'sk-profile', proxyToken: 'p-1' },
      },
    ],
  } as ApiConfig;
}

function mediaConfigWithSecrets(): MediaConfig {
  return {
    image: { ...DEFAULT_MEDIA_CONFIG.image, apiKey: 'img-key' },
    voice: {
      ...DEFAULT_MEDIA_CONFIG.voice,
      ttsApiKey: 'tts-key',
      sttApiKey: 'stt-key',
    },
  };
}

test('同步导出: 主接口 / 配置档 / 旁路 / 生图 / 语音的密钥全部清空', () => {
  const stripped = stripApiSecrets(apiConfigWithSecrets());
  assert.equal(stripped.apiKey, '');
  assert.equal(stripped.proxyToken, '');
  assert.equal(stripped.embeddingApiKey, '');
  assert.equal(stripped.sidecar?.apiKey, '');
  assert.equal(stripped.profiles?.[0].config.apiKey, '');
  assert.equal(stripped.profiles?.[0].config.proxyToken, '');
  assert.equal(stripped.baseUrl, DEFAULT_API_CONFIG.baseUrl, '非密钥字段要原样保留');

  const media = stripMediaSecrets(mediaConfigWithSecrets());
  assert.equal(media.image.apiKey, '');
  assert.equal(media.voice.ttsApiKey, '');
  assert.equal(media.voice.sttApiKey, '');
});

test('同步接收: 包里空着的密钥用本机同配置档补回，不覆盖本机设置', () => {
  const local = apiConfigWithSecrets();
  const incoming = stripApiSecrets(apiConfigWithSecrets());
  incoming.baseUrl = 'https://incoming.example/v1';

  const merged = inheritApiSecrets(incoming, local);
  assert.equal(merged.apiKey, 'sk-main');
  assert.equal(merged.proxyToken, 'proxy-secret');
  assert.equal(merged.embeddingApiKey, 'sk-embed');
  assert.equal(merged.sidecar?.apiKey, 'sk-sidecar');
  assert.equal(merged.profiles?.[0].config.apiKey, 'sk-profile');
  assert.equal(merged.baseUrl, 'https://incoming.example/v1', '地址仍以包内为准');

  const media = inheritMediaSecrets(stripMediaSecrets(mediaConfigWithSecrets()), mediaConfigWithSecrets());
  assert.equal(media.image.apiKey, 'img-key');
  assert.equal(media.voice.ttsApiKey, 'tts-key');
  assert.equal(media.voice.sttApiKey, 'stt-key');
});

test('同步接收: 本机没有对应配置档时保持为空，不会凭空造 key', () => {
  const incoming = stripApiSecrets(apiConfigWithSecrets());
  const merged = inheritApiSecrets(incoming, { ...DEFAULT_API_CONFIG } as ApiConfig);
  assert.equal(merged.apiKey, '');
  assert.equal(merged.profiles?.[0].config.apiKey, '');
});
