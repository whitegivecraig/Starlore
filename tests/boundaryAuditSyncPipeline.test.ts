import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG, PRESET_PERSONAS } from '../src/data/presets.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';
import type { Character, ChatSession } from '../src/types/index.ts';
import {
  buildSyncBundle,
  clearSyncBaseline,
  loadSyncBaseline,
  mergePersistedState,
  saveSyncBaseline,
  unpackAndDecryptPayload,
} from '../src/utils/syncBundle.ts';
import { applySyncDelta, type SyncDelta } from '../src/utils/syncDelta.ts';
import { prepareSyncPayload } from '../src/utils/syncClient.ts';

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

const RELAY = 'https://relay.boundary.test';

const character: Character = {
  id: 'c1',
  name: '林夏',
  personality: '温和',
  scenario: '星港',
  speakingStyle: '轻声',
  firstMessage: '你好',
};

function session(id: string, contents: string[], updatedAt: number): ChatSession {
  return {
    id,
    title: id,
    characterId: 'c1',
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

function state(sessions: ChatSession[]): PersistedState {
  return {
    characters: [character],
    worldbooks: [],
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

test('同步链路: 首个全量包经加密通道到达对端后可完整还原', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);

  const sender = state([session('s1', ['开场', '回应', '推进'], 100)]);
  const prepared = await prepareSyncPayload(sender, { relayUrl: RELAY });
  assert.equal(prepared.kind, 'bundle');

  const { encryptAndPackPayload } = await import('../src/utils/syncBundle.ts');
  const packed = await encryptAndPackPayload(prepared.payload);
  const received = await unpackAndDecryptPayload(packed.payload, packed.keyStr);

  assert.equal('state' in received, true);
  if (!('state' in received)) return;
  assert.equal(received.state.sessions[0].messages.length, 3);
  assert.equal(received.state.characters[0].name, '林夏');
});

test('同步链路: 连续三轮增量只传变更会话，对端消息不重不漏', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);

  // 第一轮：两条会话全量
  let local = state([session('a', ['a1'], 10), session('b', ['b1'], 20)]);
  const first = await prepareSyncPayload(local, { relayUrl: RELAY });
  saveSyncBaseline(RELAY, first.nextManifest);

  let remote = mergePersistedState(state([]), (first.payload as never as { state: PersistedState }).state, {
    mode: 'overwrite',
  });

  // 第二轮：只改 a，b 不应出现在增量里
  local = JSON.parse(JSON.stringify(local)) as PersistedState;
  local.sessions[0].messages.push({ id: 'a-m1', role: 'assistant', content: 'a2', timestamp: 11 });
  local.sessions[0].updatedAt = 30;
  const second = await prepareSyncPayload(local, { relayUrl: RELAY });
  saveSyncBaseline(RELAY, second.nextManifest);
  assert.equal(second.kind, 'delta');
  const d2 = second.payload as SyncDelta;
  assert.deepEqual(d2.sessions.map((s) => s.id), ['a'], '只传改动过的会话');

  remote = applySyncDelta(remote, d2);
  assert.equal(remote.sessions.find((s) => s.id === 'a')!.messages.length, 2);
  assert.equal(remote.sessions.find((s) => s.id === 'b')!.messages.length, 1);

  // 第三轮：无任何改动 → 空增量，对端状态保持
  const third = await prepareSyncPayload(local, { relayUrl: RELAY });
  const d3 = third.payload as SyncDelta;
  assert.equal(d3.sessions.length, 0);
  const after = applySyncDelta(remote, d3);
  assert.equal(after.sessions.find((s) => s.id === 'a')!.messages.length, 2);
});

test('同步链路: 增量经加密通道往返后仍是增量，且合并结果一致', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);

  const base = state([session('x', ['一'], 1)]);
  const first = await prepareSyncPayload(base, { relayUrl: RELAY });
  saveSyncBaseline(RELAY, first.nextManifest);

  const changed = JSON.parse(JSON.stringify(base)) as PersistedState;
  changed.sessions[0].messages.push({ id: 'x-m1', role: 'assistant', content: '二', timestamp: 2 });
  changed.sessions[0].updatedAt = 2;

  const delta = await prepareSyncPayload(changed, { relayUrl: RELAY });
  const { encryptAndPackPayload } = await import('../src/utils/syncBundle.ts');
  const packed = await encryptAndPackPayload(delta.payload);
  const received = await unpackAndDecryptPayload(packed.payload, packed.keyStr);
  assert.equal((received as { format?: string }).format, 'starlore-sync-delta');

  const remote = mergePersistedState(
    state([]),
    (first.payload as never as { state: PersistedState }).state,
    { mode: 'overwrite' }
  );
  const merged = applySyncDelta(remote, received as SyncDelta);
  assert.equal(merged.sessions[0].messages.length, 2);
});

test('同步链路: 基准丢失（换设备 / 清缓存）时自动退回全量而不是发空增量', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);
  const local = state([session('only', ['内容'], 5)]);

  const prepared = await prepareSyncPayload(local, { relayUrl: RELAY });
  assert.equal(prepared.kind, 'bundle');
  assert.equal(prepared.baseUsed, false);
  assert.equal(loadSyncBaseline(RELAY), null, '准备阶段不应写入基准');
});

test('同步链路: 不含配图时增量与全量都不携带 image 字段', async () => {
  storage.clear();
  clearSyncBaseline(RELAY);

  const withImage = state([session('img', ['带图'], 1)]);
  withImage.sessions[0].messages[0].image = 'data:image/png;base64,AAA';

  const bundle = buildSyncBundle(withImage, false);
  assert.equal(bundle.state.sessions[0].messages[0].image, undefined);

  const prepared = await prepareSyncPayload(withImage, { relayUrl: RELAY, includeImages: false });
  assert.equal(prepared.payload.includesImages, false);
  if ('state' in prepared.payload) {
    assert.equal(prepared.payload.state.sessions[0].messages[0].image, undefined);
  }
});
