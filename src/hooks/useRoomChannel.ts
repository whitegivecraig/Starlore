/**
 * 联机同房跑团 · React 绑定
 *
 * 一个 hook 管一整套房间生命周期：
 * - 创建房间：本地生成邀请码（密钥不出现在中转上），host 开播并周期性广播快照；
 * - 加入房间：解析邀请码，guest 轮询快照 + 心跳上行；
 * - host 侧把本地回合结束 / 世界账本变化同步进快照，guest 指令上抛给聊天输入框。
 *
 * 只做「房间」这一层：不渲染 UI，消息落库、AI 生成都还是原来那条链路。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store/useAppStore.ts';
import { RelayHost } from '../utils/relayHost.ts';
import { RoomPeerClient } from '../utils/roomPeerClient.ts';
import {
  createRoomInvitation,
  parseRoomInvitation,
  type RoomDirectiveEvent,
  type RoomMember,
  type RoomSnapshot,
} from '../utils/roomProtocol.ts';
import { createRoomTransport } from '../utils/roomTransport.ts';
import { getLanRelayUrl, pingRelay } from '../utils/syncClient.ts';
import { uid } from '../utils/id.ts';
import {
  ROOM_DIRECTIVE_EVENT,
  TURN_END_EVENT,
  type RoomDirectiveDetail,
  type TurnEndDetail,
} from '../utils/workbenchEvents.ts';

export type RoomPhase = 'setup' | 'host' | 'guest';

export interface RoomChannelState {
  phase: RoomPhase;
  snapshot: RoomSnapshot | null;
  members: RoomMember[];
  /** 邀请码（仅 host）：RM-<roomId>.<key> */
  invitationCode: string | null;
  busy: boolean;
  error: string | null;
  notice: string | null;
}

export interface RoomChannelActions {
  startHost: (name: string) => Promise<void>;
  joinRoom: (code: string, name: string, characterId?: string) => Promise<void>;
  leaveRoom: () => Promise<void>;
  sendDirective: (text: string) => Promise<void>;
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
  invitationCode: null,
  busy: false,
  error: null,
  notice: null,
};

export function useRoomChannel(): RoomChannel {
  const { activeSession, apiConfig } = useAppStore();
  const [state, setState] = useState<RoomChannelState>(initialState);
  const hostRef = useRef<RelayHost | null>(null);
  const peerRef = useRef<RoomPeerClient | null>(null);

  const relayUrl = useMemo(
    () => (apiConfig.syncRelayUrl || '').trim() || getLanRelayUrl(),
    [apiConfig.syncRelayUrl]
  );
  /** 没有显式配置中转地址，走的是内置局域网中转（仅 vite dev / preview 可用） */
  const usingLanFallback = !apiConfig.syncRelayUrl?.trim();

  const patchState = useCallback((patch: Partial<RoomChannelState>) => {
    setState((prev) => ({ ...prev, ...patch }));
  }, []);

  /**
   * 开播 / 加入前先探测中转：不把请求打到一半才发现地址不可用。
   * 返回 false 时已向面板写入错误文案，调用方直接 return。
   */
  const ensureRelayReachable = useCallback(async (): Promise<boolean> => {
    if (!relayUrl) {
      patchState({
        error: '还没有可用的同步中转地址：请先在「设置 → 模型与数据」填写，或确认当前站点启用了局域网中转。',
      });
      return false;
    }
    const probe = await pingRelay(relayUrl);
    if (probe.ok) return true;
    const hint = usingLanFallback
      ? `内置局域网中转在当前环境不可用（${probe.detail}）；它只在 vite dev / preview 下提供。` +
        '请在「设置 → 模型与数据 → 同步中转地址」填写一个独立的同步中转服务（Cloudflare Worker 或自托管 Python 中转）。'
      : `同步中转探测失败（${probe.detail}）。` +
        '请检查「设置 → 模型与数据 → 同步中转地址」是否指向支持读写的同步中转服务，而不是剧场页面本身。';
    patchState({ busy: false, error: hint });
    return false;
  }, [patchState, relayUrl, usingLanFallback]);

  useEffect(() => {
    return () => {
      // 卸载（关窗）即停：房间随面板存活，面板关了就没有继续占中转的理由
      hostRef.current?.stop();
      peerRef.current?.stop();
    };
  }, []);

  const startHost = useCallback(
    async (name: string) => {
      patchState({ busy: true, error: null });
      if (!(await ensureRelayReachable())) return;
      try {
        const invitation = createRoomInvitation();
        const transport = createRoomTransport({ baseUrl: relayUrl });
        const host = new RelayHost({
          roomId: invitation.roomId,
          keyStr: invitation.keyStr,
          hostPeerId: uid('p'),
          hostName: name.trim() || '地下城主',
          activeSessionId: activeSession.id,
          transport,
          onSnapshot: (snapshot) =>
            setState((prev) => ({ ...prev, snapshot, members: snapshot.members })),
          // guest 的指令既进快照事件流（全场可见），也立刻填进 DM 的输入框待编辑
          onDirective: (directive) => {
            broadcastRoomDirective(directiveToBroadcast(directive));
          },
          onError: (e) => patchState({ error: e.message }),
        });
        hostRef.current = host;
        await host.start();
        setState((prev) => ({
          ...prev,
          phase: 'host',
          invitationCode: invitation.code,
          snapshot: host.currentSnapshot,
          members: host.currentSnapshot.members,
          busy: false,
        }));
      } catch (e) {
        // 开播失败（如中转返回网页）时清掉半成品，避免留下不存在的"房间"
        hostRef.current = null;
        patchState({ busy: false, error: e instanceof Error ? e.message : String(e) });
      }
    },
    [activeSession.id, ensureRelayReachable, patchState, relayUrl]
  );

  const joinRoom = useCallback(
    async (code: string, name: string, characterId?: string) => {
      const parsed = parseRoomInvitation(code);
      if (!parsed) {
        patchState({ error: '邀请码格式不对：应为 RM-<房间号>.<密钥>，请检查是否复制完整。' });
        return;
      }
      patchState({ busy: true, error: null });
      if (!(await ensureRelayReachable())) return;
      try {
        const transport = createRoomTransport({ baseUrl: relayUrl });
        const peer = new RoomPeerClient({
          roomId: parsed.roomId,
          keyStr: parsed.keyStr,
          peerId: uid('p'),
          name: name.trim() || '无名旅人',
          characterId,
          transport,
          onSnapshot: (snapshot) =>
            setState((prev) => ({ ...prev, snapshot, members: snapshot.members })),
          onClosed: () => patchState({ notice: '房主已关闭房间。' }),
          onHostAway: () => patchState({ notice: '连接中断：迟迟拉不到房主的快照。' }),
          onError: (e) => patchState({ error: e.message }),
        });
        peerRef.current = peer;
        await peer.start();
        setState((prev) => ({
          ...prev,
          phase: 'guest',
          snapshot: peer.currentSnapshot,
          members: peer.currentSnapshot?.members ?? [],
          busy: false,
        }));
      } catch (e) {
        peerRef.current = null;
        patchState({ busy: false, error: e instanceof Error ? e.message : String(e) });
      }
    },
    [ensureRelayReachable, patchState, relayUrl]
  );

  const leaveRoom = useCallback(async () => {
    const host = hostRef.current;
    const peer = peerRef.current;
    hostRef.current = null;
    peerRef.current = null;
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
    if (!peer) return;
    await peer.sendDirective(text);
  }, []);

  // host：本地回合结束 → 追加 turnEnd 事件（迷雾名单取该消息的知情角色）
  const messagesRef = useRef(activeSession.messages);
  useEffect(() => {
    messagesRef.current = activeSession.messages;
  }, [activeSession.messages]);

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
        content: detail.content,
        visibleToCharacterIds: message?.visibleToCharacterIds,
      });
    };
    window.addEventListener(TURN_END_EVENT, onTurnEnd);
    return () => window.removeEventListener(TURN_END_EVENT, onTurnEnd);
  }, []);

  // host：世界账本 / 当前存档变化 → 刷新权威状态
  useEffect(() => {
    const host = hostRef.current;
    if (!host || host.isClosed) return;
    host.setWorldState(activeSession.worldState ?? null);
  }, [activeSession.worldState, activeSession.id]);

  useEffect(() => {
    hostRef.current?.setActiveSession(activeSession.id);
  }, [activeSession.id]);

  const actions = useMemo<RoomChannelActions>(
    () => ({
      startHost,
      joinRoom,
      leaveRoom,
      sendDirective,
      dismissMessages: () => patchState({ error: null, notice: null }),
    }),
    [startHost, joinRoom, leaveRoom, sendDirective, patchState]
  );

  return { state, relayUrl, actions };
}

/** host 收到 guest 指令时广播给聊天页填入输入框（在 hook 外独立使用） */
export function broadcastRoomDirective(detail: RoomDirectiveDetail): void {
  window.dispatchEvent(new CustomEvent<RoomDirectiveDetail>(ROOM_DIRECTIVE_EVENT, { detail }));
}

/** 供 host 回调使用的指令 → 事件载荷转换 */
export function directiveToBroadcast(directive: RoomDirectiveEvent): RoomDirectiveDetail {
  return { text: directive.text, authorName: directive.authorName };
}
