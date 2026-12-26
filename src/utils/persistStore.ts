import type { PersistedState } from '../store/useAppStore.ts';
import type { ChatSession } from '../types/index.ts';
import {
  collectSkippedShardIds,
  isExternalizableMediaUrl,
  isStorableSession,
  mediaKeyFor,
  restoreSessionMedia,
  sanitizeStoredEntities,
  sanitizeStoredSessions,
  stripSessionMedia,
  withTimeout,
} from './persistGuards.ts';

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
  /** 读盘时被跳过的坏记录（形如 `session:<id>` / `characters:#2`），供恢复诊断展示 */
  skipped?: string[];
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
    if (typeof json !== 'string' || !json) return null;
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

/**
 * 返回 false 表示配额已满或存储被禁用；调用方据此决定是否降级到纯分片模式。
 * 正文与时间戳必须成对生效：写一半失败时回滚到写入前的状态，
 * 避免出现「新正文 + 旧时间戳」或「旧正文 + 新时间戳」造成启动读盘误判新旧。
 */
export function saveLocalSnapshot(snapshot: Snapshot): boolean {
  let prevJson: string | null = null;
  let prevTs: string | null = null;
  try {
    prevJson = localStorage.getItem(LS_KEY);
    prevTs = localStorage.getItem(LS_TS_KEY);
    localStorage.setItem(LS_KEY, snapshot.json);
    localStorage.setItem(LS_TS_KEY, String(snapshot.ts));
    return true;
  } catch {
    try {
      if (prevJson !== null) localStorage.setItem(LS_KEY, prevJson);
      else localStorage.removeItem(LS_KEY);
      if (prevTs !== null) localStorage.setItem(LS_TS_KEY, prevTs);
      else localStorage.removeItem(LS_TS_KEY);
    } catch {
      /* 回滚也失败时保持原样，调用方会降级到纯分片模式 */
    }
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

function sessionMessagesOf(session: ChatSession) {
  return Array.isArray(session?.messages) ? session.messages : null;
}

function diffWriteStore<T extends { id: string }>(
  store: IDBObjectStore,
  prevList: T[] | undefined,
  nextList: T[]
): void {
  if (prevList === nextList) return;
  // 缺失 / 非法 id 的脏记录直接跳过：一条坏数据不能把整次事务（以及整库保存）拖垮
  const safeNext = sanitizeStoredEntities<T>(nextList);
  if (!prevList) {
    store.clear();
    for (const item of safeNext) {
      store.put(item, item.id);
    }
    return;
  }
  const prevMap = new Map(prevList.map((item) => [item.id, item]));
  const nextIds = new Set(safeNext.map((item) => item.id));
  for (const id of prevMap.keys()) {
    if (!nextIds.has(id)) {
      store.delete(id);
    }
  }
  for (const item of safeNext) {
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
  if (prevList === nextList) return;
  const safeNext = sanitizeStoredSessions(nextList);
  if (!prevList) {
    sessionStore.clear();
    mediaStore.clear();
    for (const session of safeNext) {
      const { stripped, mediaEntries } = stripSessionMedia(session);
      sessionStore.put(stripped, session.id);
      for (const entry of mediaEntries) {
        mediaStore.put(entry.url, entry.key);
      }
    }
    return;
  }

  const prevMap = new Map(prevList.filter(isStorableSession).map((s) => [s.id, s]));
  const nextIds = new Set(safeNext.map((s) => s.id));

  for (const [id, prevSess] of prevMap.entries()) {
    if (nextIds.has(id)) continue;
    sessionStore.delete(id);
    for (const msg of sessionMessagesOf(prevSess) ?? []) {
      if (msg?.image?.url) {
        mediaStore.delete(mediaKeyFor(id, msg.id));
      }
    }
  }

  for (const session of safeNext) {
    const prevSess = prevMap.get(session.id);
    if (prevSess === session) continue;
    const prevMessages = prevSess ? sessionMessagesOf(prevSess) ?? [] : [];
    const prevMsgMap = new Map(prevMessages.map((m) => [m.id, m]));
    const nextMsgIds = new Set(session.messages.map((m) => m.id));

    for (const [msgId, prevMsg] of prevMsgMap.entries()) {
      if (!nextMsgIds.has(msgId) && prevMsg?.image?.url) {
        mediaStore.delete(mediaKeyFor(session.id, msgId));
      }
    }

    const { stripped, mediaEntries } = stripSessionMedia(session);
    const entryMap = new Map(mediaEntries.map((e) => [e.key, e.url]));

    for (const msg of session.messages) {
      if (!msg || typeof msg.id !== 'string') continue;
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
          try {
            const meta = metaReq.result as MetaRecord | undefined;
            if (!meta || typeof meta !== 'object') {
              resolve(null);
              return;
            }
            const mediaMap = new Map<string, string>();
            const keys = Array.isArray(mediaKeysReq.result) ? (mediaKeysReq.result as IDBValidKey[]) : [];
            const vals = Array.isArray(mediaValsReq.result) ? (mediaValsReq.result as unknown[]) : [];
            for (let i = 0; i < keys.length; i += 1) {
              if (typeof vals[i] === 'string') {
                mediaMap.set(String(keys[i]), vals[i] as string);
              }
            }
            // 脏分片只跳过自己：旧库、手改、写盘中断都可能留下非法记录，
            // 不能因为单条坏数据把整库恢复拖成 null（直接超时失败）。
            const sessions = sanitizeStoredSessions(sessionsReq.result).map((s) =>
              restoreSessionMedia(s, mediaMap)
            );
            const skipped = [
              ...collectSkippedShardIds(sessionsReq.result, 'session', true),
              ...collectSkippedShardIds(charsReq.result, 'characters'),
              ...collectSkippedShardIds(wbsReq.result, 'worldbooks'),
              ...collectSkippedShardIds(personasReq.result, 'personas'),
              ...collectSkippedShardIds(summariesReq.result, 'summaries'),
            ];

            resolve({
              ts: Number(meta.ts) || 0,
              skipped,
              state: {
                characters: sanitizeStoredEntities<PersistedState['characters'][number]>(charsReq.result),
                worldbooks: sanitizeStoredEntities<PersistedState['worldbooks'][number]>(wbsReq.result),
                personas: sanitizeStoredEntities<PersistedState['personas'][number]>(personasReq.result),
                sessions,
                summaries: sanitizeStoredEntities<PersistedState['summaries'][number]>(summariesReq.result),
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
          } catch {
            // 组装异常不能挂死在 oncomplete 里，否则只能靠超时白白等待
            resolve(null);
          }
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

export interface ShardedVaultInfo {
  exists: boolean;
  ts: number | null;
  sessionCount: number;
}

/** 轻量读 IndexedDB 分片 meta（只取时间戳 / 会话数，不读正文）：存档体检用 */
export async function getShardedVaultInfo(): Promise<ShardedVaultInfo> {
  const db = await openDb();
  if (!db) return { exists: false, ts: null, sessionCount: 0 };
  try {
    const metaTx = db.transaction([STORE_META], 'readonly');
    const metaReq = metaTx.objectStore(STORE_META).get(LEGACY_KEY);
    const meta = await new Promise<MetaRecord | undefined>((resolve) => {
      metaReq.onsuccess = () => resolve(metaReq.result as MetaRecord | undefined);
      metaReq.onerror = () => resolve(undefined);
    });
    const countTx = db.transaction([STORE_SESSIONS], 'readonly');
    const countReq = countTx.objectStore(STORE_SESSIONS).count();
    const sessionCount = await new Promise<number>((resolve) => {
      countReq.onsuccess = () => resolve(Number(countReq.result) || 0);
      countReq.onerror = () => resolve(0);
    });
    if (!meta) return { exists: false, ts: null, sessionCount };
    return { exists: true, ts: Number(meta.ts) || null, sessionCount };
  } catch {
    return { exists: false, ts: null, sessionCount: 0 };
  }
}
