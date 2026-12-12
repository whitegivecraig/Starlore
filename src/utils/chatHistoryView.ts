/** 聊天消息的半开渲染区间 [start, end)；下标对应 session.messages。 */
export interface ChatMessageRange {
  start: number;
  end: number;
}

export const RECENT_MESSAGE_LIMIT = 50;
export const EARLIER_MESSAGE_PAGE_SIZE = 40;
export const MESSAGE_JUMP_CONTEXT = 20;

export function resolveRecentMessageRange(
  total: number,
  limit: number = RECENT_MESSAGE_LIMIT
): ChatMessageRange {
  const safeTotal = Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0;
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : RECENT_MESSAGE_LIMIT;
  return { start: Math.max(0, safeTotal - safeLimit), end: safeTotal };
}

/** 定位旧消息时只渲染目标附近的一小段，避免为了一条消息挂载全部后续历史。 */
export function resolveAroundMessageRange(
  total: number,
  targetIndex: number,
  context: number = MESSAGE_JUMP_CONTEXT
): ChatMessageRange | null {
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= total) return null;
  const safeContext = Math.max(0, Math.floor(context));
  return {
    start: Math.max(0, targetIndex - safeContext),
    end: Math.min(total, targetIndex + safeContext + 1),
  };
}

export function expandEarlierMessageRange(
  range: ChatMessageRange,
  amount: number = EARLIER_MESSAGE_PAGE_SIZE
): ChatMessageRange {
  const nextStart = Math.max(0, range.start - Math.max(0, Math.floor(amount)));
  return nextStart === range.start ? range : { ...range, start: nextStart };
}
