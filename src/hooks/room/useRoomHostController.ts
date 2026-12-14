/**
 * 联机房间 · 房主（host）生命周期控制器。
 *
 * 覆盖：建房开播、快照广播、指令收件箱、房主移交与接管、断线恢复（host 分支）。
 * 只做房间层逻辑，不渲染 UI；行为与拆分前逐字一致。
 */
import { useCallback } from 'react';
import { useAppEntities, useAppSessions } from '../../store/useAppStore.ts';
import { uid } from '../../utils/id.ts';
import { RelayHost } from '../../utils/relayHost.ts';
import { RoomPeerClient } from '../../utils/roomPeerClient.ts';
import { createRoomTransport } from '../../utils/roomTransport.ts';
import {
  createMemberSecret,
  createRoomInvitation,
  normalizeRoomSnapshot,
  roomChannelKey,
  unpackRoomPayload,
} from '../../utils/roomProtocol.ts';
import type {
  RoomBeatEvent,
  RoomDirectiveEvent,
  RoomPhase as RoomPhaseValue,
  RoomSnapshot,
} from '../../utils/roomProtocol.ts';
import type { RoomSessionRecord } from '../../utils/roomSessionStore.ts';
import { clearRoomSession } from '../../utils/roomSessionStore.ts';
import { addRoomUnread, resetRoomUnread } from '../useRoomStatus.ts';
import { appendUniqueDirective, toCharacterSummaries } from './roomChannelHelpers.ts';
import { buildHostHandlers } from './roomHostHandlers.ts';
import type {
  RoomControllerContext,
  StartHostOptions,
} from './roomChannelTypes.ts';
import { initialState } from './roomChannelTypes.ts';

export interface RoomHostController {
  startHost: (name: string, options?: StartHostOptions) => Promise<void>;
  takeOverAsHost: () => Promise<void>;
  handoverHost: (peerId: string) => Promise<void>;
  pushBeat: (beat: RoomBeatEvent['beat']) => void;
  assignMemberCharacter: (peerId: string, characterId: string | undefined) => void;
  kickMember: (peerId: string) => void;
  setRoomPhase: (phase: RoomPhaseValue) => void;
  restoreHost: (rec: RoomSessionRecord, relay: string) => Promise<void>;
  /** host 端指令直接进自己的收集箱（不依赖上行链路） */
  sendHostDirective: (
    text: string,
    options?: { mode?: 'ic' | 'ooc'; characterName?: string }
  ) => string | null;
}

export function useRoomHostController(ctx: RoomControllerContext): RoomHostController {
  const {
    hostRef,
    peerRef,
    sessionMetaRef,
    relayUrl,
    patchState,
    setState,
    mergeFogEvents,
    persistSession,
    ensureRelayReachable,
  } = ctx;
  const { activeSession } = useAppSessions();
  const { characters } = useAppEntities();

  const startHost = useCallback(
    async (name: string, options?: StartHostOptions) => {
      patchState({ busy: true, error: null });
      const relay = await ensureRelayReachable();
      if (!relay) return;
      try {
        const invitation = createRoomInvitation();
        const hostPeerId = uid('p');
        const transport = createRoomTransport({ baseUrl: relay });
        const sessionId = options?.sessionId || activeSession.id;
        const host = new RelayHost({
          roomId: invitation.roomId,
          keyStr: invitation.keyStr,
          hostPeerId,
          hostName: name.trim() || '地下城主',
          activeSessionId: sessionId,
          transport,
          ...buildHostHandlers({ patchState, setState, mergeFogEvents }),
        });
        hostRef.current = host;
        await host.start();
        sessionMetaRef.current = {
          phase: 'host',
          roomId: invitation.roomId,
          keyStr: invitation.keyStr,
          peerId: hostPeerId,
          name: name.trim() || '地下城主',
          activeSessionId: sessionId,
        };
        persistSession();
        host.setCharacters(toCharacterSummaries(characters));
        // 大厅要素：世界观简介 + 开放认领角色 + 阶段置为 lobby
        const ruleset = options?.ruleset ?? 'free';
        const worldTitle =
          options?.worldTitle?.trim() ||
          (sessionId === activeSession.id ? activeSession.title : '') ||
          '未命名剧本';
        const worldSummary = options?.worldSummary ?? '';
        host.setWorldIntro({ title: worldTitle, summary: worldSummary, ruleset });
        const playableRoleIds = options?.playableRoleIds;
        if (playableRoleIds && playableRoleIds.length > 0) {
          const byId = new Map(characters.map((c) => [c.id, c]));
          host.setPlayableRoles(
            playableRoleIds
              .map((id) => byId.get(id))
              .filter((c): c is NonNullable<typeof c> => Boolean(c))
              .map((c) => ({ id: c.id, name: c.name, title: c.tagline || undefined }))
          );
        } else {
          host.setPlayableRoles([]);
        }
        host.setRoomPhase('lobby');
        setState((prev) => ({
          ...prev,
          phase: 'host',
          invitationCode: invitation.code,
          snapshot: host.currentSnapshot,
          members: host.currentSnapshot.members,
          characters: host.currentSnapshot.characters,
          myPeerId: hostPeerId,
          busy: false,
        }));
      } catch (e) {
        // 开播失败（如中转返回网页）时清掉半成品，避免留下不存在的"房间"
        hostRef.current = null;
        sessionMetaRef.current = null;
        patchState({ busy: false, error: e instanceof Error ? e.message : String(e) });
      }
    },
    [
      activeSession.id,
      activeSession.title,
      characters,
      hostRef,
      mergeFogEvents,
      patchState,
      persistSession,
      sessionMetaRef,
      setState,
      ensureRelayReachable,
    ]
  );

  /**
   * guest 收到指向自己的移交控制帧：用当前快照（hostPeerId 换成自己）新建 RelayHost 接管，
   * 原 RoomPeerClient 停止；角色表 / 世界账本切到本机存档。seq 从旧快照续推，不会倒退。
   */
  const takeOverAsHost = useCallback(async () => {
    const peer = peerRef.current;
    const meta = sessionMetaRef.current;
    if (!peer || !meta || meta.phase !== 'guest') return;
    const prevSnap = peer.currentSnapshot;
    peer.stop();
    peerRef.current = null;
    const initial =
      prevSnap && prevSnap.roomId === meta.roomId
        ? { ...prevSnap, hostPeerId: meta.peerId, closedAt: undefined }
        : undefined;
    try {
      const host = new RelayHost({
        roomId: meta.roomId,
        keyStr: meta.keyStr,
        hostPeerId: meta.peerId,
        hostName: meta.name,
        activeSessionId: activeSession.id,
        transport: createRoomTransport({ baseUrl: relayUrl }),
        initialSnapshot: initial,
        ...buildHostHandlers({ patchState, setState, mergeFogEvents }),
      });
      hostRef.current = host;
      await host.start();
      sessionMetaRef.current = { ...meta, phase: 'host', memberSecret: undefined };
      host.setCharacters(toCharacterSummaries(characters));
      persistSession();
      patchState({
        phase: 'host',
        invitationCode: `RM-${meta.roomId}.${meta.keyStr}`,
        snapshot: host.currentSnapshot,
        members: host.currentSnapshot.members,
        characters: host.currentSnapshot.characters,
        linkDown: false,
        busy: false,
        notice: '你已接管房主：继续推进本房间。',
      });
    } catch (e) {
      // 接管失败：保持 guest 身份，等待下一次轮询 / 用户手动处理
      patchState({ error: e instanceof Error ? e.message : String(e) });
    }
  }, [
    activeSession.id,
    characters,
    hostRef,
    mergeFogEvents,
    patchState,
    peerRef,
    persistSession,
    relayUrl,
    sessionMetaRef,
    setState,
  ]);

  /**
   * 房主移交：先写控制帧（host.handoverTo 内部会先把未发布状态推完再停），
   * 随后本机降级为普通 guest 继续留在房间。目标成员由其客户端的 onHandover 接管。
   */
  const handoverHost = useCallback(async (peerId: string) => {
    const host = hostRef.current;
    const meta = sessionMetaRef.current;
    if (!host || host.isClosed || !meta || meta.phase !== 'host') return;
    patchState({ busy: true, error: null });
    try {
      await host.handoverTo(peerId);
    } catch (e) {
      patchState({ busy: false, error: e instanceof Error ? e.message : String(e) });
      return;
    }
    hostRef.current = null;
    // 原 host 降级为 guest：保留 peerId / 名字，新生成自己的私密投递秘密
    const memberSecret = createMemberSecret();
    const peer = new RoomPeerClient({
      roomId: meta.roomId,
      keyStr: meta.keyStr,
      peerId: meta.peerId,
      name: meta.name,
      transport: createRoomTransport({ baseUrl: relayUrl }),
      memberSecret,
      onSnapshot: (snapshot) => {
        setState((prev) => ({
          ...prev,
          snapshot,
          members: snapshot.members,
          characters: snapshot.characters,
          linkDown: false,
        }));
        persistSession(snapshot.seq);
      },
      onClosed: () => {
        clearRoomSession();
        patchState({ notice: '房主已关闭房间。', fogEvents: [] });
      },
      onHostAway: () =>
        patchState({ linkDown: true, notice: '连接中断：迟迟拉不到房主的快照。' }),
      onRemoved: () => {
        clearRoomSession();
        peerRef.current?.stop();
        patchState({ ...initialState, notice: '你已被移出房间。' });
      },
      onFogEvents: mergeFogEvents,
      onError: (e) => patchState({ error: e.message }),
    });
    peerRef.current = peer;
    try {
      await peer.start();
    } catch (e) {
      patchState({ error: e instanceof Error ? e.message : String(e) });
    }
    sessionMetaRef.current = { ...meta, phase: 'guest', memberSecret };
    persistSession(0);
    resetRoomUnread();
    patchState({
      phase: 'guest',
      directives: [],
      linkDown: false,
      busy: false,
      notice: '已将房主移交给对方，你现在以玩家身份留在房间。',
    });
  }, [mergeFogEvents, hostRef, patchState, peerRef, persistSession, relayUrl, sessionMetaRef, setState]);

  const pushBeat = useCallback(
    (beat: RoomBeatEvent['beat']) => {
      const host = hostRef.current;
      if (!host || host.isClosed) return;
      void host.pushBeat(beat);
    },
    [hostRef]
  );

  const assignMemberCharacter = useCallback(
    (peerId: string, characterId: string | undefined) => {
      hostRef.current?.assignMemberCharacter(peerId, characterId);
    },
    [hostRef]
  );

  const kickMember = useCallback(
    (peerId: string) => {
      hostRef.current?.kickMember(peerId);
    },
    [hostRef]
  );

  /** host：大厅 / 跑团阶段切换 */
  const setRoomPhase = useCallback(
    (phase: RoomPhaseValue) => {
      hostRef.current?.setRoomPhase(phase);
    },
    [hostRef]
  );

  /** 断线恢复（host 分支）：读回上次广播的快照，seq / 事件流接着走 */
  const restoreHost = useCallback(
    async (rec: RoomSessionRecord, relay: string) => {
      const transport = createRoomTransport({ baseUrl: relay });
      // 先读回自己上次广播的快照：seq / 事件流都接着走，guest 端不会因 seq 倒退而丢更新
      let initial: RoomSnapshot | undefined;
      try {
        const raw = await transport.get(roomChannelKey(rec.roomId));
        if (raw) {
          const restored = normalizeRoomSnapshot(await unpackRoomPayload(raw, rec.keyStr));
          if (restored) initial = restored;
        }
      } catch {
        // 读不到旧快照：按新房间起播（极端情况）
      }
      const host = new RelayHost({
        roomId: rec.roomId,
        keyStr: rec.keyStr,
        hostPeerId: rec.peerId,
        hostName: rec.name,
        activeSessionId: rec.activeSessionId,
        transport,
        initialSnapshot: initial,
        ...buildHostHandlers({ patchState, setState, mergeFogEvents }),
      });
      hostRef.current = host;
      await host.start();
      sessionMetaRef.current = {
        phase: 'host',
        roomId: rec.roomId,
        keyStr: rec.keyStr,
        peerId: rec.peerId,
        name: rec.name,
        activeSessionId: rec.activeSessionId,
      };
      host.setCharacters(toCharacterSummaries(characters));
      persistSession();
      patchState({
        phase: 'host',
        invitationCode: `RM-${rec.roomId}.${rec.keyStr}`,
        snapshot: host.currentSnapshot,
        members: host.currentSnapshot.members,
        characters: host.currentSnapshot.characters,
        myPeerId: rec.peerId,
        restoring: false,
        busy: false,
        notice: '已从断线中恢复：继续广播原房间。',
      });
    },
    [characters, hostRef, mergeFogEvents, patchState, persistSession, sessionMetaRef, setState]
  );

  const sendHostDirective = useCallback(
    (
      text: string,
      options?: { mode?: 'ic' | 'ooc'; characterName?: string }
    ): string | null => {
      const meta = sessionMetaRef.current;
      if (!meta || meta.phase !== 'host') return null;
      const directive: RoomDirectiveEvent = {
        kind: 'directive',
        directiveId: uid('dir'),
        authorPeerId: meta.peerId,
        authorName: meta.name,
        text: text.trim(),
        mode: options?.mode ?? 'ic',
        characterName: options?.characterName,
        at: Date.now(),
      };
      if (directive.text) {
        hostRef.current?.appendDirective(directive);
        setState((prev) => ({
          ...prev,
          directives: appendUniqueDirective(prev.directives, directive),
        }));
        addRoomUnread(1);
      }
      return directive.directiveId;
    },
    [hostRef, sessionMetaRef, setState]
  );

  return {
    startHost,
    takeOverAsHost,
    handoverHost,
    pushBeat,
    assignMemberCharacter,
    kickMember,
    setRoomPhase,
    restoreHost,
    sendHostDirective,
  };
}
