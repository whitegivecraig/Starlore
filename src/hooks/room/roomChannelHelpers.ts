/**
 * 联机房间 · 纯逻辑辅助（零 React 依赖）。
 *
 * 从 useRoomChannel.ts 抽出的可单测纯函数：迷雾事件合并、节拍推导、
 * 角色表映射、指令去重与会话持久化记录组装。
 */
import type { Character } from '../../types/index.ts';
import type { RoomSessionRecord } from '../../utils/roomSessionStore.ts';
import type {
  RoomBeatEvent,
  RoomCharacterSummary,
  RoomDirectiveEvent,
  RoomSnapshot,
  RoomTurnEndEvent,
} from '../../utils/roomProtocol.ts';
import type { SessionMeta } from './roomChannelTypes.ts';

/** 持久化节流窗口：guest 高频快照下最多每 3s 写一次 sessionStorage */
export const SESSION_PERSIST_THROTTLE_MS = 3000;

/**
 * 迷雾私密事件合并：按 messageId 去重，并按回合升序排序。
 * 不改输入数组；无新增事件时返回原数组副本（调用方据此跳过 state更新）。
 */
export function mergeFogEvents(
  existing: readonly RoomTurnEndEvent[],
  incoming: readonly RoomTurnEndEvent[]
): RoomTurnEndEvent[] {
  if (incoming.length === 0) return [...existing];
  const known = new Set(existing.map((e) => e.messageId));
  const fresh = incoming.filter((e) => !known.has(e.messageId));
  if (fresh.length === 0) return [...existing];
  return [...existing, ...fresh].sort((a, b) => a.turn - b.turn);
}

/** 当前导演节拍：取公开事件流里最后一条 beat（迷雾私密事件不含 beat） */
export function currentBeatOf(snapshot: RoomSnapshot | null): RoomBeatEvent['beat'] | null {
  const events = snapshot?.events;
  if (!events) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === 'beat') return (e as RoomBeatEvent).beat;
  }
  return null;
}

/** 本地角色存档 → host 权威下发的公开角色摘要 */
export function toCharacterSummaries(
  characters: readonly Character[]
): RoomCharacterSummary[] {
  return characters.map((c) => ({ id: c.id, name: c.name, epithet: c.tagline || undefined }));
}

/** 收件箱追加：directiveId 已存在时保持原数组引用（调用方可跳过更新） */
export function appendUniqueDirective(
  prev: readonly RoomDirectiveEvent[],
  next: RoomDirectiveEvent
): RoomDirectiveEvent[] {
  if (prev.some((d) => d.directiveId === next.directiveId)) return prev as RoomDirectiveEvent[];
  return [...prev, next];
}

/**
 * 会话持久化节流判定：带 lastSeq 的高频调用在窗口内直接跳过；
 * 显式传 0 / undefined（入房、移交等关键节点）立即落盘。
 */
export function shouldPersistSession(
  now: number,
  lastPersistAt: number,
  hasLastSeq: boolean
): boolean {
  if (!hasLastSeq) return true;
  return now - lastPersistAt >= SESSION_PERSIST_THROTTLE_MS;
}

/** 把内存中的会话元信息组装成 sessionStorage 记录（写入交由调用方节流执行） */
export function buildRoomSessionRecord(
  meta: SessionMeta,
  lastSeq: number,
  now: number
): RoomSessionRecord {
  return {
    savedAt: now,
    phase: meta.phase,
    roomId: meta.roomId,
    keyStr: meta.keyStr,
    peerId: meta.peerId,
    name: meta.name,
    characterId: meta.characterId,
    requestedRoleId: meta.requestedRoleId ?? null,
    ready: meta.ready === true,
    memberSecret: meta.memberSecret,
    lastSeq,
    activeSessionId: meta.activeSessionId,
  };
}
