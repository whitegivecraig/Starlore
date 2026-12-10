import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG, PRESET_PERSONAS } from '../src/data/presets.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';
import type { Character, ChatSession, Worldbook } from '../src/types/index.ts';
import {
  buildSyncBundle,
  clearSyncBaseline,
  encryptAndPackPayload,
  isSyncDeltaPayload,
  loadSyncBaseline,
  mergePersistedState,
  parseSyncInput,
  parseSyncPayload,
  saveSyncBaseline,
  unpackAndDecryptBundle,
  unpackAndDecryptPayload,
  type SyncBundle,
} from '../src/utils/syncBundle.ts';
import { applySyncDelta, type SyncDelta } from '../src/utils/syncDelta.ts';
import { prepareSyncPayload } from '../src/utils/syncClient.ts';

// ── localStorage 垫片：Node 单测环境没有 Web Storage，基准持久化需要真实存取 ──
class MemoryStorage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, 'localStorage', {
  value: storage,
  configurable: true,
  writable: true,
});

const RELAY = 'https://sync.example.dev';

const character: Character = {
  id: 'c-delta',
  name: '星语测试角色',
  avatar: 'data:image/png;base64,AAA',
  tagline: '测试',
  personality: '冷静',
  scenario: '星港',
  speakingStyle: '简短',
  firstMessage: '你好',
};

const worldbook: Worldbook = {
  id: 'wb-delta',
  name: '星港世界书',
  globalLore: '星港总纲',
  entries: [
    {
      id: 'e1',
      title: '星港',
      keywords: ['星港'],
      content: '近地轨道港口。',
      enabled: true,
      alwaysActive: false,
    },
  ],
};

function makeSession(id: string, title: string, contents: string[], updatedAt: number): ChatSession {
  return {
    id,
    title,
    characterId: character.id,
    personaId: PRESET_PERSONAS[0].id,
    messages: contents.map((content, index) => ({
      id: `${id}-m${index}`,
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content,
      timestamp: updatedAt + index,
    })),
    updatedAt,
  };
}

function makeState(sessions: ChatSession[]): PersistedState {
  return {
    characters: [character],
    worldbooks: [worldbook],
    personas: [...PRESET_PERSONAS],
    sessions,
    summaries: [],
    activeSessionId: sessions[0]?.id ?? '',
    apiConfig: { ...DEFAULT_API_CONFIG, apiKey: 'sk-local-only' },
    mediaConfig: {
      image: { ...DEFAULT_MEDIA_CONFIG.image },
      voice: { ...DEFAULT_MEDIA_CONFIG.voice },
    },
    balance: null,
    textRules: [],
    extensions: [],
  };
}

function cloneState(state: PersistedState): PersistedState {
  return JSON.parse(JSON.stringify(state)) as PersistedState;
}

test('sync delta pipeline: 首次全量 → 单会话改动后只传增量并可安全合并', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);

  const sender = makeState([
    makeSession('sess-a', '主线', ['开场', '第一幕'], 1000),
    makeSession('sess-b', '支线', ['支线开场'], 2000),
  ]);

  // 1) 首次同步：没有基准 → 全量
  const first = await prepareSyncPayload(sender, { relayUrl: RELAY });
  assert.equal(first.kind, 'bundle');
  assert.equal(first.baseUsed, false);
  assert.equal(first.changedSessions, 2);
  assert.ok(!isSyncDeltaPayload(first.payload));

  const firstPacked = await encryptAndPackPayload(first.payload);
  const firstDecoded = await unpackAndDecryptPayload(firstPacked.payload, firstPacked.keyStr);
  assert.ok(!isSyncDeltaPayload(firstDecoded));

  // 接收端按全量路径导入
  const emptyReceiver = makeState([]);
  const receiverAfterFull = mergePersistedState(
    emptyReceiver,
    (firstDecoded as SyncBundle).state,
    { mode: 'overwrite' }
  );
  assert.equal(receiverAfterFull.sessions.length, 2);

  // 上传成功后才推进基准
  assert.equal(saveSyncBaseline(RELAY, first.nextManifest), true);
  const baseline = loadSyncBaseline(RELAY);
  assert.ok(baseline);
  assert.equal(Object.keys(baseline!.sessions).length, 2);

  // 2) 只改一个会话（追加一条消息 + 推进 updatedAt）
  const edited = cloneState(sender);
  const target = edited.sessions.find((s) => s.id === 'sess-a')!;
  target.messages.push({
    id: 'sess-a-m2',
    role: 'assistant',
    content: '第二幕',
    timestamp: 3000,
  });
  target.updatedAt = 3000;

  const second = await prepareSyncPayload(edited, { relayUrl: RELAY });
  assert.equal(second.kind, 'delta');
  assert.equal(second.baseUsed, true);
  assert.equal(second.changedSessions, 1);

  const deltaPayload = second.payload;
  assert.ok(isSyncDeltaPayload(deltaPayload));
  const delta = deltaPayload as SyncDelta;
  assert.equal(delta.format, 'starlore-sync-delta');
  assert.deepEqual(
    delta.sessions.map((s) => s.id),
    ['sess-a']
  );
  assert.equal(delta.deletedSessionIds.length, 0);
  assert.equal(delta.baseCreatedAt, baseline!.createdAt);

  // 3) 增量包走同一条加密通道，解密后仍被识别为 delta
  const packed = await encryptAndPackPayload(deltaPayload);
  const decoded = await unpackAndDecryptPayload(packed.payload, packed.keyStr);
  assert.ok(isSyncDeltaPayload(decoded));

  // 4) 安全合并：目标会话更新，另一个会话与本机凭据原样保留
  const sentinelKey = 'sk-keep-me-on-receiver';
  const receiverBefore = cloneState(receiverAfterFull);
  receiverBefore.apiConfig = { ...receiverBefore.apiConfig, apiKey: sentinelKey };
  const receiverAfterDelta = applySyncDelta(receiverBefore, decoded as SyncDelta);

  assert.equal(receiverAfterDelta.sessions.length, 2);
  const mergedA = receiverAfterDelta.sessions.find((s) => s.id === 'sess-a')!;
  assert.equal(mergedA.messages.length, 3);
  assert.equal(mergedA.messages[2].content, '第二幕');
  const untouchedB = receiverAfterDelta.sessions.find((s) => s.id === 'sess-b')!;
  assert.equal(untouchedB.updatedAt, 2000);
  assert.equal(receiverAfterDelta.apiConfig.apiKey, sentinelKey);
});

test('sync delta: 旧版全量包保持向后兼容，解析入口能区分两种载荷', async () => {
  const bundle = buildSyncBundle(
    makeState([makeSession('sess-legacy', '旧存档', ['开场'], 100)]),
    true
  );
  const json = JSON.stringify(bundle);

  // v0.3.6 时代的解析入口照旧可用
  const legacyParsed = parseSyncInput(json);
  assert.equal(legacyParsed.ok, true);
  assert.equal(legacyParsed.ok && legacyParsed.bundle.state.sessions.length, 1);

  // 统一入口识别为全量包
  const unified = parseSyncPayload(json);
  assert.equal(unified.ok, true);
  assert.ok(unified.ok && !isSyncDeltaPayload(unified.payload));

  // 增量包不会被旧入口当成全量包
  const deltaJson = JSON.stringify({
    schemaVersion: 2,
    format: 'starlore-sync-delta',
    exportedAt: 1,
    baseCreatedAt: null,
    includesImages: true,
    sessions: [],
    deletedSessionIds: [],
  });
  const deltaParsed = parseSyncPayload(deltaJson);
  assert.equal(deltaParsed.ok, true);
  assert.ok(deltaParsed.ok && isSyncDeltaPayload(deltaParsed.payload));

  const legacyOnDelta = parseSyncInput(deltaJson);
  assert.equal(legacyOnDelta.ok, false);
});

test('sync delta: 旧版解密入口遇到增量包时提示升级而不是静默失败', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);
  const sender = makeState([makeSession('sess-x', '主线', ['开场'], 10)]);
  const first = await prepareSyncPayload(sender, { relayUrl: RELAY });
  saveSyncBaseline(RELAY, first.nextManifest);

  const edited = cloneState(sender);
  edited.sessions[0].messages.push({
    id: 'sess-x-m1',
    role: 'assistant',
    content: '继续',
    timestamp: 20,
  });
  edited.sessions[0].updatedAt = 20;

  const second = await prepareSyncPayload(edited, { relayUrl: RELAY });
  const packed = await encryptAndPackPayload(second.payload);

  await assert.rejects(
    () => unpackAndDecryptBundle(packed.payload, packed.keyStr),
    /增量同步包/
  );
});

test('sync delta: 删除本地会话后增量携带删除集合，合并时只删对端已删除项', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);

  const sender = makeState([
    makeSession('sess-keep', '保留', ['开场'], 100),
    makeSession('sess-drop', '将删除', ['临时'], 200),
  ]);
  const first = await prepareSyncPayload(sender, { relayUrl: RELAY });
  const snapshot = loadSyncBaseline(RELAY);
  assert.equal(snapshot, null);
  saveSyncBaseline(RELAY, first.nextManifest);

  const receiver = mergePersistedState(makeState([]), (first.payload as SyncBundle).state, {
    mode: 'overwrite',
  });

  const afterDelete = cloneState(sender);
  afterDelete.sessions = afterDelete.sessions.filter((s) => s.id !== 'sess-drop');
  afterDelete.activeSessionId = 'sess-keep';

  const second = await prepareSyncPayload(afterDelete, { relayUrl: RELAY });
  assert.ok(isSyncDeltaPayload(second.payload));
  const delta = second.payload as SyncDelta;
  assert.deepEqual(delta.deletedSessionIds, ['sess-drop']);

  const merged = applySyncDelta(receiver, delta);
  assert.deepEqual(
    merged.sessions.map((s) => s.id),
    ['sess-keep']
  );
});

test('sync delta: 基准按中转通道隔离，换通道自动回退全量', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);
  clearSyncBaseline('');

  const state = makeState([makeSession('sess-ch', '通道', ['开场'], 100)]);

  const first = await prepareSyncPayload(state, { relayUrl: RELAY });
  saveSyncBaseline(RELAY, first.nextManifest);

  // 同一通道：走增量
  const sameChannel = await prepareSyncPayload(state, { relayUrl: RELAY });
  assert.equal(sameChannel.kind, 'delta');
  assert.equal(sameChannel.changedSessions, 0);

  // 另一条通道（含局域网内置中转）没有基准：回退全量
  const otherChannel = await prepareSyncPayload(state, { relayUrl: 'https://other.example' });
  assert.equal(otherChannel.kind, 'bundle');
  const lanChannel = await prepareSyncPayload(state, { relayUrl: '' });
  assert.equal(lanChannel.kind, 'bundle');

  // 尾部斜杠属于同一条通道，不应误判
  const trailingSlash = await prepareSyncPayload(state, { relayUrl: `${RELAY}/` });
  assert.equal(trailingSlash.kind, 'delta');
});

test('sync delta: 勾选强制全量时忽略已有基准', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);
  const state = makeState([makeSession('sess-f', '强制', ['开场'], 100)]);

  const first = await prepareSyncPayload(state, { relayUrl: RELAY });
  saveSyncBaseline(RELAY, first.nextManifest);
  assert.ok(loadSyncBaseline(RELAY));

  const forced = await prepareSyncPayload(state, { relayUrl: RELAY, forceFull: true });
  assert.equal(forced.kind, 'bundle');
  assert.equal(forced.baseUsed, false);
  assert.equal(forced.changedSessions, 1);
});

test('sync delta: 无改动时生成空增量，合并后状态不变', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);
  const state = makeState([makeSession('sess-e', '空增量', ['开场'], 100)]);

  const first = await prepareSyncPayload(state, { relayUrl: RELAY });
  saveSyncBaseline(RELAY, first.nextManifest);

  const second = await prepareSyncPayload(state, { relayUrl: RELAY });
  const delta = second.payload as SyncDelta;
  assert.equal(second.kind, 'delta');
  assert.equal(delta.sessions.length, 0);
  assert.equal(delta.characters.length, 0);

  const receiver = mergePersistedState(makeState([]), (first.payload as SyncBundle).state, {
    mode: 'overwrite',
  });
  const merged = applySyncDelta(receiver, delta);
  assert.equal(merged.sessions.length, 1);
  assert.deepEqual(
    merged.sessions.map((s) => s.messages.length),
    [1]
  );
});
