/**
 * 移动端可视视口计算：软键盘弹出时 Android WebView / iOS Safari 的
 * `visualViewport` 会比布局视口小，底部弹窗与抽屉要按可视区域定位，
 * 否则输入框和按钮会被键盘顶出屏幕。
 */

export interface ViewportInset {
  /** 当前可视高度（px） */
  height: number;
  /** 可视区域相对布局视口的顶部偏移（px） */
  top: number;
}

function toFinitePositive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * 收敛 visualViewport 读数：
 * - 缺失 / 非法值回退到布局视口；
 * - 可视高度不能超过布局视口；
 * - 顶部偏移不能把可视区域推出窗口底部。
 */
export function resolveViewportInset(input: {
  layoutHeight: number;
  visualHeight?: number;
  offsetTop?: number;
}): ViewportInset {
  const layout = toFinitePositive(input.layoutHeight) ?? 0;
  const visual = toFinitePositive(input.visualHeight) ?? layout;
  const height = Math.min(layout || visual, visual);
  const rawTop = typeof input.offsetTop === 'number' && Number.isFinite(input.offsetTop) ? input.offsetTop : 0;
  const top = Math.max(0, Math.min(rawTop, Math.max(0, layout - height)));
  return { height, top };
}
