import {
  DEFAULT_PREFETCH_ORDER,
  loadPrefetchHabits,
  rankPrefetchKeys,
  shouldSkipPrefetch,
  type PrefetchKey,
} from '../utils/prefetchHabits.ts';

const LOADERS: Record<PrefetchKey, () => Promise<unknown>> = {
  moreMenu: () => import('../components/chat/MessageMoreMenuPopup.tsx'),
  sessions: () => import('../components/SessionsDrawer.tsx'),
  archive: () => import('../components/SceneStatusDrawer.tsx'),
  settings: () => import('../components/SettingsModal.tsx'),
  apiPanel: () => import('../components/settings/ApiPanel.tsx'),
  characters: () => import('../components/settings/CharactersPanel.tsx'),
  agent: () => import('../components/AgentWorkbenchModal.tsx'),
  room: () => import('../components/RoomModal.tsx'),
};

const prefetched = new Set<PrefetchKey>();
let started = false;

function scheduleIdle(task: () => void): void {
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    (window as Window & {
      requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number;
    }).requestIdleCallback(task, { timeout: 2500 });
  } else {
    globalThis.setTimeout(task, 350);
  }
}

/**
 * 启动一次性的空闲队列预热：按本地学习到的点击习惯排序，
 * 每次浏览器空闲只预取 1 个分块，绝不阻塞首屏渲染或滚动/打字。
 */
export function startIdlePrefetch(): void {
  if (started || shouldSkipPrefetch()) return;
  started = true;
  const queue = rankPrefetchKeys(loadPrefetchHabits(), DEFAULT_PREFETCH_ORDER).filter(
    (k) => !prefetched.has(k)
  );
  const runNext = () => {
    const key = queue.shift();
    if (!key) return;
    prefetched.add(key);
    void LOADERS[key]()
      .catch(() => {
        prefetched.delete(key);
      })
      .finally(() => {
        if (queue.length > 0) scheduleIdle(runNext);
      });
  };
  scheduleIdle(runNext);
}
