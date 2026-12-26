import assert from 'node:assert/strict';
import test from 'node:test';
import {
  IDB_MEDIA_PREFIX,
  createSerialBaselineWriter,
  createSerialWriteQueue,
  isStorableSession,
  mediaKeyFor,
  restoreSessionMedia,
  sanitizeStoredEntities,
  sanitizeStoredSessions,
  stripSessionMedia,
} from '../src/utils/persistGuards.ts';
import {
  loadLocalSnapshot,
  loadShardedState,
  saveLocalSnapshot,
  saveShardedState,
} from '../src/utils/persistStore.ts';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG } from '../src/data/defaults.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';
import type { ChatMessage, ChatSession } from '../src/types/index.ts';

/* ── 最小 fake IndexedDB：只实现 persistStore 用到的 readwrite/readonly 分片事务 ── */
type StoreMaps = Map<string, Map<unknown, unknown>>;

function makeFakeIndexedDb() {
  const dbs = new Map<string, StoreMaps>();

  function ensureDb(name: string): StoreMaps {
    let stores = dbs.get(name);
    if (!stores) {
      stores = new Map();
      dbs.set(name, stores);
    }
    return stores;
  }

  function makeDb(stores: StoreMaps) {
    return {
      objectStoreNames: { contains: (name: string) => stores.has(name) },
      createObjectStore: (name: string) => {
        if (!stores.has(name)) stores.set(name, new Map());
        return {};
      },
      transaction: (_names: string[], _mode: string) => {
        const tx = {
          oncomplete: null as null | (() => void),
          onerror: null as null | (() => void),
          onabort: null as null | (() => void),
          objectStore: (storeName: string) => {
            const map = stores.get(storeName) ?? new Map<unknown, unknown>();
            stores.set(storeName, map);
            const readReq = (result: unknown) => {
              const req = { result, onsuccess: null as null | (() => void), onerror: null as null | (() => void) };
              queueMicrotask(() => req.onsuccess?.());
              return req;
            };
            return {
              put: (value: unknown, key: unknown) => {
                map.set(key, value);
              },
              delete: (key: unknown) => {
                map.delete(key);
              },
              clear: () => {
                map.clear();
              },
              get: (key: unknown) => readReq(map.get(key)),
              getAll: () => readReq([...map.values()]),
              getAllKeys: () => readReq([...map.keys()]),
            };
          },
        };
        queueMicrotask(() => {
          try {
            tx.oncomplete?.();
          } catch {
            /* 模拟真实 IDB：回调抛错不会触发 onerror */
          }
        });
        return tx;
      },
    };
  }

  return {
    db(storeName: string) {
      return dbs.get('starlore')?.get(storeName);
    },
    open(name: string) {
      const stores = ensureDb(name);
      const req = {
        result: makeDb(stores),
        onupgradeneeded: null as null | (() => void),
        onsuccess: null as null | (() => void),
        onerror: null as null | (() => void),
        onblocked: null as null | (() => void),
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

function makeMessage(id: string, url?: string): ChatMessage {
  return {
    id,
    role: 'assistant',
    content: `msg-${id}`,
    timestamp: 1,
    ...(url ? { image: { url } } : {}),
  };
}

function makeSession(id: string, messages: ChatMessage[]): ChatSession {
  return {
    id,
    title: `会话 ${id}`,
    characterId: 'char-1',
    personaId: 'persona-1',
    messages,
    updatedAt: 1,
  };
}

function makeState(overrides: Partial<PersistedState> = {}): PersistedState {
  return {
    characters: [{ id: 'char-1', name: '测试角色' } as PersistedState['characters'][number]],
    worldbooks: [],
    personas: [{ id: 'persona-1', name: '旅人' } as PersistedState['personas'][number]],
    sessions: [makeSession('sess-1', [makeMessage('m1')])],
    summaries: [],
    activeSessionId: 'sess-1',
    apiConfig: DEFAULT_API_CONFIG,
    mediaConfig: DEFAULT_MEDIA_CONFIG,
    balance: null,
    textRules: [],
    ...overrides,
  };
}

/* ── 纯逻辑护栏 ─────────────────────────────────────────────────────────── */

test('persistGuards: sanitizeStoredSessions 剔除坏记录并按 id 去重，不拖垮整库读取', () => {
  const raw = [
    null,
    'not-an-object',
    { id: 'no-messages' },
    { id: '', messages: [] },
    { id: 'sess-a', messages: 'oops' },
    makeSession('sess-ok', [makeMessage('m1')]),
    { ...makeSession('sess-ok', [makeMessage('m2')]) },
    makeSession('sess-b', []),
  ];
  const cleaned = sanitizeStoredSessions(raw);
  assert.deepEqual(
    cleaned.map((s) => s.id),
    ['sess-ok', 'sess-b']
  );
  // 同 id 保留靠后的版本
  assert.equal(cleaned[0].messages[0].id, 'm2');
  assert.equal(isStorableSession({ id: 'x' }), false);
  assert.equal(isStorableSession(makeSession('x', [])), true);
});

test('persistGuards: sanitizeStoredEntities 丢弃非对象 / 缺 id / 重复项', () => {
  const cleaned = sanitizeStoredEntities<{ id: string; v?: number }>([
    { id: 'a', v: 1 },
    { id: 'a', v: 2 },
    { id: 5 },
    null,
    { v: 3 },
    { id: 'b', v: 4 },
  ]);
  assert.deepEqual(cleaned, [
    { id: 'a', v: 2 },
    { id: 'b', v: 4 },
  ]);
  assert.deepEqual(sanitizeStoredEntities(undefined), []);
  assert.deepEqual(sanitizeStoredEntities('nope'), []);
});

test('persistGuards: 配图剥离与还原往返无损，坏会话不抛错', () => {
  const dataUrl = `data:image/png;base64,${'A'.repeat(1200)}`;
  const session = makeSession('sess-img', [makeMessage('m1', dataUrl), makeMessage('m2')]);
  const { stripped, mediaEntries } = stripSessionMedia(session);
  assert.equal(mediaEntries.length, 1);
  assert.equal(mediaEntries[0].key, mediaKeyFor('sess-img', 'm1'));
  assert.equal(stripped.messages[0].image?.url, `${IDB_MEDIA_PREFIX}sess-img:m1`);
  assert.equal(stripped.messages[1].image, undefined);

  const mediaMap = new Map([[mediaEntries[0].key, dataUrl]]);
  const restored = restoreSessionMedia(stripped, mediaMap);
  assert.equal(restored.messages[0].image?.url, dataUrl);

  // 引用丢失时保持原样，不把 url 改成 undefined
  const missing = restoreSessionMedia(stripped, new Map());
  assert.equal(missing.messages[0].image?.url, `${IDB_MEDIA_PREFIX}sess-img:m1`);

  // 外部改坏的会话（messages 不是数组）不抛错
  const broken = { ...session, messages: 'broken' } as unknown as ChatSession;
  assert.equal(stripSessionMedia(broken).stripped, broken);
  assert.equal(restoreSessionMedia(broken, mediaMap), broken);
});

test('persistGuards: createSerialWriteQueue 严格串行，前一项失败不阻断后续', async () => {
  const schedule = createSerialWriteQueue();
  const events: string[] = [];
  const slow = schedule(async () => {
    await new Promise((r) => setTimeout(r, 10));
    events.push('slow');
    return 1;
  });
  const failing = schedule(async () => {
    events.push('fail');
    throw new Error('boom');
  });
  const after = schedule(async () => {
    events.push('after');
    return 3;
  });
  assert.equal(await slow, 1);
  await assert.rejects(failing, /boom/);
  assert.equal(await after, 3);
  assert.deepEqual(events, ['slow', 'fail', 'after']);
});

test('persistGuards: createSerialBaselineWriter 成功才推进基线，失败保留/清空旧基线', async () => {
  const ref: { current: string | null } = { current: 'loaded' };
  const calls: Array<{ prev: string | null; next: string }> = [];
  const writer = createSerialBaselineWriter(ref, async (prev, next) => {
    calls.push({ prev, next });
    await new Promise((r) => setTimeout(r, next === 'slow' ? 8 : 0));
    return next !== 'fail';
  });

  // 两个并发入队：第二个必须等第一个写完后，用新的已确认基线做 diff
  const [ok1, okFail] = await Promise.all([writer.diff('a', 1), writer.diff('fail', 2)]);
  assert.equal(ok1, true);
  assert.equal(okFail, false);
  assert.deepEqual(calls.slice(0, 2), [
    { prev: 'loaded', next: 'a' },
    { prev: 'a', next: 'fail' },
  ]);
  // 失败后基线仍是 a：下一次 diff 从 a 出发，而不是从失败的 fail 出发
  assert.equal(await writer.diff('b', 3), true);
  assert.deepEqual(calls[2], { prev: 'a', next: 'b' });

  // overwrite 成功推进基线（prev 恒为 null 表示全量覆盖）
  assert.equal(await writer.overwrite('full', 4), true);
  assert.deepEqual(calls[3], { prev: null, next: 'full' });
  assert.equal(ref.current, 'full');
  // overwrite 失败则清空基线，逼下一次全量重写
  assert.equal(await writer.overwrite('fail', 5), false);
  assert.equal(ref.current, null);
  assert.equal(await writer.diff('after-reset', 6), true);
  assert.deepEqual(calls[5], { prev: null, next: 'after-reset' });
  assert.equal(ref.current, 'after-reset');
});

/* ── localStorage 快照原子性 ───────────────────────────────────────────── */

test('persistStore: saveLocalSnapshot 写一半失败时回滚，不留下正文/时间戳错位', () => {
  const original = globalThis.localStorage;
  const store = new Map<string, string>();
  let failOnKey: string | null = null;
  const shim = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key === failOnKey) throw new Error('QuotaExceededError');
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: shim, configurable: true, writable: true });
  try {
    assert.equal(saveLocalSnapshot({ json: '{"v":1}', ts: 100 }), true);
    assert.deepEqual(loadLocalSnapshot(), { json: '{"v":1}', ts: 100 });

    // 正文写入成功、时间戳写入失败 → 回滚到旧正文 + 旧时间戳
    failOnKey = 'starlore_rp_state_ts_v1';
    assert.equal(saveLocalSnapshot({ json: '{"v":2}', ts: 200 }), false);
    assert.deepEqual(loadLocalSnapshot(), { json: '{"v":1}', ts: 100 });

    // 正文本身写不进去（配额满）时旧快照保持可用
    failOnKey = 'starlore_rp_state_v1';
    assert.equal(saveLocalSnapshot({ json: '{"v":3}', ts: 300 }), false);
    assert.deepEqual(loadLocalSnapshot(), { json: '{"v":1}', ts: 100 });
  } finally {
    if (original === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', { value: original, configurable: true, writable: true });
    }
  }
});

/* ── IndexedDB 分片读写加固 ───────────────────────────────────────────── */

test('persistStore: 脏会话不会让分片写入失败，也不会在读取时拖垮整库', async () => {
  const fake = makeFakeIndexedDb();
  Object.defineProperty(globalThis, 'indexedDB', { value: fake, configurable: true, writable: true });

  const valid = makeSession('sess-valid', [makeMessage('m1')]);
  const broken = { id: 'sess-broken', title: '坏会话', messages: 'not-an-array' } as unknown as ChatSession;
  const noId = { title: '缺 id', messages: [] } as unknown as ChatSession;

  const state = makeState({
    sessions: [valid, broken, noId],
    characters: [
      { id: 'char-1', name: '好角色' } as PersistedState['characters'][number],
      { name: '缺 id' } as PersistedState['characters'][number],
    ],
  });

  const saved = await saveShardedState(null, state, 1000);
  assert.equal(saved, true);

  const sessionMap = fake.db('sessions');
  assert.deepEqual([...(sessionMap?.keys() ?? [])], ['sess-valid']);
  const charMap = fake.db('characters');
  assert.deepEqual([...(charMap?.keys() ?? [])], ['char-1']);

  // 模拟旧库 / 手改留下的坏分片：读取时只跳过坏条目
  sessionMap?.set('sess-corrupt', { id: 'sess-corrupt', messages: 42 });
  charMap?.set('ghost', { name: '没有 id' });

  const loaded = await loadShardedState();
  assert.ok(loaded);
  assert.equal(loaded.ts, 1000);
  assert.deepEqual(
    loaded.state.sessions?.map((s) => s.id),
    ['sess-valid']
  );
  assert.deepEqual(
    loaded.state.characters?.map((c) => c.id),
    ['char-1']
  );

  // 第二次增量写入：基线里带脏会话也不报错，且只删除被移除的合法会话
  const second = makeState({ sessions: [makeSession('sess-2', [makeMessage('m2')])] });
  const saved2 = await saveShardedState(state, second, 2000);
  assert.equal(saved2, true);
  assert.ok(sessionMap?.has('sess-2'));
  assert.equal(sessionMap?.has('sess-valid'), false);

  const loaded2 = await loadShardedState();
  assert.ok(loaded2);
  assert.deepEqual(
    loaded2.state.sessions?.map((s) => s.id),
    ['sess-2']
  );
});