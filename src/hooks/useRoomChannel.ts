/**
 * 联机同房跑团 · React 绑定
 *
 * 一个 hook 管一整套房间生命周期：
 * - 创建房间：本地生成邀请码（密钥不出现在中转上），host 开播并周期性广播快照；
 * - 加入房间：解析邀请码，guest 轮询快照 + 心跳上行；
 * - 断线重连：凭证按标签页存进 sessionStorage，刷新后静默恢复（host 续播快照 / guest 从 lastSeq 续读）；
 * - host 侧把本地回合结束 / 世界账本变化同步进快照，guest 指令进入 DM 的收件箱队列；
 * - 房间状态（在房 / 在线人数 / 断线 / 未认领指令）广播给 useRoomStatus，顶栏常驻可见。
 *
 * 只做「房间」这一层：不渲染 UI，消息落库、AI 生成都还是原来那条链路。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store/useAppStore.ts';
import { RelayHost } from '../utils/relayHost.ts';
import { RoomPeerClient } from '../utils/roomPeerClient.ts';
import {
  ROOM_DIRECTIVE_EVENT,
  TURN_END_EVENT,
  type RoomDirectiveDetail,
  type TurnEndDetail,
} from '../utils/workbenchEvents.ts';
import {
  createMemberSecret,
  createRoomInvitation,
  normalizeRoomSnapshot,
  parseRoomInvitation,
  roomChannelKey,
  unpackRoomPayload,
  type RoomBeatEvent,
  type RoomCharacterSummary,
  type RoomDirectiveEvent,
  type RoomMember,
  type RoomSnapshot,
  type RoomTurnEndEvent,
} from '../utils/roomProtocol.ts';
import { createRoomTransport } from '../utils/roomTransport.ts';
import { getRelayCandidates, pingRelay } from '../utils/syncClient.ts';
import { uid } from '../utils/id.ts';
import { clearRoomSession, loadRoomSession, saveRoomSession } from '../utils/roomSessionStore.ts';
import { addRoomUnread, publishRoomStatus } from './useRoomStatus.ts';

export type RoomPhase = 'setup' | 'host' | 'guest';

export interface RoomChannelState {
  phase: RoomPhase;
  snapshot: RoomSnapshot | null;
  members: RoomMember[];
  /** host 权威下发的公开角色表（guest 选角以它为准） */
  characters: RoomCharacterSummary[];
  /** 邀请码（仅 host）：RM-<roomId>.<key> */
  invitationCode: string | null;
  busy: boolean;
  error: string | null;
  notice: string | null;
  /** 连接异常：guest 拉不到 host 或 host 发布持续失败 */
  linkDown: boolean;
  /** 正在用 sessionStorage 里的凭证静默重连 */
  restoring: boolean;
  /** 我在房间里的 peerId（用于从成员表解析自己的角色绑定） */
  myPeerId: string | null;
  /** DM 侧未认领的玩家指令收件箱 */
  directives: RoomDirectiveEvent[];
  /**
   * 战争迷雾：本端可见的私密 turnEnd（host 全量 / guest 仅自己批次），
   * 已按 messageId 去重、按回合排序；渲染时与公开 events 合并。
   */
  fogEvents: RoomTurnEndEvent[];
  /** 输入邀请码时预览到的 host 角色表（加入前就能选角） */
  previewCharacters: RoomCharacterSummary[] | null;
}

export interface RoomChannelActions {
  startHost: (name: string) => Promise<void>;
  joinRoom: (code: string, name: string, characterId?: string) => Promise<void>;
  leaveRoom: () => Promise<void>;
  /** 发送指令，返回 directiveId（用于 guest 侧三态跟踪） */
  sendDirective: (text: string) => Promise<string | null>;
  /** host：广播导演节拍 */
  pushBeat: (beat: RoomBeatEvent['beat']) => void;
  /** 仅读取公开快照里的角色表，不加入房间；失败返回 null */
  fetchRoomPreview: (code: string) => Promise<RoomCharacterSummary[] | null>;
  /** host：指派 / 改派玩家角色 */
  assignMemberCharacter: (peerId: string, characterId: string | undefined) => void;
  /** host：把玩家移出房间 */
  kickMember: (peerId: string) => void;
  /**
   * host：把房主移交给指定成员。写控制帧后原 host 降级为普通 guest 留在房间；
   * 目标 guest 轮询到控制帧后用当前快照接管 R<roomId> 的写入与 seq 推进。
   */
  handoverHost: (peerId: string) => Promise<void>;
  /** 认领指令：fill=填入输入框；merge=把收件箱全部合并填入 */
  claimDirective: (directiveId: string, mode: 'fill' | 'merge') => void;
  dismissDirective: (directiveId: string) => void;
  dismissMessages: () => void;
}

export interface RoomChannel {
  state: RoomChannelState;
  relayUrl: string;
  actions: RoomChannelActions;
}

const initialState: RoomChannelState = {
  phase: 'setup',
  snapshot: null,
  members: [],
  characters: [],
  invitationCode: null,
  busy: false,
  error: null,
  notice: null,
  linkDown: false,
  restoring: false,
  myPeerId: null,
  directives: [],
  fogEvents: [],
  previewCharacters: null,
};

/** 会话元信息：用于按标签页持久化与静默重连 */
interface SessionMeta {
  phase: 'host' | 'guest';
  roomId: string;
  keyStr: string;
  peerId: string;
  name: string;
  characterId?: string;
  /** guest 私密投递秘密；刷新重连复用同一个，否则历史迷雾块解不开 */
  memberSecret?: string;
  activeSessionId: string;
}

/** 把指令填进 DM 输入框（与 ChatView 的既有监听对接） */
function broadcastDirective(detail: RoomDirectiveDetail): void {
  window.dispatchEvent(new CustomEvent<RoomDirectiveDetail>(ROOM_DIRECTIVE_EVENT, { detail }));
}

export function useRoomChannel(): RoomChannel {
  const { activeSession, apiConfig, characters } = useAppStore();
  const [state, setState] = useState<RoomChannelState>(initialState);
  const hostRef = useRef<RelayHost | null>(null);
  const peerRef = useRef<RoomPeerClient | null>(null);
  const sessionMetaRef = useRef<SessionMeta | null>(null);
  const lastPersistAtRef = useRef(0);
  const restoreTriedRef = useRef(false);

  /**
   * 中转地址候选：显式配置了就用它；否则按优先级尝试
   * 1) 同源 /sync-relay 反代（个人站 nginx 已配置，生产零配置可用）
   * 2) 内置 __lan_sync（仅 vite dev / preview）
   */
  const relayCandidates = useMemo(() => {
    const explicit = (apiConfig.syncRelayUrl || '').trim();
    return explicit ? [explicit] : getRelayCandidates();
  }, [apiConfig.syncRelayUrl]);
  /** 真正选中（探测可达）的中转地址，随探测结果更新 */
  const [relayUrl, setRelayUrl] = useState(relayCandidates[0] || '');
  /** 没有显式配置中转地址，走的是内置候选而不是用户填写的地址 */
  const usingDefaultRelay = !apiConfig.syncRelayUrl?.trim();

  // 配置变化后若当前选中的地址已不在候选里，渲染期直接退回首选候选
  if (!relayCandidates.includes(relayUrl)) {
    setRelayUrl(relayCandidates[0] || '');
  }

  const patchState = useCallback((patch: Partial<RoomChannelState>) => {
    setState((prev) => ({ ...prev, ...patch }));
  }, []);

  /** 私密事件合并进 feed：按 messageId 去重、按回合排序（host 全量 / guest 批次） */
  const mergeFogEvents = useCallback((events: RoomTurnEndEvent[]) => {
    if (!events.length) return;
    setState((prev) => {
      const known = new Set(prev.fogEvents.map((e) => e.messageId));
      const fresh = events.filter((e) => !known.has(e.messageId));
      if (!fresh.length) return prev;
      return {
        ...prev,
        fogEvents: [...prev.fogEvents, ...fresh].sort((a, b) => a.turn - b.turn),
      };
    });
  }, []);

  /**
   * 开播 / 加入前先探测中转：不把请求打到一半才发现地址不可用。
   * 返回选中的中转地址；失败时向面板写入错误文案并返回 null。
   */
  const ensureRelayReachable = useCallback(async (): Promise<string | null> => {
    if (relayCandidates.length === 0) {
      patchState({
        error: '还没有可用的同步中转地址：请先在「设置 → 模型与数据」填写，或确认当前站点已配置同源 /sync-relay 反代。',
      });
      return null;
    }
    // 逐个候选探测，选中第一个可达的（显式配置时列表只有一项）
    let lastDetail = '';
    for (const candidate of relayCandidates) {
      const probe = await pingRelay(candidate);
      if (probe.ok) {
        setRelayUrl(candidate);
        return candidate;
      }
      lastDetail = probe.detail;
    }
    const hint = usingDefaultRelay
      ? `内置同步中转都不可用（${lastDetail}）；当前站点会自动尝试同源 /sync-relay 反代与内置 __lan_sync。` +
        '请在「设置 → 模型与数据 → 同步中转地址」填写一个独立的同步中转服务（Cloudflare Worker 或自托管 Python 中转）。'
      : `同步中转探测失败（${lastDetail}）。` +
        '请检查「设置 → 模型与数据 → 同步中转地址」是否指向支持读写的同步中转服务，而不是剧场页面本身。';
    patchState({ busy: false, error: hint });
    return null;
  }, [patchState, relayCandidates, usingDefaultRelay]);

  /** 持久化当前会话（节流：guest 高频快照下最多每 3s 写一次） */
  const persistSession = useCallback((lastSeq?: number) => {
    const meta = sessionMetaRef.current;
    if (!meta) return;
    const nowTs = Date.now();
    if (lastSeq !== undefined && nowTs - lastPersistAtRef.current < 3000) return;
    lastPersistAtRef.current = nowTs;
    saveRoomSession({
      savedAt: nowTs,
      phase: meta.phase,
      roomId: meta.roomId,
      keyStr: meta.keyStr,
      peerId: meta.peerId,
      name: meta.name,
      characterId: meta.characterId,
      memberSecret: meta.memberSecret,
      lastSeq: lastSeq ?? 0,
      activeSessionId: meta.activeSessionId,
    });
  }, []);

  // 当前导演节拍：取公开事件流里最后一条 beat（迷雾私密事件不含 beat）
  const currentBeat = useMemo(() => {
    const events = state.snapshot?.events;
    if (!events) return null;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.kind === 'beat') return (e as RoomBeatEvent).beat;
    }
    return null;
  }, [state.snapshot]);

  // 状态广播给顶栏等面板外 UI（未读指令由 useRoomStatus 独立计数，避免被这里覆盖）
  useEffect(() => {
    publishRoomStatus({
      active: state.phase !== 'setup',
      phase: state.phase,
      onlineCount: state.members.length,
      linkDown: state.linkDown,
      beat: currentBeat,
    });
  }, [state.phase, state.members.length, state.linkDown, currentBeat]);

  useEffect(() => {
    return () => {
      // 仅在页面销毁时停止：面板收起不再结束房间（RoomModal 只隐藏 UI），
      // 房间会一直保持在线，直到显式「关闭/离开房间」或页面关闭
      hostRef.current?.stop();
      peerRef.current?.stop();
    };
  }, []);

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
        onSnapshot: (snapshot) =>
          setState((prev) => ({
            ...prev,
            snapshot,
            members: snapshot.members,
            characters: snapshot.characters,
            linkDown: false,
          })),
        onMembersChange: (members) => setState((prev) => ({ ...prev, members })),
        onDirective: (directive) => {
          setState((prev) =>
            prev.directives.some((d) => d.directiveId === directive.directiveId)
              ? prev
              : { ...prev, directives: [...prev.directives, directive] }
          );
          addRoomUnread(1);
        },
        onFogEvents: mergeFogEvents,
        onError: (e) => patchState({ linkDown: true, error: e.message }),
      });
      hostRef.current = host;
      await host.start();
      sessionMetaRef.current = { ...meta, phase: 'host', memberSecret: undefined };
      host.setCharacters(
        characters.map((c) => ({ id: c.id, name: c.name, epithet: c.tagline || undefined }))
      );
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
  }, [activeSession.id, characters, mergeFogEvents, patchState, persistSession, relayUrl]);

  const startHost = useCallback(
    async (name: string) => {
      patchState({ busy: true, error: null });
      const relay = await ensureRelayReachable();
      if (!relay) return;
      try {
        const invitation = createRoomInvitation();
        const hostPeerId = uid('p');
        const transport = createRoomTransport({ baseUrl: relay });
        const host = new RelayHost({
          roomId: invitation.roomId,
          keyStr: invitation.keyStr,
          hostPeerId,
          hostName: name.trim() || '地下城主',
          activeSessionId: activeSession.id,
          transport,
          onSnapshot: (snapshot) =>
            setState((prev) => ({
              ...prev,
              snapshot,
              members: snapshot.members,
              characters: snapshot.characters,
              linkDown: false,
            })),
          onMembersChange: (members) =>
            setState((prev) => ({ ...prev, members })),
          // guest 的指令进入 DM 的收件箱队列，由 DM 手动认领填入输入框
          onDirective: (directive) => {
            setState((prev) =>
              prev.directives.some((d) => d.directiveId === directive.directiveId)
                ? prev
                : { ...prev, directives: [...prev.directives, directive] }
            );
            addRoomUnread(1);
          },
          // 私密回合事件全量回调（DM 视角），与公开 events 合并渲染
          onFogEvents: mergeFogEvents,
          onError: (e) => patchState({ linkDown: true, error: e.message }),
        });
        hostRef.current = host;
        await host.start();
        sessionMetaRef.current = {
          phase: 'host',
          roomId: invitation.roomId,
          keyStr: invitation.keyStr,
          peerId: hostPeerId,
          name: name.trim() || '地下城主',
          activeSessionId: activeSession.id,
        };
        persistSession();
        host.setCharacters(
          characters.map((c) => ({ id: c.id, name: c.name, epithet: c.tagline || undefined }))
        );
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
    [activeSession.id, characters, ensureRelayReachable, mergeFogEvents, patchState, persistSession]
  );

  const joinRoom = useCallback(
    async (code: string, name: string, characterId?: string) => {
      const parsed = parseRoomInvitation(code);
      if (!parsed) {
        patchState({ error: '邀请码格式不对：应为 RM-<房间号>.<密钥>，请检查是否复制完整。' });
        return;
      }
      patchState({ busy: true, error: null, previewCharacters: null });
      const relay = await ensureRelayReachable();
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
          onSnapshot: (snapshot) =>
            setState((prev) => ({
              ...prev,
              snapshot,
              members: snapshot.members,
              characters: snapshot.characters,
              linkDown: false,
            })),
          onClosed: () => {
            clearRoomSession();
            patchState({ notice: '房主已关闭房间。', fogEvents: [] });
          },
          onHostAway: () => patchState({ linkDown: true, notice: '连接中断：迟迟拉不到房主的快照。' }),
          onRemoved: () => {
            clearRoomSession();
            peerRef.current?.stop();
            patchState({ notice: '你已被房主移出房间。', linkDown: false, fogEvents: [] });
          },
          // 本成员可见的私密事件（迷雾投递），与公开 events 合并渲染
          onFogEvents: mergeFogEvents,
          // 收到指向自己的移交控制帧：接管为新房主
          onHandover: () => {
            void takeOverAsHost();
          },
          onError: (e) => patchState({ error: e.message }),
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
    [activeSession.id, ensureRelayReachable, mergeFogEvents, patchState, persistSession, takeOverAsHost]
  );

  // 刷新后静默重连：host 读旧快照续播；guest 从 lastSeq 续读
  useEffect(() => {
    if (restoreTriedRef.current) return;
    restoreTriedRef.current = true;
    const rec = loadRoomSession();
    if (!rec) return;
    let cancelled = false;
    void (async () => {
      patchState({ restoring: true, busy: true, error: null });
      const relay = await ensureRelayReachable();
      if (!relay || cancelled) {
        if (!cancelled) {
          clearRoomSession();
          patchState({ restoring: false, busy: false, notice: '上次房间恢复失败：中转不可达。' });
        }
        return;
      }
      try {
        const transport = createRoomTransport({ baseUrl: relay });
        if (rec.phase === 'host') {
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
            onSnapshot: (snapshot) =>
              setState((prev) => ({
                ...prev,
                snapshot,
                members: snapshot.members,
                characters: snapshot.characters,
                linkDown: false,
              })),
            onMembersChange: (members) => setState((prev) => ({ ...prev, members })),
            onDirective: (directive) => {
              setState((prev) =>
                prev.directives.some((d) => d.directiveId === directive.directiveId)
                  ? prev
                  : { ...prev, directives: [...prev.directives, directive] }
              );
              addRoomUnread(1);
            },
            onFogEvents: mergeFogEvents,
            onError: (e) => patchState({ linkDown: true, error: e.message }),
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
          host.setCharacters(
            characters.map((c) => ({ id: c.id, name: c.name, epithet: c.tagline || undefined }))
          );
          if (cancelled) return;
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
        } else {
          const peer = new RoomPeerClient({
            roomId: rec.roomId,
            keyStr: rec.keyStr,
            peerId: rec.peerId,
            name: rec.name,
            characterId: rec.characterId,
            initialLastSeq: rec.lastSeq,
            transport,
            // 复用上次秘密：否则 host 派生密钥变化，自己历史的迷雾块会解不开
            memberSecret: rec.memberSecret,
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
            onHostAway: () => patchState({ linkDown: true, notice: '连接中断：迟迟拉不到房主的快照。' }),
            onRemoved: () => {
              clearRoomSession();
              peerRef.current?.stop();
              patchState({ notice: '你已被房主移出房间。', linkDown: false, fogEvents: [] });
            },
            onFogEvents: mergeFogEvents,
            // 刷新前是 guest：断线期间若收到移交，重连后同样接管
            onHandover: () => {
              void takeOverAsHost();
            },
            onError: (e) => patchState({ error: e.message }),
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
            memberSecret: rec.memberSecret,
            activeSessionId: rec.activeSessionId,
          };
          if (cancelled) return;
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
        }
      } catch (e) {
        clearRoomSession();
        if (!cancelled) {
          patchState({
            restoring: false,
            busy: false,
            notice: `上次房间已无法恢复：${e instanceof Error ? e.message : String(e)}`,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // 只在挂载时跑一次；ensureRelayReachable 依赖配置，但恢复逻辑针对首次进入的候选集
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const leaveRoom = useCallback(async () => {
    const host = hostRef.current;
    const peer = peerRef.current;
    hostRef.current = null;
    peerRef.current = null;
    sessionMetaRef.current = null;
    clearRoomSession();
    try {
      if (host) await host.close();
    } catch {
      // 关闭失败也要把面板收掉
    }
    peer?.stop();
    setState({ ...initialState });
  }, []);

  const sendDirective = useCallback(async (text: string) => {
    const peer = peerRef.current;
    if (!peer) return null;
    return peer.sendDirective(text);
  }, []);

  /** host：广播导演节拍 */
  const pushBeat = useCallback((beat: RoomBeatEvent['beat']) => {
    const host = hostRef.current;
    if (!host || host.isClosed) return;
    void host.pushBeat(beat);
  }, []);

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

  const assignMemberCharacter = useCallback((peerId: string, characterId: string | undefined) => {
    hostRef.current?.assignMemberCharacter(peerId, characterId);
  }, []);

  const kickMember = useCallback((peerId: string) => {
    hostRef.current?.kickMember(peerId);
  }, []);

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
        patchState({ notice: '你已被移出房间。', linkDown: false, fogEvents: [] });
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
    patchState({
      phase: 'guest',
      linkDown: false,
      busy: false,
      notice: '已将房主移交给对方，你现在以玩家身份留在房间。',
    });
  }, [mergeFogEvents, patchState, persistSession, relayUrl]);

  /** 认领指令：填进 DM 输入框后从收件箱移除（merge 清空整个队列） */
  const claimDirective = useCallback(
    (directiveId: string, mode: 'fill' | 'merge') => {
      const targets =
        mode === 'merge'
          ? state.directives
          : state.directives.filter((d) => d.directiveId === directiveId);
      for (const d of targets) {
        broadcastDirective({ text: d.text, authorName: d.authorName });
      }
      const removeIds = new Set(targets.map((t) => t.directiveId));
      setState((prev) => ({
        ...prev,
        directives: prev.directives.filter((d) => !removeIds.has(d.directiveId)),
      }));
      if (targets.length > 0) addRoomUnread(-targets.length);
    },
    [state.directives]
  );

  const dismissDirective = useCallback(
    (directiveId: string) => {
      setState((prev) => ({
        ...prev,
        directives: prev.directives.filter((d) => d.directiveId !== directiveId),
      }));
      addRoomUnread(-1);
    },
    []
  );

  // host：本地回合结束 → 追加 turnEnd 事件（迷雾名单取该消息的知情角色）
  const messagesRef = useRef(activeSession.messages);
  useEffect(() => {
    messagesRef.current = activeSession.messages;
  }, [activeSession.messages]);

  // host：本地回合结束 → 追加 turnEnd 事件（迷雾名单取该消息的知情角色）
  useEffect(() => {
    const onTurnEnd = (e: Event) => {
      const host = hostRef.current;
      if (!host || host.isClosed) return;
      const detail = (e as CustomEvent<TurnEndDetail>).detail;
      if (!detail?.messageId) return;
      const message = messagesRef.current.find((m) => m.id === detail.messageId);
      void host.pushTurnEnd({
        messageId: detail.messageId,
        sessionId: detail.sessionId,
        speakerName: detail.speakerName,
        speakerId: detail.speakerId,
        content: detail.content,
        visibleToCharacterIds: message?.visibleToCharacterIds,
      });
    };
    window.addEventListener(TURN_END_EVENT, onTurnEnd);
    return () => window.removeEventListener(TURN_END_EVENT, onTurnEnd);
  }, []);

  // host：世界账本 / 当前存档变化 → host 内部算增量事件并刷新权威状态（仅限房间对应的存档）
  useEffect(() => {
    const host = hostRef.current;
    const meta = sessionMetaRef.current;
    if (!host || host.isClosed || !meta || meta.phase !== 'host') return;
    if (activeSession.id !== meta.activeSessionId) return;
    host.syncWorldState(activeSession.worldState ?? null);
  }, [activeSession.worldState, activeSession.id]);

  useEffect(() => {
    const meta = sessionMetaRef.current;
    if (meta?.phase === 'host') hostRef.current?.setActiveSession(activeSession.id);
  }, [activeSession.id]);

  // host：权威角色表跟随本地存档角色变化
  useEffect(() => {
    const meta = sessionMetaRef.current;
    const host = hostRef.current;
    if (!host || host.isClosed || !meta || meta.phase !== 'host') return;
    host.setCharacters(characters.map((c) => ({ id: c.id, name: c.name, epithet: c.tagline || undefined })));
  }, [characters]);

  const actions = useMemo<RoomChannelActions>(
    () => ({
      startHost,
      joinRoom,
      leaveRoom,
      sendDirective,
      pushBeat,
      fetchRoomPreview,
      assignMemberCharacter,
      kickMember,
      handoverHost,
      claimDirective,
      dismissDirective,
      dismissMessages: () => patchState({ error: null, notice: null }),
    }),
    [
      startHost,
      joinRoom,
      leaveRoom,
      sendDirective,
      pushBeat,
      fetchRoomPreview,
      assignMemberCharacter,
      kickMember,
      handoverHost,
      claimDirective,
      dismissDirective,
      patchState,
    ]
  );

  return { state, relayUrl, actions };
}
