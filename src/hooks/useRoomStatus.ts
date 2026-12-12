/**
 * 联机房间 · 全局轻量状态（供 TopBar 等房间面板之外的 UI 感知）
 *
 * useRoomChannel 在房间生命周期里把「是否在房、几人在线、是否断线、几条未认领指令」
 * 写进这里；TopBar 用 useSyncExternalStore 订阅，收起面板也能一眼看到房间健康度。
 * 面板本身仍是唯一的事实来源（hook），这里只做广播快照，不做业务裁决。
 */

import { useSyncExternalStore } from 'react';
import type { RoomPhase } from './useRoomChannel.ts';
import type { RoomBeatEvent } from '../utils/roomProtocol.ts';

export interface RoomStatus {
  /** 当前是否在房间里 */
  active: boolean;
  phase: RoomPhase | null;
  /** 在线成员数（不含已移出的） */
  onlineCount: number;
  /** guest 拉不到 host / host 发布持续失败 */
  linkDown: boolean;
  /** DM 侧未认领的玩家指令条数 */
  unreadDirectives: number;
  /** 当前导演节拍（公开信息，供状态栏卡片等扩展读取） */
  beat: RoomBeatEvent['beat'] | null;
}

const initialStatus: RoomStatus = {
  active: false,
  phase: null,
  onlineCount: 0,
  linkDown: false,
  unreadDirectives: 0,
  beat: null,
};

let current: RoomStatus = initialStatus;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

/** 由 useRoomChannel 调用：整体覆盖式更新 */
export function publishRoomStatus(patch: Partial<RoomStatus>): void {
  const next = { ...current, ...patch };
  if (
    next.active === current.active &&
    next.phase === current.phase &&
    next.onlineCount === current.onlineCount &&
    next.linkDown === current.linkDown &&
    next.unreadDirectives === current.unreadDirectives &&
    next.beat === current.beat
  ) {
    return;
  }
  current = next;
  emit();
}

export function resetRoomUnread(): void {
  publishRoomStatus({ unreadDirectives: 0 });
}

/** 新指令到达 +1；被认领/忽略的按条数扣减（不低于 0） */
export function addRoomUnread(delta: number): void {
  publishRoomStatus({ unreadDirectives: Math.max(0, current.unreadDirectives + delta) });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function getSnapshot(): RoomStatus {
  return current;
}

/** TopBar / 其它面板外 UI 订阅房间状态 */
export function useRoomStatus(): RoomStatus {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
