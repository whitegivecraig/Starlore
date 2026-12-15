/**
 * 按页面可见性闸控的定时器
 *
 * 现状问题：自动总结 / 自动精修卡每 5 秒 `check()` 一次，页面被切到后台（或手机锁屏、
 * 切到别的 App）后仍照跑——不产生任何有用结果，却让移动端持续唤醒 CPU、耗电。
 *
 * 本工具把「看不见就停」统一成一处逻辑：
 * - `document.hidden` 时彻底清掉 interval（不是空转）；
 * - 切回前台立即补跑一次，再恢复原节奏（避免「刚回来还要等 5 秒」的迟钝感）；
 * - 依赖注入计时器与可见性，便于用 `node:test` 在无 DOM 环境验证。
 */

export interface VisibilityIntervalDeps {
  setTimer: (task: () => void, intervalMs: number) => unknown;
  clearTimer: (handle: unknown) => void;
  isHidden: () => boolean;
  /** 订阅可见性变化，返回取消订阅函数 */
  subscribe: (listener: () => void) => () => void;
}

export interface VisibilityIntervalHandle {
  /** 开始：当前可见就立即起表；当前隐藏则只登记监听 */
  start: () => void;
  stop: () => void;
  /** 当前是否在计时（供测试与诊断） */
  isRunning: () => boolean;
}

export function createVisibilityInterval(
  task: () => void,
  intervalMs: number,
  deps: VisibilityIntervalDeps
): VisibilityIntervalHandle {
  let timer: unknown = null;
  let started = false;
  let unsubscribe: (() => void) | null = null;

  const arm = () => {
    if (timer !== null) return;
    timer = deps.setTimer(() => task(), intervalMs);
  };

  const disarm = () => {
    if (timer === null) return;
    deps.clearTimer(timer);
    timer = null;
  };

  const onVisibility = () => {
    if (!started) return;
    if (deps.isHidden()) {
      disarm();
      return;
    }
    // 回到前台：先补跑一次（把后台期间该做的事补上），再按原节奏继续
    task();
    arm();
  };

  return {
    start() {
      if (started) return;
      started = true;
      unsubscribe = deps.subscribe(onVisibility);
      if (!deps.isHidden()) arm();
    },
    stop() {
      started = false;
      disarm();
      unsubscribe?.();
      unsubscribe = null;
    },
    isRunning() {
      return timer !== null;
    },
  };
}

/** 浏览器实现：包一层 window / document，业务侧直接用这个 */
export function createBrowserVisibilityInterval(
  task: () => void,
  intervalMs: number
): VisibilityIntervalHandle {
  if (typeof window === 'undefined') {
    // Node / SSR（单测、bench）：没有可见性概念，退化为普通定时器，保持既有语义
    return createVisibilityInterval(task, intervalMs, {
      setTimer: (fn, ms) => setInterval(fn, ms),
      clearTimer: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      isHidden: () => false,
      subscribe: () => () => undefined,
    });
  }
  return createVisibilityInterval(task, intervalMs, {
    setTimer: (fn, ms) => window.setInterval(fn, ms),
    clearTimer: (handle) => window.clearInterval(handle as number),
    isHidden: () => document.visibilityState === 'hidden',
    subscribe: (listener) => {
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
  });
}