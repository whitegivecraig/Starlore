/**
 * 存档置顶（收藏）偏好（v0.7.4 M3）。
 *
 * 只存本机 `uiPrefs`（`starlore.pinnedSessions`）：置顶是「这个设备上怎么摆」的偏好，
 * 不进 `PersistedState`、不进同步包，也不改存档 Schema。
 */

import { readUiPrefJson, writeUiPref, type StorageLike } from './uiPrefs.ts';

export const PINNED_SESSIONS_KEY = 'starlore.pinnedSessions';
export const MAX_PINNED_SESSIONS = 200;

/** 读置顶列表：过滤脏值 / 去重 / 上限截断 */
export function listPinnedSessions(storage?: StorageLike | null): string[] {
  const raw = readUiPrefJson<unknown>(PINNED_SESSIONS_KEY, [], storage);
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of raw) {
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_PINNED_SESSIONS) break;
  }
  return out;
}

export function isSessionPinned(id: string, storage?: StorageLike | null): boolean {
  return listPinnedSessions(storage).includes(id);
}

function writePinned(ids: string[], storage?: StorageLike | null): void {
  writeUiPref(PINNED_SESSIONS_KEY, JSON.stringify(ids.slice(0, MAX_PINNED_SESSIONS)), storage);
}

/** 置顶 / 取消置顶，返回操作后的置顶状态 */
export function togglePinnedSession(id: string, storage?: StorageLike | null): boolean {
  if (!id) return false;
  const current = listPinnedSessions(storage);
  const pinned = current.includes(id);
  if (pinned) {
    writePinned(
      current.filter((x) => x !== id),
      storage
    );
  } else {
    writePinned([id, ...current], storage);
  }
  return !pinned;
}

/** 剔除已经删掉的存档 id（列表渲染时用，顺手写回干净列表） */
export function prunePinnedSessions(
  existingIds: Iterable<string>,
  storage?: StorageLike | null
): string[] {
  const existing = new Set(existingIds);
  const current = listPinnedSessions(storage);
  const next = current.filter((id) => existing.has(id));
  if (next.length !== current.length) writePinned(next, storage);
  return next;
}

/** 置顶项排前面（其余相对顺序保持不动，稳定排序） */
export function sortPinnedFirst<T extends { id: string }>(
  items: readonly T[],
  pinned: ReadonlySet<string>
): T[] {
  if (pinned.size === 0) return [...items];
  const head: T[] = [];
  const tail: T[] = [];
  for (const item of items) (pinned.has(item.id) ? head : tail).push(item);
  return [...head, ...tail];
}