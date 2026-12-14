/**
 * AppStore 订阅粒度拆分回归测试。
 *
 * 模拟 `useChatGeneration` 每 48ms 的流式刷帧（只改某条消息内容，sessions /
 * activeSession.messages 引用变化，其余切片字段引用不变），验证：
 * 1. Config / Actions / Entities 三个派生切片的 value 引用保持 Object.is 相等；
 * 2. Sessions 切片按预期更新，完整 Context 字段集合与拆分前一致；
 * 3. 修改配置 / 实体时只有对应切片失效。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assembleAppStoreValue,
  buildActionsSlice,
  buildConfigSlice,
  buildEntitiesSlice,
  buildSessionsSlice,
  type AppActionsSlice,
  type AppConfigSlice,
  type AppEntitiesSlice,
  type AppSessionsSlice,
  type AppStoreContextValue,
  type PendingDelete,
  type PersistedState,
} from '../src/store/useAppStore.ts';
import {
  createConfigActions,
  createEntityActions,
  createSessionActions,
  createSyncActions,
  type ActionContext,
} from '../src/store/domains/actionBundles.ts';
import { updateMessageContentInState } from '../src/store/domains/sessionActions.ts';
import { upsertCharacterInState } from '../src/store/domains/characterActions.ts';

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
        worldbookId: 'wb1',
        createdAt: 1,
      },
      {
        id: 'c2',
        name: '老周',
        avatar: '🧔',
        tagline: '',
        personality: '',
        scenario: '',
        speakingStyle: '',
        firstMessage: '来了',
        exampleDialogue: '',
        createdAt: 2,
      },
    ],
    worldbooks: [
      { id: 'wb1', name: '星港', description: '', entries: [], createdAt: 1, updatedAt: 1 },
    ],
    personas: [{ id: 'p1', name: '旅人', avatar: '🧑', description: '' }],
    sessions: [
      {
        id: 's1',
        title: '初遇',
        characterId: 'c1',
        personaId: 'p1',
        worldbookId: 'wb1',
        castIds: ['c2'],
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
      apiKey: 'sk-test',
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
    actionBarPrefs: { order: [], hidden: [] },
    extensions: [],
    seededPresetIds: ['preset-1'],
  };
}

type ChatSession = PersistedState['sessions'][number];
type StoredCharacter = PersistedState['characters'][number];
type StoredPersona = PersistedState['personas'][number];
type StoredWorldbook = PersistedState['worldbooks'][number];

interface Actives {
  activeSession: ChatSession;
  activeCharacter: StoredCharacter;
  activePersona: StoredPersona;
  activeWorldbook: StoredWorldbook | undefined;
  activeSessionCast: StoredCharacter[];
}

/**
 * 复刻 Provider 里 active* 的 useMemo 依赖口径：逐字段只在输入引用变化时重算，
 * 否则复用上一版对象。纯函数每帧重算会产出新的 cast 数组，误判 EntitiesContext 稳定性。
 */
function createActivesDeriver(): (state: PersistedState) => Actives {
  let prevInputs: {
    sessions: PersistedState['sessions'];
    activeSessionId: string;
    characters: PersistedState['characters'];
    characterId: string;
    personas: PersistedState['personas'];
    personaId: string;
    worldbooks: PersistedState['worldbooks'];
    worldbookId: string | undefined;
    castIds: readonly string[] | undefined;
  } | null = null;
  let activeSession: ChatSession | null = null;
  let activeCharacter: StoredCharacter | null = null;
  let activePersona: StoredPersona | null = null;
  let activeWorldbook: StoredWorldbook | undefined;
  let hasWorldbook = false;
  let activeSessionCast: StoredCharacter[] | null = null;

  return (state: PersistedState): Actives => {
    const session =
      state.sessions.find((s) => s.id === state.activeSessionId) || state.sessions[0];
    const inputs = {
      sessions: state.sessions,
      activeSessionId: state.activeSessionId,
      characters: state.characters,
      characterId: session.characterId,
      personas: state.personas,
      personaId: session.personaId,
      worldbooks: state.worldbooks,
      worldbookId: session.worldbookId,
      castIds: session.castIds,
    };
    const unchanged = (key: keyof typeof inputs) =>
      prevInputs !== null && prevInputs[key] === inputs[key];

    if (!unchanged('sessions') || !unchanged('activeSessionId') || activeSession === null) {
      activeSession = session;
    }
    if (!unchanged('characters') || !unchanged('characterId') || activeCharacter === null) {
      activeCharacter =
        state.characters.find((c) => c.id === session.characterId) || state.characters[0];
    }
    if (!unchanged('personas') || !unchanged('personaId') || activePersona === null) {
      activePersona =
        state.personas.find((p) => p.id === session.personaId) || state.personas[0];
    }
    if (
      !unchanged('worldbooks') ||
      !unchanged('worldbookId') ||
      !unchanged('characterId') ||
      !hasWorldbook
    ) {
      activeWorldbook = state.worldbooks.find(
        (w) => w.id === (session.worldbookId ?? activeCharacter?.worldbookId)
      );
      hasWorldbook = true;
    }
    if (
      !unchanged('castIds') ||
      !unchanged('characters') ||
      !unchanged('characterId') ||
      activeSessionCast === null
    ) {
      activeSessionCast = (session.castIds ?? [])
        .map((id) => state.characters.find((c) => c.id === id))
        .filter((c): c is StoredCharacter => !!c && c.id !== activeCharacter?.id);
    }

    prevInputs = inputs;
    return {
      activeSession: activeSession!,
      activeCharacter: activeCharacter!,
      activePersona: activePersona!,
      activeWorldbook,
      activeSessionCast: activeSessionCast!,
    };
  };
}

interface TickSlices {
  config: AppConfigSlice;
  actions: AppActionsSlice;
  entities: AppEntitiesSlice;
  sessions: AppSessionsSlice;
  full: AppStoreContextValue;
}

/**
 * 一次「Provider render」：先算 active*，再用 build*Slice 组装四个切片与完整 Context。
 * prev 用于复现 Provider 里的上一版切片引用缓存。
 */
function renderTick(
  state: PersistedState,
  pendingDelete: PendingDelete | null,
  actions: AppActionsSlice,
  storageError: string | null,
  prev: Partial<TickSlices> | null,
  derive: (state: PersistedState) => Actives
): TickSlices {
  const actives = derive(state);
  const config = buildConfigSlice(prev?.config ?? null, state, storageError);
  const entities = buildEntitiesSlice(prev?.entities ?? null, {
    characters: state.characters,
    worldbooks: state.worldbooks,
    personas: state.personas,
    summaries: state.summaries,
    activeCharacter: actives.activeCharacter,
    activePersona: actives.activePersona,
    activeWorldbook: actives.activeWorldbook,
    activeSessionCast: actives.activeSessionCast,
  });
  const sessions = buildSessionsSlice(prev?.sessions ?? null, {
    sessions: state.sessions,
    activeSessionId: state.activeSessionId,
    activeSession: actives.activeSession,
    pendingDelete,
  });
  const full = assembleAppStoreValue({
    state,
    ...actives,
    pendingDelete,
    actions,
    storageError,
  });
  return { config, actions, entities, sessions, full };
}

function makeActions(initial: PersistedState): AppActionsSlice {
  let current = initial;
  const ctx: ActionContext = {
    commitState: (updater) => {
      current = updater(current);
    },
    applyDomain: (fn) => {
      const { state, result } = fn(current);
      current = state;
      return result;
    },
    onPendingDelete: () => {},
  };
  const undoDelete = () => {};
  const dismissUndo = () => {};
  return buildActionsSlice(null, {
    session: createSessionActions(ctx),
    entity: createEntityActions(ctx),
    config: createConfigActions(ctx),
    sync: createSyncActions(ctx.commitState, () => current),
    undoDelete,
    dismissUndo,
  });
}

test('流式刷帧只改消息内容：config / actions / entities 切片引用保持稳定', () => {
  const state0 = makeState();
  const actions = makeActions(state0);
  const derive = createActivesDeriver();

  const tick0 = renderTick(state0, null, actions, null, null, derive);

  // 模拟 useChatGeneration 的 48ms 刷帧：仅替换消息文本
  const state1 = updateMessageContentInState(state0, 's1', 'm2', '在吗？我回来了');
  assert.notEqual(state1, state0);
  assert.notEqual(state1.sessions, state0.sessions);
  assert.notEqual(state1.sessions[0].messages, state0.sessions[0].messages);
  // 低频字段引用没被动过
  assert.equal(state1.apiConfig, state0.apiConfig);
  assert.equal(state1.mediaConfig, state0.mediaConfig);
  assert.equal(state1.balance, state0.balance);
  assert.equal(state1.textRules, state0.textRules);
  assert.equal(state1.extensions, state0.extensions);
  assert.equal(state1.seededPresetIds, state0.seededPresetIds);
  assert.equal(state1.characters, state0.characters);
  assert.equal(state1.worldbooks, state0.worldbooks);
  assert.equal(state1.personas, state0.personas);
  assert.equal(state1.summaries, state0.summaries);

  const tick1 = renderTick(state1, null, actions, null, tick0, derive);

  assert.ok(Object.is(tick0.config, tick1.config), 'ConfigContext value 不应随消息内容变化');
  assert.ok(Object.is(tick0.actions, tick1.actions), 'ActionsContext value 不应随消息内容变化');
  assert.ok(Object.is(tick0.entities, tick1.entities), 'EntitiesContext value 不应随消息内容变化');
  // 存档切片按预期更新，且 activeSession 指向新会话对象
  assert.ok(!Object.is(tick0.sessions, tick1.sessions));
  assert.ok(!Object.is(tick0.sessions.activeSession, tick1.sessions.activeSession));
  assert.equal(tick1.sessions.activeSession.messages[1].content, '在吗？我回来了');
  // entities 内容也保持最新（角色等引用未变）
  assert.equal(tick1.entities.activeCharacter.id, 'c1');
  assert.equal(tick1.entities.activeSessionCast.length, 1);
});

test('actions 切片的所有回调引用在多次刷帧间绝对稳定', () => {
  const state0 = makeState();
  const actions = makeActions(state0);
  const derive = createActivesDeriver();
  const tick0 = renderTick(state0, null, actions, null, null, derive);

  let state = state0;
  for (let i = 0; i < 5; i += 1) {
    state = updateMessageContentInState(state, 's1', 'm1', `第 ${i} 帧`);
    const tick = renderTick(state, null, actions, null, tick0, derive);
    assert.ok(Object.is(tick.actions, tick0.actions));
    for (const key of Object.keys(tick0.actions)) {
      assert.ok(
        Object.is(
          (tick.actions as unknown as Record<string, unknown>)[key],
          (tick0.actions as unknown as Record<string, unknown>)[key]
        ),
        `action ${key} 引用应稳定`
      );
    }
  }
});

test('修改配置 / 实体只让对应切片失效，其余切片保持稳定', () => {
  const state0 = makeState();
  const actions = makeActions(state0);
  const derive = createActivesDeriver();
  const tick0 = renderTick(state0, null, actions, null, null, derive);

  // 配置变化（例如查余额写回 balance）
  const state1: PersistedState = {
    ...state0,
    balance: { total: 100, currency: 'USD' } as PersistedState['balance'],
  };
  const tick1 = renderTick(state1, null, actions, null, tick0, derive);
  assert.ok(!Object.is(tick0.config, tick1.config), 'balance 变化应更新 ConfigContext');
  assert.ok(Object.is(tick0.actions, tick1.actions));
  assert.ok(Object.is(tick0.entities, tick1.entities));

  // 实体变化（保存角色卡）
  const state2 = upsertCharacterInState(state1, {
    id: 'c1',
    name: '林晚（改）',
    avatar: '🌙',
    tagline: '',
    personality: '',
    scenario: '',
    speakingStyle: '',
    firstMessage: '你好',
    exampleDialogue: '',
    createdAt: 1,
  });
  const tick2 = renderTick(state2, null, actions, null, tick1, derive);
  assert.ok(!Object.is(tick1.entities, tick2.entities), '角色卡变化应更新 EntitiesContext');
  assert.ok(Object.is(tick1.config, tick2.config), '实体变化不应波及 ConfigContext');
  assert.ok(Object.is(tick1.actions, tick2.actions));
  assert.ok(Object.is(tick1.sessions, tick2.sessions));
});

test('assembleAppStoreValue 字段集合与拆分前的 useAppStore() 完全一致', () => {
  const state = makeState();
  const actions = makeActions(state);
  const derive = createActivesDeriver();
  const tick = renderTick(state, null, actions, '存储空间不足', null, derive);
  const full = tick.full;

  const persistedKeys = [
    'characters',
    'worldbooks',
    'personas',
    'sessions',
    'summaries',
    'activeSessionId',
    'apiConfig',
    'mediaConfig',
    'balance',
    'textRules',
    'actionBarPrefs',
    'extensions',
    'seededPresetIds',
  ];
  const derivedKeys = [
    'activeSession',
    'activeCharacter',
    'activePersona',
    'activeWorldbook',
    'activeSessionCast',
    'pendingDelete',
    'storageError',
  ];
  const actionKeys = [
    // session
    'createSession',
    'branchSessionFromMessage',
    'switchSession',
    'updateSessionMeta',
    'markPlotGoalsDone',
    'deleteSession',
    'appendMessage',
    'updateMessageContent',
    'switchMessageSwipe',
    'dropMessageSwipe',
    'deleteMessage',
    'setMessageImage',
    'clearAllImages',
    'updateSessionVariables',
    'updateWorldState',
    'setMessageVisibility',
    // entity
    'addSummary',
    'updateSummary',
    'deleteSummary',
    'upsertCharacter',
    'setCharacterVoiceProfile',
    'deleteCharacter',
    'registerStoryCharacters',
    'importCharacters',
    'upsertWorldbook',
    'deleteWorldbook',
    'importWorldbooks',
    'registerWorldbookPlaces',
    'importStory',
    'importSessionBundle',
    'upsertPersona',
    'deletePersona',
    // config
    'updateApiConfig',
    'createApiProfile',
    'selectApiProfile',
    'renameCurrentApiProfile',
    'removeApiProfile',
    'setTextRules',
    'setActionBarPrefs',
    'updateMediaConfig',
    'setBalance',
    'upsertExtension',
    'toggleExtension',
    'deleteExtension',
    // sync
    'exportAllData',
    'exportSyncBundle',
    'prepareSyncPayload',
    'importAllData',
    'applySyncBundle',
    'applySyncDeltaToStore',
    // undo
    'undoDelete',
    'dismissUndo',
  ];

  const expected = [...persistedKeys, ...derivedKeys, ...actionKeys].sort();
  assert.deepEqual(Object.keys(full).sort(), expected);
  assert.equal(full.storageError, '存储空间不足');
  assert.equal(full.pendingDelete, null);
  assert.equal(full.activeSession.id, 's1');
  assert.equal(full.activeWorldbook?.id, 'wb1');
  // 所有 action 都必须真的挂在完整 Context 上
  for (const key of actionKeys) {
    assert.equal(
      (full as unknown as Record<string, unknown>)[key],
      (actions as unknown as Record<string, unknown>)[key],
      `useAppStore() 缺少或错配 action: ${key}`
    );
  }
});

test('细分 Hook 切片字段齐全：config / entities / sessions 覆盖约定的键', () => {
  const state = makeState();
  const actions = makeActions(state);
  const derive = createActivesDeriver();
  const tick = renderTick(state, null, actions, null, null, derive);

  assert.deepEqual(Object.keys(tick.config).sort(), [
    'actionBarPrefs',
    'apiConfig',
    'balance',
    'extensions',
    'mediaConfig',
    'seededPresetIds',
    'storageError',
    'textRules',
  ]);

  assert.deepEqual(Object.keys(tick.entities).sort(), [
    'activeCharacter',
    'activePersona',
    'activeSessionCast',
    'activeWorldbook',
    'characters',
    'personas',
    'summaries',
    'worldbooks',
  ]);

  assert.deepEqual(Object.keys(tick.sessions).sort(), [
    'activeSession',
    'activeSessionId',
    'pendingDelete',
    'sessions',
  ]);
});
