import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_API_CONFIG, PRESET_CHARACTERS, PRESET_PERSONAS } from '../src/data/presets.ts';
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { testApiConnection } from '../src/components/settings/apiConnectionTest.ts';

test('replyLengthChars: normalizer clamps valid range and clears invalid/zero values', () => {
  const s1 = normalizePersistedState({ apiConfig: { ...DEFAULT_API_CONFIG, replyLengthChars: 350 } });
  assert.equal(s1.apiConfig.replyLengthChars, 350);

  const s2 = normalizePersistedState({ apiConfig: { ...DEFAULT_API_CONFIG, replyLengthChars: 20 } });
  assert.equal(s2.apiConfig.replyLengthChars, 60);

  const s3 = normalizePersistedState({ apiConfig: { ...DEFAULT_API_CONFIG, replyLengthChars: 99999 } });
  assert.equal(s3.apiConfig.replyLengthChars, 3000);

  const s4 = normalizePersistedState({ apiConfig: { ...DEFAULT_API_CONFIG, replyLengthChars: 0 } });
  assert.equal(s4.apiConfig.replyLengthChars, undefined);
});

test('replyLengthChars: buildPromptMessages injects length guidance only when positive', () => {
  const character = PRESET_CHARACTERS[0];
  const persona = PRESET_PERSONAS[0];

  const unlimited = buildPromptMessages({
    character,
    persona,
    history: [{ id: 'm1', role: 'user', content: '你好', timestamp: 1 }],
    apiConfig: { ...DEFAULT_API_CONFIG, replyLengthChars: undefined },
  });
  const unlimitedText = unlimited.messages.map((m) => m.content).join('\n');
  assert.equal(unlimitedText.includes('【回复篇幅】'), false);

  const bounded = buildPromptMessages({
    character,
    persona,
    history: [{ id: 'm1', role: 'user', content: '你好', timestamp: 1 }],
    apiConfig: { ...DEFAULT_API_CONFIG, replyLengthChars: 350 },
  });
  const boundedText = bounded.messages.map((m) => m.content).join('\n');
  assert.ok(boundedText.includes('【回复篇幅】'));
  assert.ok(boundedText.includes('252–350 字'));
});

test('testApiConnection: validates URL, key, model before hitting network', async () => {
  const badUrl = await testApiConnection({ ...DEFAULT_API_CONFIG, baseUrl: 'not-a-url' });
  assert.equal(badUrl.ok, false);
  assert.ok(badUrl.title.includes('格式有误'));

  const missingKey = await testApiConnection({
    ...DEFAULT_API_CONFIG,
    baseUrl: 'https://relay.example.com/v1',
    apiKey: '  ',
    model: 'gpt-4o-mini',
  });
  assert.equal(missingKey.ok, false);
  assert.ok(missingKey.title.includes('缺少 API Key'));

  const missingModel = await testApiConnection({
    ...DEFAULT_API_CONFIG,
    baseUrl: 'http://127.0.0.1:1234/v1',
    apiKey: '',
    model: ' ',
  });
  assert.equal(missingModel.ok, false);
  assert.ok(missingModel.title.includes('未填写模型'));
});

test('testApiConnection: reports success latency and diagnoses 404 / CORS / 401', async () => {
  const okRes = await testApiConnection(
    { ...DEFAULT_API_CONFIG, baseUrl: 'https://relay.example.com/v1', apiKey: 'sk-test', model: 'deepseek-chat' },
    { requester: async () => 'ok' }
  );
  assert.equal(okRes.ok, true);
  assert.ok(okRes.title.includes('对话连接成功'));
  assert.equal(okRes.replyPreview, 'ok');

  const notFound = await testApiConnection(
    { ...DEFAULT_API_CONFIG, baseUrl: 'https://relay.example.com', apiKey: 'sk-test', model: 'gpt-4o' },
    { requester: async () => { throw new Error('API 404: Not Found'); } }
  );
  assert.equal(notFound.ok, false);
  assert.equal(notFound.suggestV1Url, 'https://relay.example.com/v1');

  const corsErr = await testApiConnection(
    { ...DEFAULT_API_CONFIG, baseUrl: 'https://relay.example.com/v1', apiKey: 'sk-test', model: 'gpt-4o' },
    { requester: async () => { throw new TypeError('Failed to fetch'); } }
  );
  assert.equal(corsErr.ok, false);
  assert.ok(corsErr.title.includes('跨域') || corsErr.title.includes('连不上'));

  const authErr = await testApiConnection(
    { ...DEFAULT_API_CONFIG, baseUrl: 'https://relay.example.com/v1', apiKey: 'sk-bad', model: 'gpt-4o' },
    { requester: async () => { throw new Error('接口错误 (401): invalid_api_key'); } }
  );
  assert.equal(authErr.ok, false);
  assert.ok(authErr.title.includes('401'));
});
