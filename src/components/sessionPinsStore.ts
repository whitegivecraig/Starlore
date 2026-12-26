/**
 * 置顶列表的本机存储 + 订阅（v0.7.4 M3）。
 * 数据只写本机 uiPrefs（见 utils/sessionPrefs.ts），不进存档状态、不进同步包；
 * 多个置顶按钮 / 筛选切换共享同一份快照，靠 useSyncExternalStore 同步。
 */

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import {
  listPinnedSessions,
  prunePinnedSessions,
  togglePinnedSession,
} from '../utils/sessionPrefs.ts';

function safeList(): string[] {
  try {
    return listPinnedSessions();
  } catch {
    return [];
  }
}

let snapshotIds: string[] = safeList();
const listeners = new Set<() => void>();

function getSnapshot(): string[] {
  return snapshotIds;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function refresh(): void {
  snapshotIds = safeList();
  for (const fn of Array.from(listeners)) fn();
}

/** 读置顶列表并暴露切换方法；列表变化时所有挂载了本 hook 的组件一起刷新 */
export function usePinnedSessions() {
  const ids = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const pinned = useMemo(() => new Set(ids), [ids]);
  const toggle = useCallback((id: string) => {
    togglePinnedSession(id);
    refresh();
  }, []);
  return { pinned, count: ids.length, toggle };
}

/** 把已经删掉的存档从置顶列表里剔掉（顺手写回干净列表） */
export function prunePins(validIds: Iterable<string>): void {
  const before = snapshotIds.join('|');
  prunePinnedSessions(validIds);
  const after = safeList();
  if (after.join('|') !== before) {
    snapshotIds = after;
    for (const fn of Array.from(listeners)) fn();
  }
}
