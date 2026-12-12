import assert from 'node:assert/strict';
import test from 'node:test';
import type { PersistedState } from '../src/store/useAppStore.ts';
import type { ActionContext } from '../src/store/domains/actionBundles.ts';
import {
  createConfigActions,
  createEntityActions,
  createSessionActions,
} from '../src/store/domains/actionBundles.ts';
import type { PendingDelete } from '../src/store/useAppStore.ts';

function makeState(): PersistedState {
  return {
    characters: [
      {
        id: 'c1',
        name: '林晚',
        avatar: '🌙',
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
    personas: [{ id: 'p1', name: '旅人', avatar: '🧑', description: '' }],
    sessions: [
      {
        id: 's1',
        title: '初遇',
        characterId: 'c1',
        personaId: 'p1',
        createdAt: 1,
        updatedAt: 1,
        messages: [
          { id: 'm1', role: 'assistant', content: '你好', timestamp: 1 },
          { id: 'm2', role: 'user', content: '在吗', timestamp: 2 },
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
      image: {
        baseUrl: '',
        apiKey: '',
        model: '',
        size: '1024x1024',
        stylePrompt: '',
        autoPrompt: true,
      },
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

function makeCtx(initial: PersistedState) {
  let current = initial;
  const pendings: PendingDelete[] = [];
  const ctx: ActionContext = {
    commitState: (updater) => {
      current = updater(current);
    },
    applyDomain: (fn) => {
      const { state, result } = fn(current);
      current = state;
      return result;
    },
    onPendingDelete: (pending) => {
      pendings.push(pending);
    },
  };
  return { ctx, pendings, get: () => current };
}

test('actionBundles: 会话域负责新建、改元信息与删除撤销快照', () => {
  const { ctx, pendings, get } = makeCtx(makeState());
  const sessionActions = createSessionActions(ctx);

  const created = sessionActions.createSession({ characterId: 'c1', title: '新章' });
  assert.equal(get().sessions.length, 2);
  assert.equal(get().activeSessionId, created.id);

  sessionActions.updateSessionMeta('s1', { title: '改名', sceneMode: 'multi' });
  const s1 = get().sessions.find((s) => s.id === 's1')!;
  assert.equal(s1.title, '改名');
  assert.equal(s1.sceneMode, 'multi');
  assert.ok(s1.updatedAt >= 1);

  sessionActions.deleteMessage('s1', 'm2');
  assert.equal(get().sessions.find((s) => s.id === 's1')!.messages.length, 1);
  assert.equal(pendings.length, 1);
  assert.equal(pendings[0].kind, 'message');
});

test('actionBundles: 战争迷雾与媒体配置按补丁合并', () => {
  const { ctx, get } = makeCtx(makeState());
  const sessionActions = createSessionActions(ctx);
  const configActions = createConfigActions(ctx);

  sessionActions.setMessageVisibility('s1', 'm1', ['c1']);
  assert.deepEqual(get().sessions[0].messages[0].visibleToCharacterIds, ['c1']);
  sessionActions.setMessageVisibility('s1', 'm1', undefined);
  assert.equal(get().sessions[0].messages[0].visibleToCharacterIds, undefined);

  configActions.updateMediaConfig({ image: { model: 'seedream' }, voice: { autoRead: true } });
  assert.equal(get().mediaConfig.image.model, 'seedream');
  assert.equal(get().mediaConfig.image.size, '1024x1024');
  assert.equal(get().mediaConfig.voice.autoRead, true);
});

test('actionBundles: 实体域与扩展增删改保持引用稳定', () => {
  const { ctx, get } = makeCtx(makeState());
  const entityActions = createEntityActions(ctx);
  const configActions = createConfigActions(ctx);

  entityActions.addSummary({ sessionId: 's1', content: '前情', fromMessageId: 'm1' });
  assert.equal(get().summaries.length, 1);

  configActions.upsertExtension({
    id: 'ext-1',
    name: '状态栏',
    version: '1.0.0',
    description: '',
    mount: 'side-panel',
    enabled: true,
    permissions: [],
    html: '<p>ok</p>',
    updatedAt: 1,
  });
  configActions.toggleExtension('ext-1');
  assert.equal(get().extensions?.[0].enabled, false);
  configActions.deleteExtension('ext-1');
  assert.deepEqual(get().extensions, []);
});
