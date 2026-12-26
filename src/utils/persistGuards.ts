import type { ChatMessage, ChatSession } from '../types/index.ts';

/**
 * 存档持久化护栏（纯逻辑，不依赖 React / IndexedDB 实现，可直接单测）。
 *
 * 这里集中放两类容易出数据事故的边界处理：
 * 1. 落盘 / 读盘时的脏数据收敛：坏记录只跳过自己，绝不把整次保存或整库读取拖垮；
 * 2. 串行写队列：IndexedDB / 保险库都是「读旧引用做增量 diff」，并发写会互相覆盖。
 */

/** IndexedDB 媒体表引用前缀：`__idb_media__:<sessionId>:<msgId>` */
export const IDB_MEDIA_PREFIX = '__idb_media__:';

export function isExternalizableMediaUrl(url: unknown): url is string {
  return typeof url === 'string' && url.startsWith('data:') && url.length > 1024;
}

export function mediaKeyFor(sessionId: string, msgId: string): string {
  return `${sessionId}:${msgId}`;
}

/** 带非空字符串 id 的实体才允许写入分片存储（缺失 id 会让整个事务抛 DataError） */
export function isStorableEntity<T extends { id: string }>(item: unknown): item is T {
  if (!item || typeof item !== 'object') return false;
  const id = (item as { id?: unknown }).id;
  return typeof id === 'string' && id.length > 0;
}

/** 会话还要求 messages 是数组，否则读取端逐条遍历会直接抛错 */
export function isStorableSession(session: unknown): session is ChatSession {
  return isStorableEntity<ChatSession>(session) && Array.isArray((session as ChatSession).messages);
}

function sanitizeById<T extends { id: string }>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, T>();
  for (const item of raw) {
    if (isStorableEntity<T>(item)) byId.set(item.id, item);
  }
  return [...byId.values()];
}

/** 归一整表数据：剔除坏条目、按 id 去重（保留靠后的版本） */
export function sanitizeStoredEntities<T extends { id: string }>(raw: unknown): T[] {
  return sanitizeById<T>(raw);
}

/** 归一读出的会话列表：单条损坏不影响其余存档恢复 */
export function sanitizeStoredSessions(raw: unknown): ChatSession[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, ChatSession>();
  for (const item of raw) {
    if (isStorableSession(item)) byId.set(item.id, item);
  }
  return [...byId.values()];
}

function messagesOf(session: ChatSession): ChatMessage[] | null {
  return Array.isArray(session?.messages) ? session.messages : null;
}

/** 把大体积 data URL 配图剥离到独立 media 表，会话里只留引用 */
export function stripSessionMedia(session: ChatSession): {
  stripped: ChatSession;
  mediaEntries: Array<{ key: string; url: string }>;
} {
  const messages = messagesOf(session);
  if (!messages) return { stripped: session, mediaEntries: [] };
  let changed = false;
  const mediaEntries: Array<{ key: string; url: string }> = [];
  const nextMessages: ChatMessage[] = messages.map((msg) => {
    const url = msg?.image?.url;
    if (isExternalizableMediaUrl(url)) {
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
  if (!changed) return { stripped: session, mediaEntries };
  return {
    stripped: { ...session, messages: nextMessages },
    mediaEntries,
  };
}

/** 读盘时把媒体引用还原回 data URL；引用缺失时保持原样（不抛错） */
export function restoreSessionMedia(
  session: ChatSession,
  mediaMap: Map<string, string>
): ChatSession {
  const messages = messagesOf(session);
  if (!messages) return session;
  let changed = false;
  const nextMessages = messages.map((msg) => {
    const url = msg?.image?.url;
    if (typeof url === 'string' && url.startsWith(IDB_MEDIA_PREFIX)) {
      const key = url.slice(IDB_MEDIA_PREFIX.length);
      const resolved = mediaMap.get(key);
      if (resolved) {
        changed = true;
        return { ...msg, image: { ...msg.image!, url: resolved } };
      }
    }
    return msg;
  });
  return changed ? { ...session, messages: nextMessages } : session;
}

/**
 * 串行写队列：严格按入队顺序执行，前一项失败不会阻断后续项；
 * 返回值保留每项任务自己的结果，供调用方判断成功与否。
 */
export function createSerialWriteQueue(): <R>(task: () => Promise<R>) => Promise<R> {
  let tail: Promise<unknown> = Promise.resolve();
  return function schedule<R>(task: () => Promise<R>): Promise<R> {
    const result = tail.then(task, task);
    tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  };
}

/** 归一 meta 里读出的会话 id 列表：只保留非空字符串并去重 */
export function sanitizeSessionIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const id of raw) {
    if (typeof id === 'string' && id.length > 0) seen.add(id);
  }
  return [...seen];
}

export interface BaselineRef<T> {
  current: T | null;
}

export interface SerialBaselineWriter<T> {
  /**
   * 增量保存：以「已确认写入成功」的基线做 diff；成功才推进基线，
   * 失败保留旧基线，下一次保存会把差异重新写一遍（避免丢分片）。
   */
  diff(next: T, ts: number): Promise<boolean>;
  /** 全量覆盖保存：成功推进基线，失败清空基线迫使下次重新全量写入 */
  overwrite(next: T, ts: number): Promise<boolean>;
}

/** 串行 + 成功后才推进基线的写盘控制器（给 IndexedDB 这类增量写存储用） */
export function createSerialBaselineWriter<T>(
  baselineRef: BaselineRef<T>,
  write: (prev: T | null, next: T, ts: number) => Promise<boolean>
): SerialBaselineWriter<T> {
  const enqueue = createSerialWriteQueue();
  return {
    diff: (next, ts) =>
      enqueue(async () => {
        const ok = await write(baselineRef.current, next, ts);
        if (ok) baselineRef.current = next;
        return ok;
      }),
    overwrite: (next, ts) =>
      enqueue(async () => {
        const ok = await write(null, next, ts);
        baselineRef.current = ok ? next : null;
        return ok;
      }),
  };
}
/** 数出一条条坏记录是谁：坏记录只跳过自己，但要让用户知道跳过了什么 */
export function collectSkippedShardIds(raw: unknown, kind: string, needsMessages = false): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  raw.forEach((item, index) => {
    const rec = item && typeof item === 'object' ? (item as { id?: unknown; messages?: unknown }) : null;
    const hasId = typeof rec?.id === 'string' && rec.id.length > 0;
    const valid = rec && hasId && (!needsMessages || Array.isArray(rec.messages));
    if (!valid) out.push(`${kind}:${hasId ? (rec?.id as string) : `#${index}`}`);
  });
  return out;
}

/** 事务也可能因为标签页被挂起而迟迟不回调，给一个兜底时间（与 IndexedDB 无关，纯 Promise 竞速） */
export function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}
