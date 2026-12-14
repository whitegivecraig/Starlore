/**
 * 同步媒体去重（M2 最后一块拼图）
 *
 * 背景：消息配图 / 立绘 / BGM 在存档里是 data URL，跨端同步时即使对端已经持有
 * 同一份内容，也会被整段内嵌进密文，几十 MB 的包反复重传。这里按
 * `media://sha256/<hash>` 内容寻址做「发送前裁剪 + 接收后还原」：
 *
 * - `dedupeStateMedia`：已知对端 mediaHashes 时，把对端已持有的 data URL 换成引用；
 * - `restoreMediaRefs`：接收端合并时还原引用，已有哈希优先复用本机 OPFS 池；
 * - `loadOpfsMediaPool`：按需从本机 OPFS 读取对端缺失的分片补传。
 *
 * 全部为纯函数（OPFS 读取通过参数注入 / 动态 import），Node 单测可直跑。
 * 字段覆盖与 `mediaVault.ts` 保持一致：角色头像/差分/舞台模型/BGM、世界书 BGM、
 * 面具头像、消息配图与会话世界账本 flags。
 */

import type { PersistedState } from '../store/useAppStore.ts';
import {
  DEFAULT_MEDIA_SINK_MIN_LENGTH,
  MEDIA_REF_PREFIX,
  hashMediaValue,
  mediaRefHash,
} from './mediaVault.ts';

export { MEDIA_REF_PREFIX };

/** 参与同步去重的最小 data URL 长度（与沉降阈值一致，小图标留原处更省） */
export const SYNC_MEDIA_DEDUP_MIN_LENGTH = DEFAULT_MEDIA_SINK_MIN_LENGTH;

/** 这些键下的字符串按「媒体值」处理 */
const MEDIA_KEYS = new Set(['avatar', 'bgmUrl', 'modelUrl']);
/** 这些键的值是「情感头像 / 世界账本」这类字符串映射表 */
const MEDIA_MAP_KEYS = new Set(['emotionAvatars', 'flags']);

type StringMapper = (value: string) => string;

export function isSyncMediaValue(value: string): boolean {
  return value.startsWith('data:') && value.length >= SYNC_MEDIA_DEDUP_MIN_LENGTH;
}

function mapStringRecord(
  value: Record<string, unknown>,
  fn: StringMapper
): Record<string, unknown> {
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') {
      const mapped = fn(item);
      if (mapped !== item) changed = true;
      out[key] = mapped;
    } else {
      out[key] = item;
    }
  }
  return changed ? out : value;
}

/**
 * 按已知媒体字段遍历任意状态树（数组 / 对象），未变化时保留原对象引用。
 * 只对媒体字段里的字符串调用 fn，正文等其它文本绝不触碰。
 */
function walkMedia(value: unknown, key: string | null, fn: StringMapper): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const mapped = walkMedia(item, key, fn);
      if (mapped !== item) changed = true;
      return mapped;
    });
    return changed ? next : value;
  }
  if (typeof value === 'string') {
    return key && (MEDIA_KEYS.has(key) || MEDIA_MAP_KEYS.has(key)) ? fn(value) : value;
  }
  if (!value || typeof value !== 'object') return value;

  const rec = value as Record<string, unknown>;
  // 消息配图：{ url, prompt? }，只替换 url
  if (key === 'image') {
    const url = rec.url;
    if (typeof url !== 'string') return value;
    const mapped = fn(url);
    return mapped === url ? value : { ...rec, url: mapped };
  }

  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [childKey, childValue] of Object.entries(rec)) {
    let mapped: unknown;
    if (
      MEDIA_MAP_KEYS.has(childKey) &&
      childValue &&
      typeof childValue === 'object' &&
      !Array.isArray(childValue)
    ) {
      mapped = mapStringRecord(childValue as Record<string, unknown>, fn);
    } else if (typeof childValue === 'string' && MEDIA_KEYS.has(childKey)) {
      mapped = fn(childValue);
    } else {
      mapped = walkMedia(childValue, childKey, fn);
    }
    if (mapped !== childValue) changed = true;
    out[childKey] = mapped;
  }
  return changed ? out : value;
}

export interface SyncMediaDedupResult<T> {
  state: T;
  /** 去重后状态里出现过的引用哈希（含新替换出来的），供发送端声明持有 */
  mediaHashes: string[];
  /** 被替换成引用的原始 data URL 条数 */
  refReplacements: number;
}

/**
 * 已知对端 mediaHashes 时：对端已持有的大 data URL → `media://sha256/<hash>`；
 * 未提供 remoteHashes（旧版对端）时原样返回，保证向后兼容。
 */
export function dedupeStateMedia<T>(
  state: T,
  remoteHashes?: ReadonlySet<string>
): SyncMediaDedupResult<T> {
  const refs = new Set<string>();
  let refReplacements = 0;
  const mapper: StringMapper = (value) => {
    const existing = mediaRefHash(value);
    if (existing) {
      refs.add(existing);
      return value;
    }
    if (remoteHashes === undefined || !isSyncMediaValue(value)) return value;
    const hash = hashMediaValue(value);
    if (!remoteHashes.has(hash)) return value;
    refs.add(hash);
    refReplacements += 1;
    return `${MEDIA_REF_PREFIX}${hash}`;
  };
  const next = walkMedia(state, null, mapper) as T;
  return { state: next, mediaHashes: [...refs], refReplacements };
}

/**
 * 接收端还原：对端补传的媒体池还原成 data URL；本机 OPFS 已持有的哈希保留引用，
 * 直接复用本地池（内容寻址保证两者一致）。没有任何可还原项时原样返回。
 */
export function restoreMediaRefs<T>(
  state: T,
  incomingPool: Record<string, string>,
  localPool: Record<string, string> = {}
): T {
  if (!incomingPool || Object.keys(incomingPool).length === 0) return state;
  const mapper: StringMapper = (value) => {
    const hash = mediaRefHash(value);
    if (!hash) return value;
    if (localPool[hash]) return value;
    return incomingPool[hash] ?? value;
  };
  return walkMedia(state, null, mapper) as T;
}

/** 过滤出可用条目，保持 hash 与内容一一对应 */
export async function loadMissingMediaPool(
  hashes: string[],
  readMedia: (hashes: string[]) => Promise<Record<string, string>>
): Promise<Record<string, string>> {
  const missing = [...new Set(hashes)].filter((hash) => typeof hash === 'string' && !!hash);
  if (missing.length === 0) return {};
  const pool = await readMedia(missing).catch(() => ({}) as Record<string, string>);
  const out: Record<string, string> = {};
  for (const hash of missing) {
    const value = pool[hash];
    if (typeof value === 'string' && value.length > 0) out[hash] = value;
  }
  return out;
}

/** 从本机 OPFS 媒体池读取分片（Node / 无 OPFS 环境返回空池，不影响正确性） */
export async function loadOpfsMediaPool(hashes: string[]): Promise<Record<string, string>> {
  if (hashes.length === 0) return {};
  const { loadOpfsMedia } = await import('./opfsVault.ts');
  return loadMissingMediaPool(hashes, loadOpfsMedia);
}

/**
 * 汇总去重后负载里出现过的引用哈希，只为「对端没有」的部分补媒体池。
 * provided（测试注入 / 调用方已有池）优先，其余交给 readMedia（默认 OPFS）。
 */
export async function buildSyncMediaPool(
  refs: string[],
  remoteHashes: ReadonlySet<string> | undefined,
  readMedia: (hashes: string[]) => Promise<Record<string, string>>,
  provided: Record<string, string> = {}
): Promise<Record<string, string>> {
  const wanted = [...new Set(refs)]
    .filter((hash) => typeof hash === 'string' && !!hash)
    .filter((hash) => !remoteHashes?.has(hash))
    .filter((hash) => typeof provided[hash] !== 'string');
  const loaded = await loadMissingMediaPool(wanted, readMedia);
  const out: Record<string, string> = {};
  for (const hash of [...new Set(refs)]) {
    const value = provided[hash] ?? loaded[hash];
    if (typeof value === 'string' && value.length > 0) out[hash] = value;
  }
  return out;
}

export interface SyncBundleLike {
  state: PersistedState;
  mediaPool?: Record<string, string>;
}

/**
 * 对已构建的全量包做媒体去重：命中的 data URL 只留 `media://sha256/<hash>` 引用，
 * 另从本机 OPFS（或调用方注入的 provided）只补传对端缺失的分片。
 */
export async function dedupeSyncBundleMedia<T extends SyncBundleLike>(
  base: T,
  remoteHashes: ReadonlySet<string>,
  readMedia: (hashes: string[]) => Promise<Record<string, string>> = loadOpfsMediaPool,
  provided: Record<string, string> = {}
): Promise<T> {
  const deduped = dedupeStateMedia(base.state, remoteHashes);
  if (deduped.mediaHashes.length === 0) return { ...base, state: deduped.state };
  const pool = await buildSyncMediaPool(deduped.mediaHashes, remoteHashes, readMedia, provided);
  return {
    ...base,
    state: deduped.state,
    ...(Object.keys(pool).length > 0 ? { mediaPool: pool } : {}),
  };
}
