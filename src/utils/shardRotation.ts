/**
 * 分片「上一版」轮转的纯逻辑（v0.7.4 M1）。
 *
 * 存档的每层分片存储都是「覆盖式写入」：新内容一写，旧内容就没了。
 * 这里给出「写前留一代 .prev」「什么时机才轮转」「回滚要用哪份 meta」的纯判断，
 * 真正的文件读写见 shardPrevVault.ts（OPFS / 绑定文件夹共用同一套）。
 */

/** 同一分片两次轮转之间的最小间隔：太密的话 .prev 永远只是 15 秒前的版本 */
export const DEFAULT_ROTATE_MIN_INTERVAL_MS = 5 * 60 * 1000;

/** 元数据 / 表 / 会话分片统一是 <name>.json；上一版叫 <name>.prev.json */
export function prevShardName(name: string): string {
  if (!name || !name.endsWith('.json') || name.endsWith('.prev.json')) return '';
  return `${name.slice(0, -'.json'.length)}.prev.json`;
}

export function isPrevShardName(name: string): boolean {
  return name.endsWith('.prev.json');
}

/**
 * 这次写盘前要不要先把旧内容轮转成 .prev：
 * - 原来没有内容（首次写）→ 不轮转；
 * - 新旧内容完全一样 → 不轮转；
 * - 距上次轮转还不到 minIntervalMs → 不轮转（保住更早的那个版本）。
 */
export function shouldRotate(
  prevText: string | null,
  nextText: string,
  lastRotateAt: number,
  now: number,
  minIntervalMs: number = DEFAULT_ROTATE_MIN_INTERVAL_MS
): boolean {
  if (typeof prevText !== 'string' || prevText.length === 0) return false;
  if (prevText === nextText) return false;
  return now - lastRotateAt >= minIntervalMs;
}

export interface RollbackMetaLike {
  ts?: number;
  sessionIds?: readonly unknown[];
}

export interface RollbackPlan {
  ts: number;
  sessionIds: string[];
}

/**
 * 根据「上一版 meta」判断能否回滚，并列出要还原的会话分片。
 * - 上一版 meta 缺失 / ts 不合法 → 不可回滚；
 * - 上一版并不比当前旧 → 不可回滚（避免「回滚」回原地）。
 */
export function selectRollbackPlan(
  prevMeta: RollbackMetaLike | null | undefined,
  currentTs: number
): RollbackPlan | null {
  if (!prevMeta || typeof prevMeta.ts !== 'number' || !Number.isFinite(prevMeta.ts)) return null;
  if (prevMeta.ts <= 0) return null;
  if (currentTs > 0 && prevMeta.ts >= currentTs) return null;
  const sessionIds = Array.isArray(prevMeta.sessionIds)
    ? prevMeta.sessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  return { ts: prevMeta.ts, sessionIds };
}

/** 把「多少毫秒以前」说成人话（回滚确认文案用） */
export function describeAge(ts: number, now: number): string {
  const gap = Math.max(0, now - ts);
  if (gap < 60_000) return '不到 1 分钟前';
  if (gap < 3_600_000) return `${Math.round(gap / 60_000)} 分钟前`;
  if (gap < 86_400_000) return `${Math.round(gap / 3_600_000)} 小时前`;
  return `${Math.round(gap / 86_400_000)} 天前`;
}