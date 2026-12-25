/** 浮层内可聚焦元素选择器 */
export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** 计算 Tab / Shift+Tab 圈闭后的下一个焦点索引；listLength<=0 时返回 -1 */
export function nextFocusIndex(current: number, listLength: number, shiftKey: boolean): number {
  if (listLength <= 0) return -1;
  if (current < 0 || current >= listLength) {
    return shiftKey ? listLength - 1 : 0;
  }
  if (shiftKey) {
    return current === 0 ? listLength - 1 : current - 1;
  }
  return current === listLength - 1 ? 0 : current + 1;
}

/** 判断元素是否真实可聚焦（非隐藏、非禁用） */
export function isFocusable(el: {
  disabled?: boolean;
  tabIndex?: number;
  offsetParent?: unknown;
  getAttribute?: (name: string) => string | null;
}): boolean {
  if (el.disabled) return false;
  if (el.getAttribute?.('aria-hidden') === 'true') return false;
  if (typeof el.tabIndex === 'number' && el.tabIndex < 0) return false;
  return true;
}

/** 获取容器内所有可聚焦元素 */
export function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((el) => {
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    const style = typeof window !== 'undefined' ? window.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    return true;
  });
}
