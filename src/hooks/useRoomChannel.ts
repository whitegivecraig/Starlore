/**
 * 联机同房跑团 · React 绑定（主编排层）
 *
 * 一个 hook 管一整套房间生命周期：
 * - 创建房间：本地生成邀请码（密钥不出现在中转上），host 开播并周期性广播快照；
 * - 加入房间：解析邀请码，guest 轮询快照 + 心跳上行；
 * - 断线重连：凭证按标签页存进 sessionStorage，刷新后静默恢复（host 续播快照 / guest 从 lastSeq 续读）；
 * - host 侧把本地回合结束 / 世界账本变化同步进快照，guest 指令进入 DM 的收件箱队列；
 * - 房间状态（在房 / 在线人数 / 断线 / 未认领指令）广播给 useRoomStatus，顶栏常驻可见。
 *
 * 只做「房间」这一层：不渲染 UI，消息落库、AI 生成都还是原来那条链路。
 * 具体生命周期拆分见 ./room/：类型与上下文、纯逻辑辅助、host / guest 两条控制器。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppConfig, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import {
  ROOM_DIRECTIVE_EVENT,
  TURN_END_EVENT,
  type RoomDirectiveDetail,
  type TurnEndDetail,
} from '../utils/workbenchEvents.ts';
import { formatDirectiveBatch, type RoomTurnEndEvent } from '../utils/roomProtocol.ts';
import { getRelayCandidates, pingRelay } from '../utils/syncClient.ts';
import type { RelayHost } from '../utils/relayHost.ts';
import type { RoomPeerClient } from '../utils/roomPeerClient.ts';
import { clearRoomSession, loadRoomSession, saveRoomSession } from '../utils/roomSessionStore.ts';
import { addRoomUnread, publishRoomStatus, resetRoomUnread } from './useRoomStatus.ts';
import {
  buildRoomSessionRecord,
  currentBeatOf,
  mergeFogEvents as mergeFogEventsPure,
  shouldPersistSession,
} from './room/roomChannelHelpers.ts';
import {
  initialState,
  type RoomChannel,
  type RoomChannelActions,
  type RoomChannelState,
  type RoomControllerContext,
  type SessionMeta,
} from './room/roomChannelTypes.ts';
import { useRoomHostController } from './room/useRoomHostController.ts';
import { useRoomGuestController } from './room/useRoomGuestController.ts';

export type {
  RoomPhase,
  RoomChannelState,
  RoomChannelActions,
  RoomChannel,
  StartHostOptions,
} from './room/roomChannelTypes.ts';

/** 把指令填进 DM 输入框（与 ChatView 的既有监听对接） */
function broadcastDirective(detail: RoomDirectiveDetail): void {
  window.dispatchEvent(new CustomEvent<RoomDirectiveDetail>(ROOM_DIRECTIVE_EVENT, { detail }));
}

/**
 * 断线恢复的模块级哨兵。
 *
 * 不能用组件 ref 守卫：StrictMode 开发态会双挂载，第一次 effect 启动恢复后被 cleanup
 * 置 cancelled，第二次 effect 又因 ref 已置位而直接跳过——恢复永远不会完成，
 * busy 卡死在 true（面板表现为刷新后创建按钮一直禁用）。模块级哨兵让整页生命周期
 * 只跑一次，且不参与挂载/卸载取消。
 */
let restoreStarted = false;

export function useRoomChannel(): RoomChannel {
  const { apiConfig } = useAppConfig();
  const { characters } = useAppEntities();
  const { activeSession } = useAppSessions();

  const [state, setState] = useState<RoomChannelState>(initialState);
  const hostRef = useRef<RelayHost | null>(null);
  const peerRef = useRef<RoomPeerClient | null>(null);
  const sessionMetaRef = useRef<SessionMeta | null>(null);
  const lastPersistAtRef = useRef(0);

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
      const next = mergeFogEventsPure(prev.fogEvents, events);
      if (next.length === prev.fogEvents.length) return prev;
      return { ...prev, fogEvents: next };
    });
  }, []);

  /**
   * 开播 / 加入前先探测中转：不把请求打到一半才发现地址不可用。
   * 返回选中的中转地址；失败时向面板写入错误文案并返回 null。
   */
  const ensureRelayReachable = useCallback(async (overrideUrl?: string): Promise<string | null> => {
    const candidates = overrideUrl?.trim() ? [overrideUrl.trim().replace(/\/+$/, '')] : relayCandidates;
    if (candidates.length === 0) {
      patchState({
        error: '还没有可用的同步中转地址：请先在「设置 → 外观与系统 → 同步与关于 → 多端同步」填写，或确认当前站点已配置同源 /sync-relay 反代。',
      });
      return null;
    }
    // 逐个候选探测，选中第一个可达的（显式配置时列表只有一项）
    let lastDetail = '';
    for (const candidate of candidates) {
      const probe = await pingRelay(candidate);
      if (probe.ok) {
        setRelayUrl(candidate);
        return candidate;
      }
      lastDetail = probe.detail;
    }
    const hint = !overrideUrl && usingDefaultRelay
      ? `内置同步中转都不可用（${lastDetail}）；当前站点会自动尝试同源 /sync-relay 反代与内置 __lan_sync。` +
        '请在「设置 → 外观与系统 → 同步与关于 → 多端同步 → 同步中转服务」填写一个独立的同步中转服务（Cloudflare Worker 或自托管 Python 中转）。'
      : `同步中转探测失败（${lastDetail}）。` +
        '请检查「设置 → 外观与系统 → 同步与关于 → 多端同步 → 同步中转服务」是否指向支持读写的同步中转服务，而不是剧场页面本身。';
    patchState({ busy: false, error: hint });
    return null;
  }, [patchState, relayCandidates, usingDefaultRelay]);

  /** 持久化当前会话（节流：guest 高频快照下最多每 3s 写一次） */
  const persistSession = useCallback((lastSeq?: number) => {
    const meta = sessionMetaRef.current;
    if (!meta) return;
    const nowTs = Date.now();
    if (
      lastSeq !== undefined &&
      !shouldPersistSession(nowTs, lastPersistAtRef.current, true)
    ) {
      return;
    }
    lastPersistAtRef.current = nowTs;
    saveRoomSession(buildRoomSessionRecord(meta, lastSeq ?? 0, nowTs));
  }, []);

  const takeOverAsHostRef = useRef<(() => Promise<void>) | null>(null);

  // 控制器共享的运行时上下文：refs、状态写入器与持久化回调
  const ctx: RoomControllerContext = {
    hostRef,
    peerRef,
    sessionMetaRef,
    lastPersistAtRef,
    relayUrl,
    patchState,
    setState,
    mergeFogEvents,
    persistSession,
    ensureRelayReachable,
    takeOverAsHostRef,
  };

  const hostController = useRoomHostController(ctx);
  const guestController = useRoomGuestController(ctx);
  const {
    startHost,
    takeOverAsHost,
    handoverHost,
    pushBeat,
    assignMemberCharacter,
    kickMember,
    setRoomPhase,
    sendHostDirective,
  } = hostController;
  const { joinRoom, sendRoll, requestRole, setPlayerReady, fetchRoomPreview } = guestController;

  // guest 收到移交控制帧时接管为新房主（host 控制器装配完成后回填）
  useEffect(() => {
    takeOverAsHostRef.current = takeOverAsHost;
  }, [takeOverAsHost]);

  // 当前导演节拍：取公开事件流里最后一条 beat（迷雾私密事件不含 beat）
  const currentBeat = useMemo(
    () => currentBeatOf(state.snapshot),
    [state.snapshot]
  );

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

  // 刷新后静默重连：host 读旧快照续播；guest 从 lastSeq 续读
  useEffect(() => {
    if (restoreStarted) return;
    restoreStarted = true;
    const rec = loadRoomSession();
    if (!rec) return;
    void (async () => {
      patchState({ restoring: true, busy: true, error: null });
      const relay = await ensureRelayReachable();
      if (!relay) {
        clearRoomSession();
        patchState({ restoring: false, busy: false, notice: '上次房间恢复失败：中转不可达。' });
        return;
      }
      try {
        if (rec.phase === 'host') {
          await hostController.restoreHost(rec, relay);
        } else {
          await guestController.restoreGuest(rec, relay);
        }
      } catch (e) {
        clearRoomSession();
        patchState({
          restoring: false,
          busy: false,
          notice: `上次房间已无法恢复：${e instanceof Error ? e.message : String(e)}`,
        });
      }
    })();
    // 只在挂载时跑一次；ensureRelayReachable 依赖配置，但恢复逻辑针对首次进入的候选集
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const leaveRoom = useCallback(async () => {
    const roomHost = hostRef.current;
    const peer = peerRef.current;
    hostRef.current = null;
    peerRef.current = null;
    sessionMetaRef.current = null;
    clearRoomSession();
    resetRoomUnread();
    try {
      if (roomHost) await roomHost.close();
    } catch {
      // 关闭失败也要把面板收掉
    }
    peer?.stop();
    setState({ ...initialState });
  }, []);

  const sendDirective = useCallback(
    async (text: string, options?: { mode?: 'ic' | 'ooc'; characterName?: string }) => {
      // host 端指令直接进自己的收集箱（不依赖上行链路）
      const directiveId = sendHostDirective(text, options);
      if (directiveId) return directiveId;
      const peer = peerRef.current;
      if (!peer) return null;
      return peer.sendDirective(text, {
        mode: options?.mode,
        characterName: options?.characterName,
      });
    },
    [peerRef, sendHostDirective]
  );

  /** 认领指令：填进 DM 输入框后从收件箱移除（merge 清空整个队列） */
  const claimDirective = useCallback(
    (directiveId: string, mode: 'fill' | 'merge') => {
      const targets =
        mode === 'merge'
          ? state.directives
          : state.directives.filter((d) => d.directiveId === directiveId);
      if (mode === 'merge') {
        // 一键汇总：协议层统一格式化为 [角色名] 行动内容，多行填入
        const batch = formatDirectiveBatch(targets);
        if (batch) broadcastDirective({ text: batch });
      } else {
        for (const d of targets) {
          broadcastDirective({
            text: d.text,
            authorName: d.authorName,
            characterName: d.characterName,
          });
        }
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
      setState((prev) => {
        const exists = prev.directives.some((d) => d.directiveId === directiveId);
        if (!exists) return prev;
        addRoomUnread(-1);
        return {
          ...prev,
          directives: prev.directives.filter((d) => d.directiveId !== directiveId),
        };
      });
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
      const roomHost = hostRef.current;
      const meta = sessionMetaRef.current;
      if (!roomHost || roomHost.isClosed || !meta || meta.phase !== 'host') return;
      const detail = (e as CustomEvent<TurnEndDetail>).detail;
      if (!detail?.messageId || detail.sessionId !== meta.activeSessionId) return;
      const message = messagesRef.current.find((m) => m.id === detail.messageId);
      void roomHost.pushTurnEnd({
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
    const roomHost = hostRef.current;
    const meta = sessionMetaRef.current;
    if (!roomHost || roomHost.isClosed || !meta || meta.phase !== 'host') return;
    if (activeSession.id !== meta.activeSessionId) return;
    roomHost.syncWorldState(activeSession.worldState ?? null);
  }, [activeSession.worldState, activeSession.id]);

  useEffect(() => {
    const meta = sessionMetaRef.current;
    if (meta?.phase === 'host') hostRef.current?.setActiveSession(activeSession.id);
  }, [activeSession.id]);

  // host：权威角色表跟随本地存档角色变化
  useEffect(() => {
    const meta = sessionMetaRef.current;
    const roomHost = hostRef.current;
    if (!roomHost || roomHost.isClosed || !meta || meta.phase !== 'host') return;
    roomHost.setCharacters(characters.map((c) => ({ id: c.id, name: c.name, epithet: c.tagline || undefined })));
  }, [characters]);

  const actions = useMemo<RoomChannelActions>(
    () => ({
      startHost,
      joinRoom,
      leaveRoom,
      sendDirective,
      sendRoll,
      pushBeat,
      fetchRoomPreview,
      assignMemberCharacter,
      kickMember,
      setRoomPhase,
      requestRole,
      setPlayerReady,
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
      sendRoll,
      pushBeat,
      fetchRoomPreview,
      assignMemberCharacter,
      kickMember,
      setRoomPhase,
      requestRole,
      setPlayerReady,
      handoverHost,
      claimDirective,
      dismissDirective,
      patchState,
    ]
  );

  return { state, relayUrl, usingDefaultRelay, actions };
}
