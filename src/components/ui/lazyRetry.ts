import { lazy, type ComponentType } from 'react';

const RELOAD_GUARD_KEY = 'starlore.chunk_reload_at';
const RELOAD_COOLDOWN_MS = 15_000;

export function isChunkLoadError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === 'string'
        ? err
        : String(err ?? '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\d]+ failed|ChunkLoadError/i.test(
    msg
  );
}

/**
 * 在部署新版本导致旧 hash chunk 失效时，带冷却保护地自动刷新页面以拉取最新 index.html；
 * 15 秒内已刷新过则不再死循环，交由 ErrorBoundary 展示手动刷新/重试按钮。
 */
export function tryAutoReloadForChunk(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.sessionStorage.getItem(RELOAD_GUARD_KEY);
    const last = raw ? Number(raw) : 0;
    if (Number.isFinite(last) && Date.now() - last < RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

/**
 * 带自动重试与版本更新平滑恢复的 React.lazy 包装器：
 * 1. 网络瞬断时延迟 350ms 重试一次；
 * 2. 若仍为动态模块加载失败（常见于发版后旧页面请求已删除的旧 hash 文件），自动触发单次页面刷新；
 * 3. 刷新冷却期内或离线时抛出错误交由 ErrorBoundary 兜底。
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      return await importer();
    } catch (firstErr) {
      if (!isChunkLoadError(firstErr)) {
        throw firstErr;
      }
      await new Promise((r) => setTimeout(r, 350));
      try {
        return await importer();
      } catch (secondErr) {
        if (isChunkLoadError(secondErr)) {
          tryAutoReloadForChunk();
        }
        throw secondErr;
      }
    }
  });
}
