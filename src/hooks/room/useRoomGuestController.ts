/**
 * 联机房间 · 客机（guest）生命周期控制器。
 *
 * 覆盖：解析邀请码入房、快照轮询、断线恢复（guest 分支）、指令 / 暗骰上行、
 * 角色认领与准备态、加入前角色表预览。只做房间层逻辑，不渲染 UI；
 * 行为与拆分前逐字一致。
 */
import { useCallback } from 'react';
import { useAppSessions } from '../../store/useAppStore.ts';
import { uid } from '../../utils/id.ts';
import { RoomPeerClient } from '../../utils/roomPeerClient.ts';
import {
  createMemberSecret,
  normalizeRoomSnapshot,
  parseRoomInvitation,
  roomChannelKey,
  unpackRoomPayload,
} from '../../utils/roomProtocol.ts';
import type { RoomCharacterSummary, RoomSnapshot } from '../../utils/roomProtocol.ts';
import { clearRoomSession, type RoomSessionRecord } from '../../utils/roomSessionStore.ts';
import { createRoomTransport } from '../../utils/roomTransport.ts';
import type { RoomControllerContext } from './roomChannelTypes.ts';
import { initialState } from './roomChannelTypes.ts';

export interface RoomGuestController {
  joinRoom: (
    code: string,
    name: string,
    characterId?: string,
    relayOverride?: string
  ) => Promise<void>;
  /** 断线恢复（guest 分支）：从 lastSeq 续读，复用原私密投递秘密 */
  restoreGuest: (rec: RoomSessionRecord, relay: string) => Promise<void>;
  sendRoll: (expression: string, secretToDm: boolean) => Promise<string | null>;
  requestRole: (roleId: string | null) => Promise<void>;
  setPlayerReady: (ready: boolean) => Promise<void>;
  fetchRoomPreview: (code: string) => Promise<RoomCharacterSummary[] | null>;
}

export function useRoomGuestController(ctx: RoomControllerContext): RoomGuestController {
  const {
    peerRef,
    sessionMetaRef,
    relayUrl,
    patchState,
    setState,
    mergeFogEvents,
    persistSession,
    ensureRelayReachable,
    takeOverAsHostRef,
  } = ctx;
  const { activeSession } = useAppSessions();

  /** guest 回调三件套（入房 / 恢复 / host 降级共用） */
  const buildGuestHandlers = useCallback(
    (opts: { persistOnSnapshot?: boolean }) => ({
      onSnapshot: (snapshot: RoomSnapshot) => {
        setState((prev) => ({
          ...prev,
          snapshot,
          members: snapshot.members,
          characters: snapshot.characters,
          linkDown: false,
        }));
        if (opts.persistOnSnapshot) persistSession(snapshot.seq);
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
        // 被踢后直接收回房间视图：快照是公开密文，留在房间里等于继续旁观后续动态
        patchState({ ...initialState, notice: '你已被房主移出房间。' });
      },
      onFogEvents: mergeFogEvents,
      onHandover: () => {
        void takeOverAsHostRef.current?.();
      },
      onError: (e: Error) => patchState({ error: e.message }),
    }),
    [mergeFogEvents, patchState, peerRef, persistSession, setState, takeOverAsHostRef]
  );

  const joinRoom = useCallback(
    async (code: string, name: string, characterId?: string, relayOverride?: string) => {
      const parsed = parseRoomInvitation(code);
      if (!parsed) {
        patchState({ error: '邀请码格式不对：应为 RM-<房间号>.<密钥>，请检查是否复制完整。' });
        return;
      }
      patchState({ busy: true, error: null, previewCharacters: null });
      const relay = await ensureRelayReachable(relayOverride);
      if (!relay) return;
      try {
        const transport = createRoomTransport({ baseUrl: relay });
        const peerId = uid('p');
        const memberSecret = createMemberSecret();
        const peer = new RoomPeerClient({
          roomId: parsed.roomId,
          keyStr: parsed.keyStr,
          peerId,
          name: name.trim() || '无名旅人',
          characterId,
          transport,
          memberSecret,
          ...buildGuestHandlers({}),
        });
        peerRef.current = peer;
        await peer.start();
        sessionMetaRef.current = {
          phase: 'guest',
          roomId: parsed.roomId,
          keyStr: parsed.keyStr,
          peerId,
          name: name.trim() || '无名旅人',
          characterId,
          memberSecret,
          activeSessionId: activeSession.id,
        };
        persistSession(0);
        setState((prev) => ({
          ...prev,
          phase: 'guest',
          snapshot: peer.currentSnapshot,
          members: peer.currentSnapshot?.members ?? [],
          characters: peer.currentSnapshot?.characters ?? [],
          myPeerId: peerId,
          busy: false,
        }));
      } catch (e) {
        peerRef.current = null;
        patchState({ busy: false, error: e instanceof Error ? e.message : String(e) });
      }
    },
    [activeSession.id, buildGuestHandlers, ensureRelayReachable, patchState, peerRef, persistSession, sessionMetaRef, setState]
  );

  /** 刷新后静默重连（guest 分支）：复用上次秘密，否则自己历史的迷雾块解不开 */
  const restoreGuest = useCallback(
    async (rec: RoomSessionRecord, relay: string) => {
      const transport = createRoomTransport({ baseUrl: relay });
      const peer = new RoomPeerClient({
        roomId: rec.roomId,
        keyStr: rec.keyStr,
        peerId: rec.peerId,
        name: rec.name,
        characterId: rec.characterId,
        initialLastSeq: rec.lastSeq,
        transport,
        memberSecret: rec.memberSecret,
        // 断线前认领的角色 / 准备状态继续有效
        requestedRoleId: rec.requestedRoleId ?? null,
        ready: rec.ready === true,
        ...buildGuestHandlers({ persistOnSnapshot: true }),
      });
      peerRef.current = peer;
      await peer.start();
      sessionMetaRef.current = {
        phase: 'guest',
        roomId: rec.roomId,
        keyStr: rec.keyStr,
        peerId: rec.peerId,
        name: rec.name,
        characterId: rec.characterId,
        requestedRoleId: rec.requestedRoleId ?? null,
        ready: rec.ready === true,
        memberSecret: rec.memberSecret,
        activeSessionId: rec.activeSessionId,
      };
      persistSession(peer.currentSnapshot?.seq ?? 0);
      patchState({
        phase: 'guest',
        snapshot: peer.currentSnapshot,
        members: peer.currentSnapshot?.members ?? [],
        characters: peer.currentSnapshot?.characters ?? [],
        myPeerId: rec.peerId,
        restoring: false,
        busy: false,
        notice: '已从断线中恢复：继续跟随原房间。',
      });
    },
    [buildGuestHandlers, patchState, peerRef, persistSession, sessionMetaRef]
  );

  /** 玩家掷骰：guest 通过上行上抛；host 自己作为 DM 不需要给自己投 */
  const sendRoll = useCallback(
    async (expression: string, secretToDm: boolean) => {
      const peer = peerRef.current;
      if (!peer) return null;
      return peer.sendRoll(expression, secretToDm);
    },
    [peerRef]
  );

  /** guest：认领 / 放弃角色，并记进会话凭证（刷新后继续生效） */
  const requestRole = useCallback(
    async (roleId: string | null) => {
      const peer = peerRef.current;
      if (!peer) return;
      await peer.requestRole(roleId);
      const meta = sessionMetaRef.current;
      if (meta?.phase === 'guest') {
        sessionMetaRef.current = { ...meta, requestedRoleId: roleId };
        persistSession();
      }
    },
    [persistSession, peerRef, sessionMetaRef]
  );

  /** guest：大厅准备状态 */
  const setPlayerReady = useCallback(
    async (ready: boolean) => {
      const peer = peerRef.current;
      if (!peer) return;
      await peer.setReady(ready);
      const meta = sessionMetaRef.current;
      if (meta?.phase === 'guest') {
        sessionMetaRef.current = { ...meta, ready };
        persistSession();
      }
    },
    [persistSession, peerRef, sessionMetaRef]
  );

  /** 加入前预览 host 角色表：邀请码自带密钥，可以直接读公开快照 */
  const fetchRoomPreview = useCallback(
    async (code: string) => {
      const parsed = parseRoomInvitation(code);
      if (!parsed) {
        patchState({ previewCharacters: null });
        return null;
      }
      try {
        const transport = createRoomTransport({ baseUrl: relayUrl });
        const raw = await transport.get(roomChannelKey(parsed.roomId));
        if (!raw) throw new Error('empty');
        const snap = normalizeRoomSnapshot(await unpackRoomPayload(raw, parsed.keyStr));
        if (!snap) throw new Error('bad payload');
        patchState({ previewCharacters: snap.characters });
        return snap.characters;
      } catch {
        patchState({ previewCharacters: null });
        return null;
      }
    },
    [patchState, relayUrl]
  );

  return {
    joinRoom,
    restoreGuest,
    sendRoll,
    requestRole,
    setPlayerReady,
    fetchRoomPreview,
  };
}
