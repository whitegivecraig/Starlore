/**
 * 扩展私有 KV 存储：独立 IndexedDB (`starlore-ext-kv`) + 内存 Map fallback。
 *
 * 设计约束：
 * - 按 `extId` + 可选 `sessionId` 双重隔离，不同扩展、不同存档间互不可见；
 * - 单扩展总容量上限 256 KB（UTF-8 字节计，含键名与序列化 JSON）；
 * - 绝不写入 PersistedState，绝不注入 LLM 上下文；
 * - Node 单测或禁用 IndexedDB 环境自动回退到内存 Map。
 */

export const EXTENSION_KV_DB_NAME = 'starlore-ext-kv';
export const EXTENSION_KV_STORE_NAME = 'kv';
export const EXTENSION_KV_DB_VERSION = 1;
export const EXTENSION_KV_MAX_BYTES = 256 * 1024;
export const EXTENSION_KV_MAX_KEY_LEN = 256;

export interface ExtensionKvScope {
  extId: string;
  sessionId?: string;
}

interface KvRecord {
  pk: string;
  extId: string;
  scope: string;
  key: string;
  json: string;
  bytes: number;
  updatedAt: number;
}

export class ExtensionKvQuotaError extends Error {
  readonly code = 'QUOTA_EXCEEDED';
  readonly usedBytes: number;
  readonly limitBytes: number;

  constructor(extId: string, usedBytes: number, limitBytes = EXTENSION_KV_MAX_BYTES) {
    super(`扩展 "${extId}" 私有存储超出上限（${usedBytes} / ${limitBytes} 字节）`);
    this.name = 'ExtensionKvQuotaError';
    this.usedBytes = usedBytes;
    this.limitBytes = limitBytes;
  }
}

const encoder = new TextEncoder();
const utf8Bytes = (s: string): number => encoder.encode(s).length;

function normalizeScope(scope: ExtensionKvScope): { extId: string; scopeKey: string } {
  const extId = typeof scope.extId === 'string' ? scope.extId.trim() : '';
  if (!extId) throw new Error('extId 不能为空');
  const sid = typeof scope.sessionId === 'string' ? scope.sessionId.trim() : '';
  const scopeKey = sid ? `s:${sid}` : 'global';
  return { extId, scopeKey };
}

function validateKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0) {
    throw new Error('存储键名不能为空');
  }
  if (key.length > EXTENSION_KV_MAX_KEY_LEN) {
    throw new Error(`存储键名过长（上限 ${EXTENSION_KV_MAX_KEY_LEN} 字符）`);
  }
  return key;
}

function makePk(extId: string, scopeKey: string, key: string): string {
  return `${encodeURIComponent(extId)}\0${encodeURIComponent(scopeKey)}\0${key}`;
}

function serializeValue(value: unknown): string {
  if (value === undefined) {
    throw new Error('存储值不能为 undefined，请使用 delete 删除键');
  }
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new Error('存储值必须可序列化为 JSON');
  }
  if (json === undefined) {
    throw new Error('存储值必须可序列化为 JSON');
  }
  return json;
}

/* ── 内存 fallback ─────────────────────────────────────────────── */

const memoryStore = new Map<string, KvRecord>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null && typeof indexedDB.open === 'function';
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openKvDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(EXTENSION_KV_DB_NAME, EXTENSION_KV_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(EXTENSION_KV_STORE_NAME)) {
          const store = db.createObjectStore(EXTENSION_KV_STORE_NAME, { keyPath: 'pk' });
          store.createIndex('by_ext', 'extId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 请求失败'));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务中止'));
  });
}

/* ── 公共 API ──────────────────────────────────────────────────── */

export async function extKvGet(scope: ExtensionKvScope, key: string): Promise<unknown> {
  const { extId, scopeKey } = normalizeScope(scope);
  const k = validateKey(key);
  const pk = makePk(extId, scopeKey, k);
  const db = await openKvDb();
  if (!db) {
    const rec = memoryStore.get(pk);
    return rec ? JSON.parse(rec.json) : undefined;
  }
  const tx = db.transaction(EXTENSION_KV_STORE_NAME, 'readonly');
  const rec = (await idbReq(tx.objectStore(EXTENSION_KV_STORE_NAME).get(pk))) as KvRecord | undefined;
  return rec ? JSON.parse(rec.json) : undefined;
}

export async function extKvSet(scope: ExtensionKvScope, key: string, value: unknown): Promise<void> {
  const { extId, scopeKey } = normalizeScope(scope);
  const k = validateKey(key);
  const json = serializeValue(value);
  const bytes = utf8Bytes(k) + utf8Bytes(json);
  const pk = makePk(extId, scopeKey, k);

  if (bytes > EXTENSION_KV_MAX_BYTES) {
    throw new ExtensionKvQuotaError(extId, bytes);
  }

  const record: KvRecord = {
    pk,
    extId,
    scope: scopeKey,
    key: k,
    json,
    bytes,
    updatedAt: Date.now(),
  };

  const db = await openKvDb();
  if (!db) {
    let used = 0;
    for (const row of memoryStore.values()) {
      if (row.extId === extId && row.pk !== pk) used += row.bytes;
    }
    if (used + bytes > EXTENSION_KV_MAX_BYTES) {
      throw new ExtensionKvQuotaError(extId, used + bytes);
    }
    memoryStore.set(pk, record);
    return;
  }

  const tx = db.transaction(EXTENSION_KV_STORE_NAME, 'readwrite');
  const store = tx.objectStore(EXTENSION_KV_STORE_NAME);
  const rows = (await idbReq(store.index('by_ext').getAll(extId))) as KvRecord[];
  let used = 0;
  for (const row of rows) {
    if (row.pk !== pk) used += row.bytes;
  }
  if (used + bytes > EXTENSION_KV_MAX_BYTES) {
    tx.abort();
    throw new ExtensionKvQuotaError(extId, used + bytes);
  }
  store.put(record);
  await idbTxDone(tx);
}

export async function extKvDelete(scope: ExtensionKvScope, key: string): Promise<void> {
  const { extId, scopeKey } = normalizeScope(scope);
  const k = validateKey(key);
  const pk = makePk(extId, scopeKey, k);
  const db = await openKvDb();
  if (!db) {
    memoryStore.delete(pk);
    return;
  }
  const tx = db.transaction(EXTENSION_KV_STORE_NAME, 'readwrite');
  tx.objectStore(EXTENSION_KV_STORE_NAME).delete(pk);
  await idbTxDone(tx);
}

export async function extKvClear(extId: string, sessionId?: string): Promise<void> {
  const normalized = normalizeScope({ extId, sessionId });
  const filterByScope = Boolean(sessionId && sessionId.trim());
  const db = await openKvDb();
  if (!db) {
    for (const [pk, row] of memoryStore.entries()) {
      if (row.extId !== normalized.extId) continue;
      if (filterByScope && row.scope !== normalized.scopeKey) continue;
      memoryStore.delete(pk);
    }
    return;
  }
  const tx = db.transaction(EXTENSION_KV_STORE_NAME, 'readwrite');
  const store = tx.objectStore(EXTENSION_KV_STORE_NAME);
  const rows = (await idbReq(store.index('by_ext').getAll(normalized.extId))) as KvRecord[];
  for (const row of rows) {
    if (filterByScope && row.scope !== normalized.scopeKey) continue;
    store.delete(row.pk);
  }
  await idbTxDone(tx);
}

export async function extKvListKeys(scope: ExtensionKvScope): Promise<string[]> {
  const { extId, scopeKey } = normalizeScope(scope);
  const db = await openKvDb();
  if (!db) {
    const keys: string[] = [];
    for (const row of memoryStore.values()) {
      if (row.extId === extId && row.scope === scopeKey) keys.push(row.key);
    }
    return keys.sort();
  }
  const tx = db.transaction(EXTENSION_KV_STORE_NAME, 'readonly');
  const rows = (await idbReq(tx.objectStore(EXTENSION_KV_STORE_NAME).index('by_ext').getAll(extId))) as KvRecord[];
  return rows.filter((r) => r.scope === scopeKey).map((r) => r.key).sort();
}

export async function extKvUsageBytes(extId: string): Promise<number> {
  const { extId: id } = normalizeScope({ extId });
  const db = await openKvDb();
  if (!db) {
    let used = 0;
    for (const row of memoryStore.values()) {
      if (row.extId === id) used += row.bytes;
    }
    return used;
  }
  const tx = db.transaction(EXTENSION_KV_STORE_NAME, 'readonly');
  const rows = (await idbReq(tx.objectStore(EXTENSION_KV_STORE_NAME).index('by_ext').getAll(id))) as KvRecord[];
  return rows.reduce((sum, r) => sum + r.bytes, 0);
}

/** 仅用于单元测试重置内存 fallback 状态。 */
export function __resetExtKvMemoryForTests(): void {
  memoryStore.clear();
  dbPromise = null;
}
