import { useEffect, useRef } from 'react';
import {
  EDGE_SWIPE_HORIZONTAL_RATIO,
  EDGE_SWIPE_MIN_DISTANCE_PX,
  EDGE_SWIPE_ZONE_PX,
  FULL_SWIPE_HORIZONTAL_RATIO,
  FULL_SWIPE_MIN_DISTANCE_PX,
  resolveEdgeSwipeOrigin,
  shouldIgnoreEdgeSwipe,
  shouldTriggerEdgeSwipe,
  shouldTriggerFullSwipe,
  type EdgeSwipeSide,
  type SwipeStartMode,
} from '../utils/edgeSwipe.ts';

export interface UseEdgeSwipeOptions {
  /** 抽屉已打开 / 页面不可交互时关掉监听 */
  enabled?: boolean;
  /** 起手区域模式：'edge' 仅左右边缘（默认）；'any' 界面任意位置左右滑 */
  mode?: SwipeStartMode;
  /** 从左缘向右滑 / 界面向右滑 */
  onSwipeFromLeft?: () => void;
  /** 从右缘向左滑 / 界面向左滑 */
  onSwipeFromRight?: () => void;
  zonePx?: number;
  minDistancePx?: number;
  horizontalRatio?: number;
}

interface GestureState {
  side: EdgeSwipeSide | 'any';
  startX: number;
  startY: number;
}

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

/** 起手点是否在输入控件 / 可编辑区域（软键盘输入法场景） */
function isEditableTarget(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  if (!el) return false;
  if (el.closest(EDITABLE_SELECTOR)) return true;
  return el instanceof HTMLElement && el.isContentEditable;
}

/** 起手点是否在 iframe / sandbox 区域（扩展面板等第三方内容） */
function isSandboxFrameTarget(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  if (!el) return false;
  if (el.tagName === 'IFRAME') return true;
  return !!el.closest('iframe, [sandbox]');
}

/** 起手点是否落在可横向滚动的代码块 / 表格容器里（这些区域要留给横向滚动） */
function isInHorizontalScroller(target: EventTarget | null, boundary: Element | null): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== boundary && el !== document.body && el !== document.documentElement) {
    if (el instanceof HTMLElement) {
      const overflowX = window.getComputedStyle(el).overflowX;
      if ((overflowX === 'auto' || overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
        return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

/**
 * 轻量边缘滑动钩子：只监听挂在返回 ref 的容器上的 touchstart / touchmove，被动监听不拦纵向滚动。
 * 阈值与方向判定全部委托给 src/utils/edgeSwipe.ts 的纯函数。
 */
export function useEdgeSwipe<T extends HTMLElement = HTMLDivElement>(
  options: UseEdgeSwipeOptions
) {
  const {
    enabled = true,
    mode = 'edge',
    onSwipeFromLeft,
    onSwipeFromRight,
    zonePx = EDGE_SWIPE_ZONE_PX,
    minDistancePx = mode === 'any' ? FULL_SWIPE_MIN_DISTANCE_PX : EDGE_SWIPE_MIN_DISTANCE_PX,
    horizontalRatio = mode === 'any' ? FULL_SWIPE_HORIZONTAL_RATIO : EDGE_SWIPE_HORIZONTAL_RATIO,
  } = options;
  const ref = useRef<T | null>(null);
  const callbacksRef = useRef({ onSwipeFromLeft, onSwipeFromRight });
  useEffect(() => {
    callbacksRef.current = { onSwipeFromLeft, onSwipeFromRight };
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled || typeof window === 'undefined') return;

    let gesture: GestureState | null = null;
    const reset = () => {
      gesture = null;
    };

    const onTouchStart = (e: TouchEvent) => {
      reset();
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      const side: EdgeSwipeSide | 'any' | null =
        mode === 'any'
          ? 'any'
          : resolveEdgeSwipeOrigin(touch.clientX, window.innerWidth, zonePx);
      if (!side) return;
      const target = e.target;
      if (
        shouldIgnoreEdgeSwipe({
          multiTouch: e.touches.length > 1,
          editable: isEditableTarget(target),
          sandboxFrame: isSandboxFrameTarget(target),
          horizontalScroller: isInHorizontalScroller(target, el),
        })
      ) {
        return;
      }
      gesture = { side, startX: touch.clientX, startY: touch.clientY };
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!gesture) return;
      if (e.touches.length !== 1) {
        reset();
        return;
      }
      const touch = e.touches[0];
      const dx = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;
      const triggered =
        gesture.side === 'any'
          ? shouldTriggerFullSwipe(dx, dy, minDistancePx, horizontalRatio)
          : shouldTriggerEdgeSwipe({
              origin: gesture.side,
              dx,
              dy,
              minDistancePx,
              horizontalRatio,
            });
      if (!triggered) {
        // 纵向阅读意图明确时提前放手，避免整段滚动期间一直挂着判定
        if (Math.abs(dy) > Math.min(32, minDistancePx) && Math.abs(dy) > Math.abs(dx)) reset();
        return;
      }
      reset();
      if (triggered === 'left') callbacksRef.current.onSwipeFromLeft?.();
      else callbacksRef.current.onSwipeFromRight?.();
    };

    const onTouchEnd = () => reset();

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [enabled, mode, zonePx, minDistancePx, horizontalRatio]);

  return ref;
}