/**
 * 纯浏览器端 Embedding 向量持久化缓存（IndexedDB）：
 * - Tauri 端向量保存在 SQLite memory.db 中；
 * - Web 端通过本模块将计算过的向量持久化到本地 IndexedDB，避免刷新页面后重复请求 Embedding API；
 * - 键格式：`${sessionId}::${model}::${msgIndex}`，换模型或换存档互不污染。
 */

const DB_NAME = 'starlore-embeddings';
const DB_VERSION = 1;
const STORE_NAME = 'vectors';

export interface StoredEmbeddingRecord {
  key: string;
  sessionId: string;
  model: string;
  msgIndex: number;
  embedding: number[];
  updatedAt: number;
}

export function makeEmbeddingKey(sessionId: string, model: string, msgIndex: number): string {
  return `${sessionId}::${model.trim()}::${msgIndex}`;
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('sessionModel', ['sessionId', 'model'], { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getWebSessionEmbeddings(
  sessionId: string,
  model: string,
  maxMsgIndex: number,
  limit = 160
): Promise<Array<{ msgIndex: number; embedding: number[] }>> {
  const db = await openDb();
  if (!db) return [];
  const normModel = model.trim();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const index = tx.objectStore(STORE_NAME).index('sessionModel');
      const req = index.getAll(IDBKeyRange.only([sessionId, normModel]));
      req.onsuccess = () => {
        const rows = (req.result as StoredEmbeddingRecord[]) || [];
        const filtered = rows
          .filter((r) => r.msgIndex < maxMsgIndex && Array.isArray(r.embedding) && r.embedding.length > 0)
          .sort((a, b) => b.msgIndex - a.msgIndex)
          .slice(0, limit)
          .map((r) => ({ msgIndex: r.msgIndex, embedding: r.embedding }));
        resolve(filtered);
      };
      req.onerror = () => resolve([]);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function putWebSessionEmbeddings(
  sessionId: string,
  model: string,
  items: Array<{ msgIndex: number; embedding: number[] }>
): Promise<void> {
  if (items.length === 0) return;
  const db = await openDb();
  if (!db) return;
  const normModel = model.trim();
  const now = Date.now();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const item of items) {
        if (!Array.isArray(item.embedding) || item.embedding.length === 0) continue;
        const record: StoredEmbeddingRecord = {
          key: makeEmbeddingKey(sessionId, normModel, item.msgIndex),
          sessionId,
          model: normModel,
          msgIndex: item.msgIndex,
          embedding: item.embedding,
          updatedAt: now,
        };
        store.put(record);
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
