import type { ChatSession } from '../types/index.ts';

/** 存档分组内排序模式：recent = 最近活跃优先；timeline = 按时间线先后（从早到晚） */
export type SessionGroupSortMode = 'recent' | 'timeline';

type TimelineAnchor = Pick<ChatSession, 'timelineOrder' | 'timelineEra'>;

/** 有限数值才算有效锚点；NaN / Infinity 视为未设置 */
function hasTimelineOrder(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * 时间线徽标文案：
 * - 序号 + 时期 → `2120 · 二十年前`
 * - 只有时期 → `二十年前`
 * - 只有序号 → `#-20` / `#2140`
 * - 都没有 → 空串（旧存档零打扰）
 */
export function formatSessionTimelineBadge(session: TimelineAnchor): string {
  const order = session.timelineOrder;
  const era = session.timelineEra;
  const ordered = hasTimelineOrder(order);
  const hasEra = typeof era === 'string' && era.trim().length > 0;
  if (ordered && hasEra) return `${order} · ${era}`;
  if (hasEra) return era;
  if (ordered) return `#${order}`;
  return '';
}

/**
 * 分组内排序，返回新数组、不改入参。
 * - recent：按 updatedAt 降序。
 * - timeline：有有限 timelineOrder 的在前，按 timelineOrder 升序（同序按 updatedAt 降序）；
 *   未设 timelineOrder 的在后，按 updatedAt 降序（平行线不影响彼此）。
 */
export function sortSessionsInGroup<
  T extends Pick<ChatSession, 'timelineOrder' | 'updatedAt'>,
>(items: readonly T[], mode: SessionGroupSortMode): T[] {
  const list = [...items];
  if (mode === 'timeline') {
    return list.sort((a, b) => {
      const ao = hasTimelineOrder(a.timelineOrder) ? a.timelineOrder : null;
      const bo = hasTimelineOrder(b.timelineOrder) ? b.timelineOrder : null;
      if (ao !== null && bo !== null) {
        if (ao !== bo) return ao - bo;
        return b.updatedAt - a.updatedAt;
      }
      if (ao !== null) return -1;
      if (bo !== null) return 1;
      return b.updatedAt - a.updatedAt;
    });
  }
  return list.sort((a, b) => b.updatedAt - a.updatedAt);
}
