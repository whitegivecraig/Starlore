const prefetched = new WeakSet<() => Promise<unknown>>();

/**
 * 悬停 / 聚焦意图预取：延迟 delayMs 后执行一次动态 import()，同一 loader 自动去重。
 * 仅在用户交互意图时触发，不影响首屏字节预算。
 */
export function createIntentPrefetch(loader: () => Promise<unknown>, delayMs = 120) {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const trigger = () => {
    if (prefetched.has(loader) || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      if (prefetched.has(loader)) return;
      prefetched.add(loader);
      void loader().catch(() => {
        // 网络抖动或离线时允许下次重试
        prefetched.delete(loader);
      });
    }, delayMs);
  };

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    onPointerEnter: trigger,
    onFocus: trigger,
    onPointerLeave: cancel,
    onBlur: cancel,
  };
}
