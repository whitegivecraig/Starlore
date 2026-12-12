import type { PersistedState } from '../store/useAppStore.ts';
import type { ChatMessage, ChatSession } from '../types/index.ts';

/**
 * 存档存储层：IndexedDB 分片增量存储为主 + localStorage 轻量同步兜底。
 *
 * 架构说明：
 * - v1 时代将全量 state 序列化为单条 JSON 存在 localStorage + IndexedDB (`snapshots/primary`)；
 * - 随着角色卡（含头像）、长剧情和场景配图增多，单次全量 JSON.stringify 会造成明显卡顿；
 * - v2 将 IndexedDB 拆分为多张表（meta / characters / worldbooks / personas / sessions / summaries / media），
 *   每次落盘基于 React 不可变引用对比做增量 put/delete，并将配图 Data URL 剥离到独立 media 表；
 * - localStorage 仅在小体积时做同步双写（保证关页不丢）；一旦触发 5MB 配额限制，自动降级为
 *   仅写轻量元信息，彻底避免主线程反复序列化大包。
 */

const DB_NAME = 'starlore';
const DB_VERSION = 2;

const LEGACY_STORE = 'snapshots';
const LEGACY_KEY = 'primary';

const STORE_META = 'meta';
const STORE_CHARACTERS = 'characters';
const STORE_WORLDBOOKS = 'worldbooks';
const STORE_PERSONAS = 'personas';
const STORE_SESSIONS = 'sessions';
const STORE_SUMMARIES = 'summaries';
const STORE_MEDIA = 'media';

const SHARD_STORES = [
  STORE_META,
  STORE_CHARACTERS,
  STORE_WORLDBOOKS,
  STORE_PERSONAS,
  STORE_SESSIONS,
  STORE_SUMMARIES,
  STORE_MEDIA,
] as const;

const IDB_MEDIA_PREFIX = '__idb_media__:';

/** 与旧版本保持同一个键，迁移与首屏同步渲染时兼容 */
const LS_KEY = 'starlore_rp_state_v1';
const LS_TS_KEY = 'starlore_rp_state_ts_v1';
const LS_OVERFLOW_KEY = 'starlore_rp_overflow_v1';

export interface Snapshot {
  json: string;
  /** 写入时间，用来判断 localStorage 与 IndexedDB 谁更新 */
  ts: number;
}

export interface ShardedLoadResult {
  state: Partial<PersistedState>;
  ts: number;
}

interface MetaRecord {
  activeSessionId: PersistedState['activeSessionId'];
  apiConfig: PersistedState['apiConfig'];
  mediaConfig: PersistedState['mediaConfig'];
  balance: PersistedState['balance'];
  textRules: PersistedState['textRules'];
  actionBarPrefs?: PersistedState['actionBarPrefs'];
  extensions?: PersistedState['extensions'];
  seededPresetIds?: PersistedState['seededPresetIds'];
  ts: number;
}

export function loadLocalSnapshot(): Snapshot | null {
  try {
    const json = localStorage.getItem(LS_KEY);
    if (!json) return null;
    const ts = Number(localStorage.getItem(LS_TS_KEY) || 0) || 0;
    return { json, ts };
  } catch {
    return null;
  }
}

export function hasLocalOverflowed(): boolean {
  try {
    return localStorage.getItem(LS_OVERFLOW_KEY) === '1';
  } catch {
    return false;
  }
}

export function markLocalOverflowed(overflowed: boolean): void {
  try {
    if (overflowed) {
      localStorage.setItem(LS_OVERFLOW_KEY, '1');
      // 腾出 localStorage 空间，避免后续写小配置也报配额错
      localStorage.removeItem(LS_KEY);
    } else {
      localStorage.removeItem(LS_OVERFLOW_KEY);
    }
  } catch {
    /* 存储被禁用时忽略 */
  }
}

/** 返回 false 表示配额已满或存储被禁用；调用方据此决定是否降级到纯分片模式 */
export function saveLocalSnapshot(snapshot: Snapshot): boolean {
  try {
    localStorage.setItem(LS_KEY, snapshot.json);
    localStorage.setItem(LS_TS_KEY, String(snapshot.ts));
    return true;
  } catch {
    return false;
  }
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

/** 打开数据库；隐私模式、被其他标签页阻塞、磁盘异常都可能让 open 永远不回调，这里直接超时放弃 */
function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      resolve(db);
    };
    const timer = setTimeout(() => finish(null), 1500);
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      clearTimeout(timer);
      finish(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LEGACY_STORE)) {
        db.createObjectStore(LEGACY_STORE);
      }
      for (const name of SHARD_STORES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name);
        }
      }
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      finish(request.result);
    };
    request.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    request.onblocked = () => {
      clearTimeout(timer);
      finish(null);
    };
  });
  return dbPromise;
}

/** 事务也可能因为标签页被挂起而迟迟不回调，给一个兜底时间 */
function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

function isExternalizableMediaUrl(url: string): boolean {
  return url.startsWith('data:') && url.length > 1024;
}

function mediaKeyFor(sessionId: string, msgId: string): string {
  return `${sessionId}:${msgId}`;
}

function stripSessionMedia(session: ChatSession): {
  stripped: ChatSession;
  mediaEntries: Array<{ key: string; url: string }>;
} {
  let changed = false;
  const mediaEntries: Array<{ key: string; url: string }> = [];
  const nextMessages: ChatMessage[] = session.messages.map((msg) => {
    const url = msg.image?.url;
    if (url && isExternalizableMediaUrl(url)) {
      changed = true;
      const key = mediaKeyFor(session.id, msg.id);
      mediaEntries.push({ key, url });
      return {
        ...msg,
        image: { ...msg.image!, url: `${IDB_MEDIA_PREFIX}${key}` },
      };
    }
    return msg;
  });
  if (!changed) {
    return { stripped: session, mediaEntries };
  }
  return {
    stripped: { ...session, messages: nextMessages },
    mediaEntries,
  };
}

function restoreSessionMedia(session: ChatSession, mediaMap: Map<string, string>): ChatSession {
  let changed = false;
  const nextMessages = session.messages.map((msg) => {
    const url = msg.image?.url;
    if (url && url.startsWith(IDB_MEDIA_PREFIX)) {
      const key = url.slice(IDB_MEDIA_PREFIX.length);
      const resolved = mediaMap.get(key);
      if (resolved) {
        changed = true;
        return {
          ...msg,
          image: { ...msg.image!, url: resolved },
        };
      }
    }
    return msg;
  });
  return changed ? { ...session, messages: nextMessages } : session;
}

function diffWriteStore<T extends { id: string }>(
  store: IDBObjectStore,
  prevList: T[] | undefined,
  nextList: T[]
): void {
  if (!prevList) {
    store.clear();
    for (const item of nextList) {
      store.put(item, item.id);
    }
    return;
  }
  if (prevList === nextList) return;
  const prevMap = new Map(prevList.map((item) => [item.id, item]));
  const nextIds = new Set(nextList.map((item) => item.id));
  for (const id of prevMap.keys()) {
    if (!nextIds.has(id)) {
      store.delete(id);
    }
  }
  for (const item of nextList) {
    if (prevMap.get(item.id) !== item) {
      store.put(item, item.id);
    }
  }
}

function diffWriteSessions(
  sessionStore: IDBObjectStore,
  mediaStore: IDBObjectStore,
  prevList: ChatSession[] | undefined,
  nextList: ChatSession[]
): void {
  if (!prevList) {
    sessionStore.clear();
    mediaStore.clear();
    for (const session of nextList) {
      const { stripped, mediaEntries } = stripSessionMedia(session);
      sessionStore.put(stripped, session.id);
      for (const entry of mediaEntries) {
        mediaStore.put(entry.url, entry.key);
      }
    }
    return;
  }
  if (prevList === nextList) return;

  const prevMap = new Map(prevList.map((s) => [s.id, s]));
  const nextIds = new Set(nextList.map((s) => s.id));

  for (const [id, prevSess] of prevMap.entries()) {
    if (!nextIds.has(id)) {
      sessionStore.delete(id);
      for (const msg of prevSess.messages) {
        if (msg.image?.url) {
          mediaStore.delete(mediaKeyFor(id, msg.id));
        }
      }
    }
  }

  for (const session of nextList) {
    const prevSess = prevMap.get(session.id);
    if (prevSess === session) continue;

    const prevMsgMap = prevSess
      ? new Map(prevSess.messages.map((m) => [m.id, m]))
      : new Map<string, ChatMessage>();
    const nextMsgIds = new Set(session.messages.map((m) => m.id));

    for (const [msgId, prevMsg] of prevMsgMap.entries()) {
      if (!nextMsgIds.has(msgId) && prevMsg.image?.url) {
        mediaStore.delete(mediaKeyFor(session.id, msgId));
      }
    }

    const { stripped, mediaEntries } = stripSessionMedia(session);
    const entryMap = new Map(mediaEntries.map((e) => [e.key, e.url]));

    for (const msg of session.messages) {
      const key = mediaKeyFor(session.id, msg.id);
      const prevMsg = prevMsgMap.get(msg.id);
      const newUrl = entryMap.get(key);
      if (newUrl) {
        if (!prevMsg || prevMsg.image?.url !== newUrl) {
          mediaStore.put(newUrl, key);
        }
      } else if (prevMsg?.image?.url && isExternalizableMediaUrl(prevMsg.image.url)) {
        mediaStore.delete(key);
      }
    }

    sessionStore.put(stripped, session.id);
  }
}

/** 分片增量写入 IndexedDB v2；prev 为 null 时执行全量覆盖写入 */
export async function saveShardedState(
  prev: PersistedState | null,
  next: PersistedState,
  ts: number
): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  return withTimeout(
    new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction([...SHARD_STORES], 'readwrite');
        const meta: MetaRecord = {
          activeSessionId: next.activeSessionId,
          apiConfig: next.apiConfig,
          mediaConfig: next.mediaConfig,
          balance: next.balance,
          textRules: next.textRules,
          actionBarPrefs: next.actionBarPrefs,
          extensions: next.extensions,
          seededPresetIds: next.seededPresetIds,
          ts,
        };
        tx.objectStore(STORE_META).put(meta, LEGACY_KEY);
        diffWriteStore(tx.objectStore(STORE_CHARACTERS), prev?.characters, next.characters);
        diffWriteStore(tx.objectStore(STORE_WORLDBOOKS), prev?.worldbooks, next.worldbooks);
        diffWriteStore(tx.objectStore(STORE_PERSONAS), prev?.personas, next.personas);
        diffWriteStore(tx.objectStore(STORE_SUMMARIES), prev?.summaries, next.summaries);
        diffWriteSessions(
          tx.objectStore(STORE_SESSIONS),
          tx.objectStore(STORE_MEDIA),
          prev?.sessions,
          next.sessions
        );

        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    }),
    3000,
    false
  );
}

/** 从 IndexedDB v2 分片读取并重组为完整状态；尚未迁移时返回 null */
export async function loadShardedState(): Promise<ShardedLoadResult | null> {
  const db = await openDb();
  if (!db) return null;
  return withTimeout(
    new Promise<ShardedLoadResult | null>((resolve) => {
      try {
        const tx = db.transaction([...SHARD_STORES], 'readonly');
        const metaReq = tx.objectStore(STORE_META).get(LEGACY_KEY);
        const charsReq = tx.objectStore(STORE_CHARACTERS).getAll();
        const wbsReq = tx.objectStore(STORE_WORLDBOOKS).getAll();
        const personasReq = tx.objectStore(STORE_PERSONAS).getAll();
        const sessionsReq = tx.objectStore(STORE_SESSIONS).getAll();
        const summariesReq = tx.objectStore(STORE_SUMMARIES).getAll();
        const mediaKeysReq = tx.objectStore(STORE_MEDIA).getAllKeys();
        const mediaValsReq = tx.objectStore(STORE_MEDIA).getAll();

        tx.oncomplete = () => {
          const meta = metaReq.result as MetaRecord | undefined;
          if (!meta || typeof meta !== 'object') {
            resolve(null);
            return;
          }
          const mediaMap = new Map<string, string>();
          const keys = (mediaKeysReq.result as IDBValidKey[]) || [];
          const vals = (mediaValsReq.result as unknown[]) || [];
          for (let i = 0; i < keys.length; i += 1) {
            if (typeof vals[i] === 'string') {
              mediaMap.set(String(keys[i]), vals[i] as string);
            }
          }
          const rawSessions = (sessionsReq.result as ChatSession[]) || [];
          const sessions = rawSessions.map((s) => restoreSessionMedia(s, mediaMap));

          resolve({
            ts: Number(meta.ts) || 0,
            state: {
              characters: (charsReq.result as PersistedState['characters']) || [],
              worldbooks: (wbsReq.result as PersistedState['worldbooks']) || [],
              personas: (personasReq.result as PersistedState['personas']) || [],
              sessions,
              summaries: (summariesReq.result as PersistedState['summaries']) || [],
              activeSessionId: meta.activeSessionId,
              apiConfig: meta.apiConfig,
              mediaConfig: meta.mediaConfig,
              balance: meta.balance,
              textRules: meta.textRules,
              actionBarPrefs: meta.actionBarPrefs,
              extensions: meta.extensions,
              seededPresetIds: meta.seededPresetIds,
            },
          });
        };
        tx.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    }),
    2500,
    null
  );
}

/** 读取旧版 v1 单快照（用于首次升级迁移） */
export async function loadIdbSnapshot(): Promise<Snapshot | null> {
  const db = await openDb();
  if (!db) return null;
  return withTimeout(
    new Promise<Snapshot | null>((resolve) => {
      try {
        const tx = db.transaction(LEGACY_STORE, 'readonly');
        const request = tx.objectStore(LEGACY_STORE).get(LEGACY_KEY);
        request.onsuccess = () => {
          const value = request.result as { json?: unknown; ts?: unknown } | undefined;
          if (value && typeof value.json === 'string') {
            resolve({ json: value.json, ts: Number(value.ts) || 0 });
          } else {
            resolve(null);
          }
        };
        request.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    }),
    1500,
    null
  );
}

/** 清空两处存储（调试 / 「清空所有数据」用） */
export async function clearAllSnapshots(): Promise<void> {
  try {
    localStorage.removeItem(LS_KEY);
    localStorage.removeItem(LS_TS_KEY);
    localStorage.removeItem(LS_OVERFLOW_KEY);
  } catch {
    /* 存储被禁用时忽略 */
  }
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction([LEGACY_STORE, ...SHARD_STORES], 'readwrite');
    tx.objectStore(LEGACY_STORE).delete(LEGACY_KEY);
    for (const name of SHARD_STORES) {
      tx.objectStore(name).clear();
    }
  } catch {
    /* 删不掉也不影响下次启动 */
  }
}
