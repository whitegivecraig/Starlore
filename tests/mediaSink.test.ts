import assert from 'node:assert/strict';
import test from 'node:test';
import type { PersistedState } from '../src/store/useAppStore.ts';
import {
  MEDIA_REF_PREFIX,
  collectMediaRefs,
  collectMediaValues,
  expandMediaInState,
  hashMediaValue,
  isMediaRef,
  sinkMediaInState,
} from '../src/utils/mediaVault.ts';

const bigPng = `data:image/png;base64,${'A'.repeat(5000)}`;
const bigPngCopy = `data:image/png;base64,${'A'.repeat(5000)}`;
const bigMp3 = `data:audio/mpeg;base64,${'B'.repeat(6000)}`;
const smallIcon = 'data:image/png;base64,AAAA';
const remote = 'https://cdn.example.com/bgm.mp3';

function makeState(): PersistedState {
  return {
    characters: [
      {
        id: 'c1',
        name: '林晚',
        avatar: bigPng,
        tagline: '',
        personality: '',
        scenario: '',
        speakingStyle: '',
        firstMessage: '你好',
        exampleDialogue: '',
        createdAt: 1,
        emotionAvatars: { happy: bigPngCopy, neutral: smallIcon },
        bgmUrl: bigMp3,
      },
    ],
    worldbooks: [
      {
        id: 'wb1',
        name: '雾港',
        globalLore: '',
        entries: [],
        bgmUrl: bigMp3,
      },
    ],
    personas: [{ id: 'p1', name: '旅人', avatar: bigPng, description: '' }],
    sessions: [
      {
        id: 's1',
        title: '初遇',
        characterId: 'c1',
        personaId: 'p1',
        createdAt: 1,
        updatedAt: 1,
        messages: [
          {
            id: 'm1',
            role: 'assistant',
            content: '你好',
            timestamp: 1,
            image: { url: bigPng, prompt: '雨夜', createdAt: 1 },
          },
          {
            id: 'm2',
            role: 'user',
            content: '远程图不沉降',
            timestamp: 2,
            image: { url: remote, prompt: '', createdAt: 2 },
          },
        ],
      },
    ],
    summaries: [],
    activeSessionId: 's1',
    apiConfig: {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
      temperature: 0.7,
      maxTokens: 1000,
      contextWindow: 20,
      systemDirective: '',
    },
    mediaConfig: {
      image: { baseUrl: '', apiKey: '', model: '', size: '1024x1024', stylePrompt: '', autoPrompt: true },
      voice: {
        ttsBaseUrl: '',
        ttsApiKey: '',
        ttsModel: '',
        ttsVoice: 'alloy',
        ttsSpeed: 1,
        autoRead: false,
        autoInferVoice: true,
        sttBaseUrl: '',
        sttApiKey: '',
        sttModel: '',
      },
    },
    balance: null,
    textRules: [],
  };
}

test('mediaVault: 确认过的媒体被剥离为引用，未确认的只登记不剥离', () => {
  const state = makeState();
  const hash = hashMediaValue(bigPng);

  // 第一轮：什么都没确认 → 不剥离，但能登记到待落盘媒体
  const first = sinkMediaInState(state, { canSink: () => false });
  assert.equal(first.refCount, 0);
  assert.equal(first.state, state, '无剥离时应原样返回同一对象');
  assert.deepEqual(
    new Set(Object.keys(first.discovered)),
    new Set([hash, hashMediaValue(bigMp3)])
  );
  assert.equal(first.discovered[hash], bigPng);

  // 第二轮：确认后的哈希被剥离，小图标 / 远程地址 / 已确认之外的媒体保持原样
  const confirmed = new Set(Object.keys(first.discovered));
  const second = sinkMediaInState(state, { canSink: (h) => confirmed.has(h) });
  assert.ok(second.refCount > 0);
  assert.notEqual(second.state, state);
  assert.equal(second.state.characters[0].avatar, `${MEDIA_REF_PREFIX}${hash}`);
  assert.equal(second.state.characters[0].bgmUrl, `${MEDIA_REF_PREFIX}${hashMediaValue(bigMp3)}`);
  assert.equal(second.state.characters[0].emotionAvatars?.neutral, smallIcon);
  assert.equal(second.state.worldbooks[0].bgmUrl, `${MEDIA_REF_PREFIX}${hashMediaValue(bigMp3)}`);
  assert.equal(second.state.personas[0].avatar, `${MEDIA_REF_PREFIX}${hash}`);
  assert.equal(second.state.sessions[0].messages[0].image?.url, `${MEDIA_REF_PREFIX}${hash}`);
  assert.equal(second.state.sessions[0].messages[1].image?.url, remote);
  assert.equal(second.state.sessions[0].messages[0].content, '你好');
  assert.deepEqual(Object.keys(second.discovered), []);
});

test('mediaVault: 回填与收集引用互为逆操作', () => {
  const state = makeState();
  const first = sinkMediaInState(state, { canSink: () => false });
  const slim = sinkMediaInState(state, { canSink: () => true }).state;
  const pool = Object.fromEntries(Object.entries(first.discovered));

  const restored = expandMediaInState(slim, pool);
  assert.equal(restored.characters[0].avatar, bigPng);
  assert.equal(restored.characters[0].emotionAvatars?.happy, bigPng);
  assert.equal(restored.sessions[0].messages[0].image?.url, bigPng);
  assert.equal(restored.worldbooks[0].bgmUrl, bigMp3);

  const refs = collectMediaRefs(slim);
  assert.equal(refs.length, 2);
  assert.ok(refs.includes(hashMediaValue(bigPng)));
  assert.ok(refs.includes(hashMediaValue(bigMp3)));
  assert.deepEqual(collectMediaRefs(state), []);
});

test('mediaVault: 阈值之下的 data URL 不沉降，未知引用的脏数据保持原样', () => {
  const state = makeState();
  const unknownRef = `${MEDIA_REF_PREFIX}${'f'.repeat(64)}`;
  state.characters[0].avatar = smallIcon;
  state.characters[0].bgmUrl = unknownRef;
  state.sessions[0].messages[0].image = { url: smallIcon, prompt: '', createdAt: 1 };

  const sunk = sinkMediaInState(state, { canSink: () => true, minLength: 6500 });
  assert.equal(sunk.refCount, 0);
  assert.equal(sunk.state.characters[0].avatar, smallIcon);

  const restored = expandMediaInState(sunk.state, {});
  assert.equal(restored.characters[0].bgmUrl, unknownRef, '未命中媒体池的引用原样保留');
  assert.equal(restored.sessions[0].messages[0].image?.url, smallIcon);
});

test('mediaVault: 收集媒体值时去重且不返回引用与远程地址', () => {
  const state = makeState();
  state.characters[0].emotionAvatars = { happy: bigPng, sad: bigPng };
  const values = collectMediaValues(state);
  assert.equal(values.filter((v) => v === bigPng).length, 1);
  assert.ok(!values.includes(remote));
  assert.ok(values.includes(bigMp3));
});

test('mediaVault: 哈希稳定且引用判定严格', () => {
  assert.equal(hashMediaValue(bigPng), hashMediaValue(bigPngCopy));
  assert.equal(isMediaRef(`${MEDIA_REF_PREFIX}abc`), true);
  assert.equal(isMediaRef(bigPng), false);
  assert.equal(isMediaRef('media://sha256/'), false);
});
