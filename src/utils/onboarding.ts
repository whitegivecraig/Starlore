/**
 * 新手教程的完成标记与重放事件。
 *
 * - 首次启动（localStorage 没有 done 标记）自动弹出一次；
 * - 跳过或走完都算「已看过」，不会反复打扰；
 * - 「设置 → 关于」里的「重看新手教程」按钮通过自定义事件重新打开。
 *
 * 与 appUpdater 等其它模块一致：Web Storage 不可用时安全降级，不抛错。
 */

export const ONBOARDING_STORAGE_KEY = 'starlore-onboarding-v1';
export const ONBOARDING_REPLAY_EVENT = 'starlore:replay-onboarding';

export function hasSeenOnboarding(): boolean {
  try {
    return typeof localStorage === 'undefined'
      ? false
      : localStorage.getItem(ONBOARDING_STORAGE_KEY) === 'done';
  } catch {
    return false;
  }
}

export function markOnboardingSeen(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, 'done');
    }
  } catch {
    /* ignore */
  }
}

/**
 * 首启是否自动弹出教程的纯判定。
 *
 * 只有「没看过 && 没有联机/同步深链 && 当前没有顶层弹窗」三者同时成立才弹出；
 * 任一条件不满足就跳过本次，避免教程盖在用户正在处理的入房/同步流程或已开弹层之上。
 */
export function shouldAutoOpenOnboarding(ctx: {
  seen: boolean;
  hasDeepLink?: boolean;
  hasOpenOverlay?: boolean;
}): boolean {
  return ctx.seen === false && !ctx.hasDeepLink && !ctx.hasOpenOverlay;
}

/** 请求重新播放新手教程：App 监听该事件并打开向导 */
export function replayOnboarding(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(ONBOARDING_REPLAY_EVENT));
}
