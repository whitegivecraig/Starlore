export const LONG_PRESS_MS = 480;
export const LONG_PRESS_MOVE_PX = 8;

export interface PressPoint {
  x: number;
  y: number;
}

export interface PressSuppressionContext {
  /** 当前是否存在非空文本选区 */
  hasSelection: boolean;
  /** 目标节点标签名（小写） */
  targetTag?: string;
  /** 是否在可编辑区域内 */
  isEditable?: boolean;
  /** 是否多指触控 */
  multiTouch?: boolean;
}

const SUPPRESSED_TAGS = new Set(['input', 'textarea', 'select', 'a', 'iframe', 'img']);

/** 判定是否应抑制自定义长按 / 右键菜单，保留浏览器原生交互（选词复制、输入框、图片等） */
export function shouldSuppressPressGesture(ctx: PressSuppressionContext): boolean {
  if (ctx.hasSelection || ctx.multiTouch || ctx.isEditable) return true;
  if (ctx.targetTag && SUPPRESSED_TAGS.has(ctx.targetTag.toLowerCase())) return true;
  return false;
}

/** 判定按下后手指/指针移动是否超出阈值，超出则视为滚动/拖拽并取消长按 */
export function exceededPressMoveThreshold(
  start: PressPoint,
  current: PressPoint,
  thresholdPx: number = LONG_PRESS_MOVE_PX
): boolean {
  const dx = current.x - start.x;
  const dy = current.y - start.y;
  return Math.hypot(dx, dy) > thresholdPx;
}

/** 安全判断浏览器当前是否有选中的文本 */
export function hasActiveTextSelection(): boolean {
  if (typeof window === 'undefined' || !window.getSelection) return false;
  try {
    return (window.getSelection()?.toString() ?? '').trim().length > 0;
  } catch {
    return false;
  }
}

/** 轻触振动反馈（仅支持环境下触发，失败静默） */
export function tryHapticTick(ms = 10): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // 忽略无权限或不支持环境
  }
}
