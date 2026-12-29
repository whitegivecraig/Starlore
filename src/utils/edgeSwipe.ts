/**
 * 手机端边缘滑动手势的纯判定逻辑（不依赖 DOM / React，便于单测）。
 *
 * 约定：
 * - 左缘 24px 内起手、向右滑 → 打开存档列表抽屉；
 * - 右缘 24px 内起手、向左滑 → 打开本场档案抽屉；
 * - 横向位移需明显压过纵向位移（|dx| > 1.5 * |dy| 且 |dx| > 56px），避免和纵向阅读滚动打架。
 */

export type EdgeSwipeSide = 'left' | 'right';
export type SwipeStartMode = 'edge' | 'any';

/** 边缘感应区宽度（px） */
export const EDGE_SWIPE_ZONE_PX = 24;
/** 触发所需的最小横向位移（px，严格大于） */
export const EDGE_SWIPE_MIN_DISTANCE_PX = 56;
/** 横向位移相对纵向位移的最小倍数（严格大于） */
export const EDGE_SWIPE_HORIZONTAL_RATIO = 1.5;

/** 全屏任意位置左右滑阈值（比边缘起手更严格，避免误触纵向阅读滚动） */
export const FULL_SWIPE_MIN_DISTANCE_PX = 72;
export const FULL_SWIPE_HORIZONTAL_RATIO = 2.0;

export interface EdgeSwipeThresholds {
  /** 边缘感应区宽度，默认 24px */
  zonePx?: number;
  /** 最小横向位移，默认 56px */
  minDistancePx?: number;
  /** 横向 / 纵向位移比，默认 1.5 */
  horizontalRatio?: number;
}

/** 根据起手横坐标判断是否落在左右边缘感应区内；不在边缘返回 null */
export function resolveEdgeSwipeOrigin(
  clientX: number,
  viewportWidth: number,
  zonePx: number = EDGE_SWIPE_ZONE_PX
): EdgeSwipeSide | null {
  if (!Number.isFinite(clientX) || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return null;
  }
  if (clientX < 0 || clientX > viewportWidth) return null;
  const zone = Math.max(0, zonePx);
  if (clientX <= zone) return 'left';
  if (viewportWidth - clientX <= zone) return 'right';
  return null;
}

/** 横向意图是否足够明确：|dx| 严格大于最小距离，且严格大于纵向位移的 ratio 倍 */
export function isHorizontalEdgeSwipe(
  dx: number,
  dy: number,
  minDistancePx: number = EDGE_SWIPE_MIN_DISTANCE_PX,
  horizontalRatio: number = EDGE_SWIPE_HORIZONTAL_RATIO
): boolean {
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  return adx > minDistancePx && adx > horizontalRatio * ady;
}

export interface EdgeSwipeSample {
  /** 起手所在的边缘；不在边缘时传 null */
  origin: EdgeSwipeSide | null;
  /** 相对起手点的横向位移（右为正） */
  dx: number;
  /** 相对起手点的纵向位移（下为正） */
  dy: number;
  minDistancePx?: number;
  horizontalRatio?: number;
}

/**
 * 手势是否应触发抽屉：左缘只认右滑（dx > 0），右缘只认左滑（dx < 0）。
 * 返回触发的边缘，不满足条件返回 null。
 */
export function shouldTriggerEdgeSwipe(sample: EdgeSwipeSample): EdgeSwipeSide | null {
  const { origin, dx, dy } = sample;
  if (!origin) return null;
  if (!isHorizontalEdgeSwipe(dx, dy, sample.minDistancePx, sample.horizontalRatio)) return null;
  if (origin === 'left' && dx > 0) return 'left';
  if (origin === 'right' && dx < 0) return 'right';
  return null;
}

/**
 * 界面任意位置左右滑判定（避开 Android 全面屏系统侧滑返回手势）：
 * - 向右滑（dx > 0）→ 返回 'left'（呼出左侧存档抽屉）
 * - 向左滑（dx < 0）→ 返回 'right'（呼出右侧本场档案抽屉）
 */
export function shouldTriggerFullSwipe(
  dx: number,
  dy: number,
  minDistancePx: number = FULL_SWIPE_MIN_DISTANCE_PX,
  horizontalRatio: number = FULL_SWIPE_HORIZONTAL_RATIO
): EdgeSwipeSide | null {
  if (!isHorizontalEdgeSwipe(dx, dy, minDistancePx, horizontalRatio)) return null;
  if (dx > 0) return 'left';
  if (dx < 0) return 'right';
  return null;
}

export interface EdgeSwipeBlockContext {
  /** 多指触控 */
  multiTouch?: boolean;
  /** 起手点在输入框 / 文本域 / 可编辑区域（输入法弹出中） */
  editable?: boolean;
  /** 起手点在 sandbox iframe / 带 sandbox 属性的区域 */
  sandboxFrame?: boolean;
  /** 起手点位于可横向滚动的代码块 / 表格等容器内 */
  horizontalScroller?: boolean;
}

/** 命中任一需要避让的区域时忽略本次边缘滑动 */
export function shouldIgnoreEdgeSwipe(ctx: EdgeSwipeBlockContext): boolean {
  return Boolean(ctx.multiTouch || ctx.editable || ctx.sandboxFrame || ctx.horizontalScroller);
}