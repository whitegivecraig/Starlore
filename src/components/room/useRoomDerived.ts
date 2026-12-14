/**
 * 房间快照派生数据：把公开事件与迷雾私密事件按时间交织成可见动态流、
 * 最新回合时间戳（guest 指令「已进入动态流」判定用）、当前导演节拍，
 * 以及场景状态条（世界账本）数据。
 */

import { useMemo } from 'react';
import type { Character, ChatSession, WorldLedger } from '../../types/index.ts';
import {
  isEventVisibleTo,
  type RoomBeatEvent,
  type RoomEvent,
  type RoomTurnEndEvent,
} from '../../utils/roomProtocol.ts';
import type { RoomChannelState } from '../../hooks/useRoomChannel.ts';
import { roomEventSortKey } from './roomBeats.ts';

/** 角色名优先用 host 下发的公开列表，旧存档没这个角色时再退回本地 */
function characterNameOf(
  state: RoomChannelState,
  characters: Character[],
  id?: string
): string | undefined {
  if (!id) return undefined;
  return state.characters.find((c) => c.id === id)?.name ?? characters.find((c) => c.id === id)?.name;
}

/**
 * 战争迷雾：host 看全部，guest 只看与自己角色相关的回合事件。
 * 私密 turnEnd 不在快照 events 里，由 state.fogEvents（各自专属加密投递）
 * 按时间戳交织进公开流，保持真实叙事顺序。
 */
export function useRoomDerivations(
  state: RoomChannelState,
  characters: Character[],
  myCharacterId: string | undefined
): {
  visibleEvents: RoomEvent[];
  latestTurnAt: number;
  currentBeat?: RoomBeatEvent['beat'];
  /** 行动收集进度：谁已提交 / 谁还在等（按指令作者推导，成员表不含 DM 自己） */
  actionProgress: { done: string[]; waiting: string[] } | null;
} {
  const visibleEvents = useMemo(() => {
    const snap = state.snapshot;
    if (!snap) return [];
    let publicEvents: RoomEvent[];
    if (state.phase === 'host') {
      publicEvents = snap.events;
    } else {
      const allIds = Array.from(
        new Set([...characters.map((c) => c.id), ...state.characters.map((c) => c.id)])
      );
      publicEvents = snap.events.filter((e) =>
        isEventVisibleTo(e, myCharacterId, allIds, state.myPeerId ?? undefined)
      );
    }
    const knownTurnEndIds = new Set(
      publicEvents.flatMap((e) =>
        e.kind === 'turnEnd' ? [(e as RoomTurnEndEvent).messageId] : []
      )
    );
    const merged = [...publicEvents];
    for (const fog of state.fogEvents) {
      if (!knownTurnEndIds.has(fog.messageId)) merged.push(fog);
    }
    return merged.sort((a, b) => roomEventSortKey(a) - roomEventSortKey(b));
  }, [state.snapshot, state.phase, state.fogEvents, myCharacterId, characters, state.characters, state.myPeerId]);

  /** 动态流里最新回合的时间戳：guest 指令若在它之前发出且已送达即视为「已进入动态流」 */
  const latestTurnAt = useMemo(() => {
    let max = 0;
    for (const e of visibleEvents) {
      if (e.kind !== 'turnEnd') continue;
      const at = (e as RoomTurnEndEvent).at ?? 0;
      if (at > max) max = at;
    }
    return max;
  }, [visibleEvents]);

  /** 当前导演节拍：取动态流里最后一条 beat 事件 */
  const currentBeat = useMemo(() => {
    const events = state.snapshot?.events;
    if (!events) return undefined;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.kind === 'beat') return (e as RoomBeatEvent).beat;
    }
    return undefined;
  }, [state.snapshot]);

  const actionProgress = useMemo(() => {
    if (state.phase !== 'host') return null;
    const submitted = new Set(state.directives.map((d) => d.authorPeerId));
    const players = state.members.filter((m) => m.role !== 'dm');
    const done = players.filter((m) => submitted.has(m.peerId)).map((m) => m.name);
    const waiting = players.filter((m) => !submitted.has(m.peerId)).map((m) => m.name);
    return { done, waiting };
  }, [state.phase, state.members, state.directives]);

  return { visibleEvents, latestTurnAt, currentBeat, actionProgress };
}

/** 所选剧本的登场角色：优先 castIds，缺省退回该存档的全量角色表 */
export function useSelectedSession(
  sessions: ChatSession[],
  selectedSessionId: string,
  activeSession: ChatSession,
  characters: Character[]
): { selectedSession: ChatSession; castCharacters: Character[] } {
  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? activeSession,
    [sessions, selectedSessionId, activeSession]
  );
  const castCharacters = useMemo(() => {
    const byId = new Map(characters.map((c) => [c.id, c]));
    const castIds = selectedSession.castIds ?? [];
    const fromCast = castIds
      .map((id) => byId.get(id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
    if (fromCast.length > 0 || castIds.length > 0) return fromCast;
    return characters;
  }, [selectedSession, characters]);
  return { selectedSession, castCharacters };
}

/** 场景状态条数据：优先用快照里的世界账本（guest 也拿得到），没有再退本地存档 */
export function useRoomScene(
  state: RoomChannelState,
  activeSession: ChatSession,
  characters: Character[],
  currentBeat: RoomBeatEvent['beat'] | undefined
): { sceneWorld: WorldLedger | null; presentNames: string[]; showSceneBar: boolean } {
  const sceneWorld = state.snapshot?.worldState ?? activeSession.worldState ?? null;
  const presentNames = useMemo(
    () =>
      (sceneWorld?.presentCharacterIds ?? [])
        .map((id) => characterNameOf(state, characters, id))
        .filter((n): n is string => !!n),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sceneWorld, state.characters, characters]
  );
  const showSceneBar =
    !!sceneWorld &&
    (!!sceneWorld.timeLabel ||
      !!sceneWorld.location ||
      !!sceneWorld.weather ||
      presentNames.length > 0 ||
      !!currentBeat);
  return { sceneWorld, presentNames, showSceneBar };
}
