import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';
import {
  getActiveAutoTask,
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
  assert.equal(getActiveAutoTask(), 'card-refine');
  // 另一个不同 key 的自动任务也必须被阻塞
  assert.equal(tryAcquireAutoTask('session-summary'), false);
  // 非持有者不能释放锁
  releaseAutoTask('session-summary');
  assert.equal(getActiveAutoTask(), 'card-refine');
  // 持有者释放后才可重新获取
  releaseAutoTask('card-refine');
  assert.equal(getActiveAutoTask(), null);
  assert.equal(tryAcquireAutoTask('session-summary'), true);
  releaseAutoTask('session-summary');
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
      html_url: 'https://github.com/whitegivecraig/textai/releases/tag/v0.2.0',
      assets: [{ name: 'Starlore-Setup-x64.exe', browser_download_url: 'https://gh/setup.exe' }],
    },
    '0.2.0',
    'windows',
    'github'
  );
  assert.equal(gh?.hasUpdate, false);
  assert.equal(gh?.downloadUrl, 'https://gh/setup.exe');
});
