/**
 * 联机同房跑团 · 房间面板
 *
 * 一个面板两种身份：
 * - DM 创建房间：拿到邀请码 RM-<roomId>.<key>，把它发给朋友即可；
 * - 玩家粘贴邀请码加入：看到成员列表与「房间动态」流，发言走指令上行。
 *
 * 房间生命周期独立于面板：DM 需要回聊天里跑团，面板随时可以收起
 * （点 X / 面板外只隐藏 UI，host 继续广播、guest 继续轮询）；
 * 只有显式点底部「关闭房间 / 离开房间」才结束会话。
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  BookOpen,
  Check,
  Clock,
  CloudSun,
  Coffee,
  Copy,
  Crown,
  Flame,
  Inbox,
  Link2,
  LogOut,
  MapPin,
  Maximize2,
  Minimize2,
  Play,
  Send,
  Swords,
  UserCheck,
  UserX,
  Users,
  Wind,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore.ts';
import type { ChatSession, Character } from '../types/index.ts';
import { copyText } from '../utils/clipboard.ts';
import { pingRelay } from '../utils/syncClient.ts';
import {
  buildRoomCrossAppToken,
  buildRoomShareUrl,
  extractRoomInviteFromUrl,
  isTauriOrigin,
} from '../utils/syncUrl.ts';
import {
  isEventVisibleTo,
  normalizeDirectiveMode,
  type RoomBeatEvent,
  type RoomEvent,
  type RoomRuleset,
  type RoomTurnEndEvent,
  type RoomWorldPatchEvent,
} from '../utils/roomProtocol.ts';
import { useRoomChannel } from '../hooks/useRoomChannel.ts';
import { Alert, Badge, Button, Field, Input, Modal, Select, Textarea } from './ui/index.ts';

const RULESET_LABEL: Record<RoomRuleset, string> = {
  free: '自由发挥',
  coc: 'COC 克苏鲁',
  dnd: 'DND 龙与地下城',
};

/**
 * 默认开放认领的角色：优先用存档的 castIds；存档没配 castIds 时退回全部角色，
 * 与下方「开放认领角色」展示池保持一致（避免展示了却一个都没勾选）。
 */
function defaultSelectableRoleIds(session: ChatSession, all: Character[]): string[] {
  const known = new Set(all.map((c) => c.id));
  const castIds = session.castIds ?? [];
  const pool = castIds.length > 0 ? castIds : all.map((c) => c.id);
  return pool.filter((id) => known.has(id));
}

interface RoomModalProps {
  open: boolean;
  onClose: () => void;
  initialInvite?: { code: string; relayUrl?: string } | null;
  onConsumeInitialInvite?: () => void;
}

const BEAT_LABEL: Record<RoomBeatEvent['beat'], string> = {
  daily: '日常',
  foreshadow: '伏笔',
  conflict: '冲突',
  climax: '高潮',
};

type BeatIconComponent = React.ComponentType<{ className?: string }>;

const BEAT_ICON: Record<RoomBeatEvent['beat'], BeatIconComponent> = {
  daily: Coffee,
  foreshadow: Wind,
  conflict: Swords,
  climax: Flame,
};

/** 同角色稳定着色：把 speakerId 折成 0-359 的色相，旁白不进这张表 */
function hueFromString(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
  return h;
}

function formatEventTime(at?: number): string | null {
  if (!at || at <= 0) return null;
  try {
    return new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return null;
  }
}

/**
 * 动态流排序键：公开事件与迷雾私密事件按时间戳交织还原真实顺序。
 * 老事件缺时间戳时排最前（新事件都会带 at，见 relayHost 各 append 处）。
 */
function roomEventSortKey(event: RoomEvent): number {
  switch (event.kind) {
    case 'turnEnd':
      return event.at ?? 0;
    case 'directive':
      return event.at;
    default:
      return event.at ?? 0;
  }
}

function RoomEventItem({ event }: { event: RoomEvent }): React.ReactElement {
  if (event.kind === 'turnEnd') {
    const e = event as RoomTurnEndEvent;
    const fog = !!e.visibleToCharacterIds && e.visibleToCharacterIds.length > 0;
    const narrator = !e.speakerName && !e.speakerId;
    const hue = e.speakerId ? hueFromString(e.speakerId) : 0;
    const time = formatEventTime(e.at);
    return (
      <div
        className={`rounded-lg border px-2.5 py-2 ${
          fog ? 'border-warn/40 bg-warn/5' : 'border-line bg-inset'
        }`}
      >
        <div className="mb-1 flex items-center gap-1.5 text-[11px] text-fg-subtle">
          {narrator ? (
            <span className="italic">旁白</span>
          ) : (
            <span
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold"
              style={{
                backgroundColor: `hsl(${hue} 65% 45% / 0.16)`,
                color: `hsl(${hue} 70% 62%)`,
              }}
              title={e.speakerId || undefined}
            >
              {(e.speakerName || '?').slice(0, 1)}
            </span>
          )}
          {!narrator && <span className="font-medium text-fg-muted">{e.speakerName || '未知角色'}</span>}
          <span>第 {e.turn} 轮</span>
          {time && <span className="text-fg-subtle/70">{time}</span>}
          {fog && <Badge tone="warn">迷雾</Badge>}
        </div>
        <p
          className={`whitespace-pre-wrap break-words text-xs leading-relaxed ${
            narrator ? 'text-fg-muted' : 'text-fg'
          }`}
        >
          {e.content}
        </p>
      </div>
    );
  }
  if (event.kind === 'directive') {
    const time = formatEventTime(event.at);
    const isOoc = normalizeDirectiveMode(event.mode) === 'ooc';
    return (
      <div className="rounded-lg border border-accent-line bg-accent-soft/40 px-2.5 py-2">
        <div className="mb-0.5 flex items-center gap-1.5 text-[11px] text-fg-subtle">
          <span>{event.characterName || event.authorName} 的{isOoc ? '场外发言' : '指令'}</span>
          {isOoc && <Badge tone="neutral">OOC</Badge>}
          {time && <span className="text-fg-subtle/70">{time}</span>}
        </div>
        <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-fg">
          {event.text}
        </p>
      </div>
    );
  }
  if (event.kind === 'roll') {
    const time = formatEventTime(event.at);
    return (
      <div className="rounded-lg border border-accent-line bg-accent-soft/40 px-2.5 py-2">
        <div className="mb-0.5 flex items-center gap-1.5 text-[11px] text-fg-subtle">
          <span>🎲 {event.characterName || event.authorName} 掷出 {event.total}</span>
          {event.secretToDm && <Badge tone="warn">暗骰 · 仅 DM 可见</Badge>}
          {time && <span className="text-fg-subtle/70">{time}</span>}
        </div>
        <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-fg">
          {event.summaryText}
        </p>
      </div>
    );
  }
  if (event.kind === 'beat') {
    const beat = (event as RoomBeatEvent).beat;
    const BeatIcon = BEAT_ICON[beat];
    return (
      <div className="flex items-center gap-1.5 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-[11px] text-fg-muted">
        <BookOpen className="h-3 w-3 shrink-0" />
        导演节拍：{BEAT_LABEL[beat]}
        <BeatIcon className="h-3 w-3 shrink-0 text-accent" />
      </div>
    );
  }
  const patch = event as RoomWorldPatchEvent;
  const parts: string[] = [];
  if (patch.location) parts.push(`地点：${patch.location}`);
  if (patch.weather) parts.push(`天气：${patch.weather}`);
  if (patch.presentCharacterIds) parts.push(`在场：${patch.presentCharacterIds.length} 人`);
  return (
    <div className="rounded-lg border border-line bg-raised px-2.5 py-1.5 text-[11px] text-fg-muted">
      世界变化{parts.length ? ` · ${parts.join(' / ')}` : ''}
    </div>
  );
}

export const RoomModal: React.FC<RoomModalProps> = ({
  open,
  onClose,
  initialInvite,
  onConsumeInitialInvite,
}) => {
  const { characters, activeSession, sessions, switchSession, apiConfig, updateApiConfig } = useAppStore();
  const { state, relayUrl, usingDefaultRelay, actions } = useRoomChannel();
  const [nickname, setNickname] = useState('');
  const [joinCode, setJoinCode] = useState(() => initialInvite?.code ?? '');
  const [directiveText, setDirectiveText] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [inviteAutoNotice, setInviteAutoNotice] = useState<string | null>(() => {
    if (!initialInvite) return null;
    return initialInvite.relayUrl
      ? `已从邀请链接自动填入房间码与中转地址（${initialInvite.relayUrl}），填写昵称即可加入。`
      : '已从邀请链接自动填入房间码，填写昵称即可加入。';
  });
  const [relayEditing, setRelayEditing] = useState(false);
  const [relayDraft, setRelayDraft] = useState(
    () => initialInvite?.relayUrl || apiConfig.syncRelayUrl || ''
  );
  const [relayProbe, setRelayProbe] = useState<{ ok?: boolean; msg: string; testing?: boolean } | null>(null);
  const [wide, setWide] = useState(false);
  /** 玩家沉浸阅读视图：全屏动态流 + 紧凑输入区（不影响底层房间面板状态） */
  const [readerMode, setReaderMode] = useState(false);
  const readerFeedRef = useRef<HTMLDivElement | null>(null);
  const [cooling, setCooling] = useState(false);

  /** 建房要素：剧本 / 规则模式 / 世界观简介 / 开放认领角色 */
  const [selectedSessionId, setSelectedSessionId] = useState(activeSession.id);
  const [ruleset, setRuleset] = useState<RoomRuleset>('free');
  const [worldTitle, setWorldTitle] = useState(activeSession.title || '');
  const [worldSummary, setWorldSummary] = useState('');
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>(() =>
    defaultSelectableRoleIds(activeSession, characters)
  );
  /** guest 大厅准备状态（本地镜像，实际以上行与成员表为准） */
  const [ready, setReady] = useState(false);

  /** guest 已发出的指令：本地只记到「已送达」，是否进流按最新回合时间戳在渲染期推导 */
  interface SentDirective {
    localId: number;
    text: string;
    at: number;
    status: 'sending' | 'delivered';
  }
  const [sentDirectives, setSentDirectives] = useState<SentDirective[]>([]);
  const sentLocalIdRef = useRef(0);
  const lastSentAtRef = useRef(0);
  const coolingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** IC / OOC 分流与联机掷骰 */
  const [directiveMode, setDirectiveMode] = useState<'ic' | 'ooc'>('ic');
  const [rollExpr, setRollExpr] = useState('');
  const [secretRoll, setSecretRoll] = useState(false);
  const [rollHint, setRollHint] = useState<string | null>(null);

  const inRoom = state.phase !== 'setup';

  useEffect(() => {
    if (!initialInvite) return;
    if (!inRoom && initialInvite.relayUrl) {
      updateApiConfig({ syncRelayUrl: initialInvite.relayUrl });
    }
    onConsumeInitialInvite?.();
  }, [initialInvite, inRoom, onConsumeInitialInvite, updateApiConfig]);

  /** 角色名优先用 host 下发的公开列表，旧存档没这个角色时再退回本地 */
  const characterName = (id?: string) => {
    if (!id) return undefined;
    return (
      state.characters.find((c) => c.id === id)?.name ?? characters.find((c) => c.id === id)?.name
    );
  };

  /** guest 的角色以 host 成员表下发的绑定为准（房主可改派）；未绑定时为 undefined */
  const myCharacterId = useMemo(() => {
    if (state.phase !== 'guest') return undefined;
    return state.members.find((m) => m.peerId === state.myPeerId)?.characterId || undefined;
  }, [state.phase, state.members, state.myPeerId]);

  /**
   * 战争迷雾：host 看全部，guest 只看与自己角色相关的回合事件。
   * 私密 turnEnd 不在快照 events 里，由 state.fogEvents（各自专属加密投递）
   * 按时间戳交织进公开流，保持真实叙事顺序。
   */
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

  /** 房间阶段：新快照缺字段时按 lobby 处理（老房主兼容性） */
  const roomPhase = state.snapshot?.roomPhase ?? 'lobby';

  /** 行动收集进度：谁已提交 / 谁还在等（按指令作者推导，成员表不含 DM 自己） */
  const actionProgress = useMemo(() => {
    if (state.phase !== 'host') return null;
    const submitted = new Set(state.directives.map((d) => d.authorPeerId));
    const players = state.members.filter((m) => m.role !== 'dm');
    const done = players.filter((m) => submitted.has(m.peerId)).map((m) => m.name);
    const waiting = players.filter((m) => !submitted.has(m.peerId)).map((m) => m.name);
    return { done, waiting };
  }, [state.phase, state.members, state.directives]);
  const worldIntro = state.snapshot?.worldIntro;
  const playableRoles = state.snapshot?.playableRoles ?? [];
  const memberNameOf = (peerId?: string) =>
    peerId ? (state.members.find((m) => m.peerId === peerId)?.name ?? '未知成员') : undefined;

  /** 场景状态条：优先用快照里的世界账本（guest 也拿得到），没有再退本地存档 */
  const sceneWorld = state.snapshot?.worldState ?? activeSession.worldState ?? null;
  const presentNames = useMemo(
    () =>
      (sceneWorld?.presentCharacterIds ?? [])
        .map((id) => characterName(id))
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

  /**
   * 动态流里最新回合的时间戳：guest 指令若在它之前发出且已送达，
   * 渲染期直接推导为「已进入动态流」，避免用 effect 回写 state。
   */
  const latestTurnAt = useMemo(() => {
    let max = 0;
    for (const e of visibleEvents) {
      if (e.kind !== 'turnEnd') continue;
      const at = (e as RoomTurnEndEvent).at ?? 0;
      if (at > max) max = at;
    }
    return max;
  }, [visibleEvents]);

  /** 沉浸阅读视图：有新动静自动滚到底部（旧事件在顶部，读剧情不丢上下文） */
  useEffect(() => {
    if (!readerMode) return;
    const el = readerFeedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [readerMode, visibleEvents.length]);

  /** 本人指令三态：发送中 / 已送达等 DM 结算 / 已进入剧情（面板与沉浸视图共用） */
  const renderSentDirectives = () => {
    if (sentDirectives.length === 0) return null;
    return (
      <div className="space-y-1">
        {sentDirectives.slice(-6).map((d) => {
          const streamed = d.status === 'delivered' && latestTurnAt > 0 && d.at <= latestTurnAt;
          const tone = streamed ? 'success' : d.status === 'delivered' ? 'warn' : 'neutral';
          return (
            <div key={d.localId} className="flex items-center gap-1.5 text-[11px]">
              <Badge tone={tone}>
                {streamed
                  ? '已进入动态流'
                  : d.status === 'delivered'
                    ? '已送达 · 等 DM 处理'
                    : '发送中'}
              </Badge>
              <span className="min-w-0 truncate text-fg-subtle">{d.text}</span>
            </div>
          );
        })}
      </div>
    );
  };

  /** 紧凑场景条内容（面板与沉浸视图共用）：时间 / 地点 / 天气 / 在场 / 节拍 */
  const sceneStrip = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-muted">
      {sceneWorld?.timeLabel && (
        <span className="inline-flex items-center gap-1">
          <Clock className="h-3 w-3 shrink-0 text-fg-subtle" />
          {sceneWorld.timeLabel}
        </span>
      )}
      {sceneWorld?.location && (
        <span className="inline-flex items-center gap-1">
          <MapPin className="h-3 w-3 shrink-0 text-fg-subtle" />
          {sceneWorld.location}
        </span>
      )}
      {sceneWorld?.weather && (
        <span className="inline-flex items-center gap-1">
          <CloudSun className="h-3 w-3 shrink-0 text-fg-subtle" />
          {sceneWorld.weather}
        </span>
      )}
      {presentNames.length > 0 && (
        <span className="inline-flex min-w-0 items-center gap-1">
          <Users className="h-3 w-3 shrink-0 text-fg-subtle" />
          <span className="truncate">在场：{presentNames.join('、')}</span>
        </span>
      )}
      {currentBeat && <Badge tone="cast">{BEAT_LABEL[currentBeat]}</Badge>}
    </div>
  );

  /** 所选剧本的登场角色：优先 castIds，缺省退回该存档的全量角色表 */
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

  /** 切换剧本时自动填充世界观标题 / 简介与默认开放认领角色（仍可编辑） */
  const handleSelectSession = (id: string) => {
    setSelectedSessionId(id);
    const s = sessions.find((x) => x.id === id);
    if (!s) return;
    setWorldTitle(s.title || '');
    const premise = s.plot?.premise?.trim() ?? '';
    const rules = s.plot?.rules?.trim() ?? '';
    setWorldSummary([premise, rules].filter(Boolean).join('\n'));
    setSelectedRoleIds(defaultSelectableRoleIds(s, characters));
  };

  const toggleSelectedRole = (id: string) => {
    setSelectedRoleIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSaveRelay = async () => {
    const trimmed = relayDraft.trim().replace(/\/+$/, '');
    updateApiConfig({ syncRelayUrl: trimmed });
    if (!trimmed) {
      setRelayProbe({ ok: true, msg: '已恢复站点默认中转。' });
      return;
    }
    setRelayProbe({ testing: true, msg: '正在探测中转连通性…' });
    const res = await pingRelay(trimmed);
    setRelayProbe({
      ok: res.ok,
      msg: res.ok ? `中转可用：${trimmed}` : `连通失败：${res.detail}`,
    });
  };

  /** 收起面板：只隐藏 UI，房间（host 广播 / guest 轮询）在后台继续保持在线 */
  const handleDismiss = () => {
    onClose();
  };

  /** 显式结束会话：host 关房 / guest 离房；结束后回到未加入状态 */
  const handleLeave = async () => {
    await actions.leaveRoom();
  };

  const handleCopy = async () => {
    if (!state.invitationCode) return;
    if (await copyText(state.invitationCode)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const isNativeApp =
    typeof window !== 'undefined' && isTauriOrigin(window.location.origin);

  const handleCopyLink = async () => {
    if (!state.invitationCode || typeof window === 'undefined') return;
    const usableRelay =
      relayUrl && /^https?:\/\//i.test(relayUrl) && !isTauriOrigin(relayUrl)
        ? relayUrl
        : undefined;
    const shareText = isNativeApp
      ? buildRoomCrossAppToken(state.invitationCode, usableRelay)
      : buildRoomShareUrl(
          window.location.origin,
          window.location.pathname,
          state.invitationCode,
          usableRelay
        );
    if (await copyText(shareText)) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1500);
    }
  };

  const handleJoinRoom = async () => {
    const extracted = extractRoomInviteFromUrl(joinCode);
    const code = extracted ? extracted.code : joinCode;
    const relayOverride = extracted?.relayUrl;
    if (relayOverride) {
      updateApiConfig({ syncRelayUrl: relayOverride });
      setRelayDraft(relayOverride);
    }
    setInviteAutoNotice(null);
    await actions.joinRoom(code, nickname, undefined, relayOverride);
  };

  /**
   * 创建房间：先把主界面切到所选剧本（房间的世界状态 / 角色表跟随它），
   * 再把世界观简介与开放认领角色随快照下发，阶段置为 lobby。
   */
  const handleCreateRoom = async () => {
    if (selectedSessionId !== activeSession.id) switchSession(selectedSessionId);
    await actions.startHost(nickname, {
      sessionId: selectedSessionId,
      ruleset,
      worldTitle: worldTitle.trim(),
      worldSummary: worldSummary.trim(),
      playableRoleIds: selectedRoleIds,
    });
  };

  const DIRECTIVE_THROTTLE_MS = 1500;

  /** Enter / Ctrl+Enter 发送，Shift+Enter 换行；1.5s 节流防止连点刷上行 */
  const handleDirectiveKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return;
    const wantSend = e.ctrlKey || e.metaKey || !e.shiftKey;
    if (!wantSend) return; // Shift+Enter：默认换行
    e.preventDefault();
    void handleSendDirective();
  };

  const handleSendDirective = async () => {
    const text = directiveText.trim();
    if (!text) return;
    const nowTs = Date.now();
    if (nowTs - lastSentAtRef.current < DIRECTIVE_THROTTLE_MS) return;
    lastSentAtRef.current = nowTs;
    setDirectiveText('');

    const localId = ++sentLocalIdRef.current;
    setSentDirectives((prev) => [...prev, { localId, text, at: nowTs, status: 'sending' }]);
    setCooling(true);
    if (coolingTimerRef.current) clearTimeout(coolingTimerRef.current);
    coolingTimerRef.current = setTimeout(() => setCooling(false), DIRECTIVE_THROTTLE_MS);

    const directiveId = await actions.sendDirective(text, {
      mode: directiveMode,
      characterName: myCharacterId ? characterName(myCharacterId) : undefined,
    });
    setSentDirectives((prev) =>
      directiveId
        ? prev.map((d) => (d.localId === localId ? { ...d, status: 'delivered' } : d))
        : prev.filter((d) => d.localId !== localId)
    );
  };

  /** 联机掷骰：本地计算后随心跳上抛 host；暗骰仅房主与自己可见 */
  const handleSendRoll = async () => {
    const expr = rollExpr.trim() || '1d20';
    const rollId = await actions.sendRoll(expr, secretRoll);
    if (!rollId) {
      setRollHint(`表达式无法解析：${expr}`);
      return;
    }
    setRollHint(secretRoll ? '暗骰已发出：只有 DM 和你能看到结果。' : '掷骰已发出，结果会出现在房间动态里。');
    setRollExpr('');
  };

  return (
    <Modal
      open={open}
      onClose={handleDismiss}
      title={
        state.phase === 'host'
          ? '联机房间 · 我是 DM'
          : state.phase === 'guest'
            ? '联机房间 · 我是玩家'
            : '联机同房跑团'
      }
      icon={<Users className="h-4 w-4 text-accent" />}
      subtitle={
        inRoom ? (
          state.phase === 'host' ? (
            `房间号 ${state.snapshot?.roomId ?? ''} · ${state.members.length} 名成员 · 把邀请码发给朋友`
          ) : (
            `房间号 ${state.snapshot?.roomId ?? ''} · ${state.members.length} 名成员 · 发言会送到 DM 的输入框`
          )
        ) : (
          '同一存档多人同房：DM 开房，玩家用邀请码加入；只同步消息增量，不广播整包存档。'
        )
      }
      maxWidthClass={wide ? 'max-w-4xl' : 'max-w-lg'}
      footer={
        inRoom ? (
          <Button
            variant={state.phase === 'host' ? 'danger' : 'secondary'}
            icon={<LogOut className="h-3.5 w-3.5" />}
            onClick={() => void handleLeave()}
          >
            {state.phase === 'host' ? '关闭房间' : '离开房间'}
          </Button>
        ) : undefined
      }
    >
      {state.error && (
        <Alert tone="danger" className="mb-3" title="房间操作失败">
          {state.error}
        </Alert>
      )}
      {state.notice && (
        <Alert tone="warn" className="mb-3" title="提示">
          {state.notice}
        </Alert>
      )}

      {!inRoom && (
        <div className="space-y-4">
          <Field label="我的昵称" hint="DM 与玩家都会看到这个名字">
            <Input
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="例如：地下城主 / 旅人甲"
              maxLength={24}
            />
          </Field>

          <div>
            <div className="mb-2 flex items-center gap-2">
              <Crown className="h-3.5 w-3.5 text-accent" />
              <span className="text-xs font-medium text-fg">我是 DM，创建房间</span>
            </div>
            <div className="space-y-3 rounded-xl border border-line bg-raised/60 p-3">
              <Field label="选择剧本 / 存档" hint="默认当前存档；世界状态会跟随所选存档">
                <Select value={selectedSessionId} onChange={(e) => handleSelectSession(e.target.value)}>
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title || '未命名剧本'}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="规则模式">
                <Select value={ruleset} onChange={(e) => setRuleset(e.target.value as RoomRuleset)}>
                  {(Object.keys(RULESET_LABEL) as RoomRuleset[]).map((r) => (
                    <option key={r} value={r}>
                      {RULESET_LABEL[r]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="世界观简介" hint="标题与简介会自动填充，可在此修改后创建">
                <Input
                  value={worldTitle}
                  onChange={(e) => setWorldTitle(e.target.value)}
                  placeholder="剧本标题"
                  maxLength={60}
                />
                <Textarea
                  rows={3}
                  value={worldSummary}
                  onChange={(e) => setWorldSummary(e.target.value)}
                  placeholder="一句话前提 + 玩法规则（自动取自考纲的前提与规则）"
                  maxLength={600}
                  className="mt-1.5"
                />
              </Field>
              <Field
                label={`开放认领角色（${castCharacters.length}）`}
                hint="来自所选存档的登场角色；勾选后玩家可在大厅自行认领"
              >
                <div className="flex flex-wrap gap-1.5">
                  {castCharacters.length === 0 && (
                    <span className="text-[11px] text-fg-subtle">
                      该存档没有登场角色，玩家将只能旁观。
                    </span>
                  )}
                  {castCharacters.map((c) => {
                    const checked = selectedRoleIds.includes(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => toggleSelectedRole(c.id)}
                        aria-pressed={checked}
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] transition-colors cursor-pointer ${
                          checked
                            ? 'border-accent-line bg-accent-soft/50 text-fg'
                            : 'border-line bg-inset text-fg-subtle hover:text-fg'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3 text-accent" />}
                        {c.name}
                        {c.tagline ? <span className="text-fg-subtle">· {c.tagline}</span> : null}
                      </button>
                    );
                  })}
                </div>
              </Field>
            </div>
            <Button
              variant="primary"
              className="mt-2 w-full"
              loading={state.busy}
              onClick={() => void handleCreateRoom()}
            >
              创建房间并生成邀请码
            </Button>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-fg-subtle">
            <span className="h-px flex-1 bg-line" />
            或者
            <span className="h-px flex-1 bg-line" />
          </div>

          <Field label="我有邀请码 / 跨端口令 / 邀请链接，直接加入">
            <Input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder="RM-XXXX.密钥、RM-XXXX.密钥@中转地址 或邀请链接…"
              className="font-mono"
            />
          </Field>
          {inviteAutoNotice && (
            <Alert tone="info" className="py-1.5 text-[11px]">
              {inviteAutoNotice}
            </Alert>
          )}
          <Button
            variant="accent-soft"
            className="w-full"
            loading={state.busy}
            disabled={!joinCode.trim()}
            onClick={() => void handleJoinRoom()}
          >
            加入房间
          </Button>
          <div className="rounded-xl border border-line bg-raised/60 p-2.5 text-[11px] leading-relaxed text-fg-subtle">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <Badge tone={usingDefaultRelay ? 'neutral' : 'success'}>
                  {usingDefaultRelay ? '默认中转' : '自建中转'}
                </Badge>
                <span className="truncate font-mono text-fg-muted">{relayUrl || '未配置'}</span>
              </span>
              <Button
                size="xs"
                variant="secondary"
                onClick={() => {
                  setRelayDraft(apiConfig.syncRelayUrl || '');
                  setRelayProbe(null);
                  setRelayEditing((v) => !v);
                }}
              >
                {relayEditing ? '收起' : '填写自建中转'}
              </Button>
            </div>
            {usingDefaultRelay && !relayEditing && (
              <p className="mt-1">
                {isNativeApp
                  ? '桌面/APP 端无内置公网中转：建房前请先填写自建中转（Cloudflare Worker / Docker）；加房可直接粘贴好友发来的邀请链接或跨端口令。'
                  : '当前走站点默认中转；多人长期开房建议自建 Cloudflare Worker / Docker 中转（见仓库 docs/deploy-relay.md），避免单台服务器负载集中。'}
              </p>
            )}
            {relayEditing && (
              <div className="mt-2 space-y-1.5">
                <Input
                  value={relayDraft}
                  onChange={(e) => setRelayDraft(e.target.value)}
                  placeholder="https://your-worker.workers.dev 或 https://your-domain/sync-relay"
                  className="font-mono text-[11px]"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={relayProbe?.testing}
                    onClick={() => void handleSaveRelay()}
                  >
                    {relayProbe?.testing ? '探测中…' : '保存并测速'}
                  </Button>
                  {apiConfig.syncRelayUrl?.trim() && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setRelayDraft('');
                        updateApiConfig({ syncRelayUrl: '' });
                        setRelayProbe({ ok: true, msg: '已恢复站点默认中转。' });
                      }}
                    >
                      恢复默认
                    </Button>
                  )}
                  <span className="text-[10px] text-fg-subtle">
                    部署教程见仓库 <code className="font-mono">docs/deploy-relay.md</code>
                  </span>
                </div>
                {relayProbe && (
                  <p className={relayProbe.ok === false ? 'text-danger-fg' : 'text-fg-muted'}>
                    {relayProbe.msg}
                  </p>
                )}
              </div>
            )}
            <p className="mt-1">
              支持 Web、Windows 桌面端与 Android APP 互通；加入后在大厅认领角色，未认领只能看全场公开消息。
            </p>
          </div>
        </div>
      )}

      {inRoom && (
        <div className="space-y-3">
          {state.phase === 'host' && state.invitationCode && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-accent-line bg-accent-soft/40 px-2.5 py-2">
                <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-fg">
                  {state.invitationCode}
                </code>
                <Button size="xs" variant="secondary" icon={copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} onClick={() => void handleCopy()}>
                  {copied ? '已复制' : '复制邀请码'}
                </Button>
                <Button size="xs" variant="accent-soft" icon={copiedLink ? <Check className="h-3 w-3" /> : <Link2 className="h-3 w-3" />} onClick={() => void handleCopyLink()}>
                  {copiedLink
                    ? isNativeApp
                      ? '已复制口令'
                      : '已复制链接'
                    : isNativeApp
                      ? '复制跨端口令'
                      : '复制邀请链接'}
                </Button>
              </div>
              {!usingDefaultRelay && (
                <p className="text-[11px] text-fg-subtle">
                  当前使用自建中转 <code className="font-mono text-fg-muted">{relayUrl}</code>，请让加入的朋友也填写同一中转地址。
                </p>
              )}
            </div>
          )}

          {roomPhase === 'lobby' && (
            <div className="space-y-2 rounded-xl border border-accent-line bg-accent-soft/30 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg">
                  <Users className="h-3.5 w-3.5 text-accent" />
                  跑团大厅
                </span>
                <Badge tone="cast">{worldIntro ? RULESET_LABEL[worldIntro.ruleset] : '自由发挥'}</Badge>
              </div>
              <div>
                <div className="text-sm font-semibold text-fg">
                  {worldIntro?.title || selectedSession.title || '未命名剧本'}
                </div>
                {worldIntro?.summary ? (
                  <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-fg-muted">
                    {worldIntro.summary}
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-fg-subtle">房主还没有填写世界观简介。</p>
                )}
              </div>

              {playableRoles.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] text-fg-muted">
                    角色认领（先到先得；不认领则以旁观身份看全场公开消息）
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {playableRoles.map((role) => {
                      const claimedBy = memberNameOf(role.claimedByPeerId);
                      const mine = state.phase === 'guest' && role.claimedByPeerId === state.myPeerId;
                      return (
                        <div
                          key={role.id}
                          className="flex items-center gap-1.5 rounded-lg border border-line bg-raised px-2 py-1.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[11px] font-medium text-fg">{role.name}</div>
                            <div className="truncate text-[11px] text-fg-subtle">
                              {mine
                                ? '我已认领'
                                : claimedBy
                                  ? `已由 ${claimedBy} 认领`
                                  : (role.title || '空闲')}
                            </div>
                          </div>
                          {state.phase === 'guest' && (
                            <Button
                              size="xs"
                              variant={mine ? 'secondary' : 'accent-soft'}
                              disabled={!mine && !!claimedBy}
                              onClick={() => void actions.requestRole(mine ? null : role.id)}
                            >
                              {mine ? '放弃' : '认领'}
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2 pt-0.5">
                {state.phase === 'host' ? (
                  <Button
                    variant="primary"
                    icon={<Play className="h-3.5 w-3.5" />}
                    onClick={() => actions.setRoomPhase('playing')}
                  >
                    开始跑团
                  </Button>
                ) : (
                  <Button
                    variant={ready ? 'accent-soft' : 'secondary'}
                    icon={<UserCheck className="h-3.5 w-3.5" />}
                    onClick={async () => {
                      const next = !ready;
                      setReady(next);
                      await actions.setPlayerReady(next);
                    }}
                  >
                    {ready ? '已准备 · 点击取消' : '我准备好了'}
                  </Button>
                )}
                <span className="text-[11px] leading-relaxed text-fg-subtle">
                  大厅阶段可自由认领 / 改选 / 放弃；开局后认领冻结，角色只能由 DM 改派。
                  {state.phase === 'host' &&
                    ' 踢人只拦当次会话凭证：对方换浏览器会话、甚至同一浏览器重新加入都能再进房（无账号体系，无法根治）。需要彻底清场时请直接重建房间。'}
                </span>
              </div>
            </div>
          )}

          {showSceneBar && (
            <div className="rounded-xl border border-line bg-inset px-2.5 py-2">{sceneStrip}</div>
          )}

          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-fg-muted">
              <span>
                成员（{state.members.length}）
                {state.linkDown && <span className="ml-1 text-danger-fg">· 连接中断</span>}
              </span>
              {state.phase === 'host' && (
                <span className="text-[11px] text-fg-subtle">绿点在线 · 黄点暂离</span>
              )}
            </div>
            {state.phase === 'host' ? (
              <div className="space-y-1.5">
                {state.members.map((m) => (
                  <div
                    key={m.peerId}
                    className="flex items-center gap-2 rounded-lg border border-line bg-raised px-2 py-1.5"
                  >
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        m.presence === 'away' ? 'bg-warn' : 'bg-success'
                      }`}
                      title={m.presence === 'away' ? '暂离（心跳变慢）' : '在线'}
                    />
                    {m.role === 'dm' ? (
                      <Crown className="h-3 w-3 shrink-0 text-accent" />
                    ) : (
                      <Users className="h-3 w-3 shrink-0 text-fg-subtle" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-[11px] text-fg">{m.name}</span>
                    {m.role === 'player' && (
                      <>
                        <div className="ml-auto w-32 shrink-0">
                          <Select
                            value={m.characterId ?? ''}
                            onChange={(e) =>
                              actions.assignMemberCharacter(m.peerId, e.target.value || undefined)
                            }
                            className="py-1 text-[11px]"
                          >
                            <option value="">未分配角色</option>
                            {state.characters.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </Select>
                        </div>
                        <button
                          type="button"
                          title={`把 ${m.name} 移出房间`}
                          aria-label={`把 ${m.name} 移出房间`}
                          onClick={() => actions.kickMember(m.peerId)}
                          className="shrink-0 rounded-md p-1 text-fg-subtle transition-colors hover:bg-hover hover:text-danger-fg cursor-pointer"
                        >
                          <UserX className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title={`把房主移交给 ${m.name}`}
                          aria-label={`把房主移交给 ${m.name}`}
                          disabled={state.busy}
                          onClick={() => {
                            if (
                              window.confirm(
                                `确定把房主移交给「${m.name}」吗？移交后对方接管房间，你将以玩家身份留在房间。`
                              )
                            ) {
                              void actions.handoverHost(m.peerId);
                            }
                          }}
                          className="shrink-0 rounded-md p-1 text-fg-subtle transition-colors hover:bg-hover hover:text-accent disabled:opacity-40 cursor-pointer"
                        >
                          <ArrowRightLeft className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {state.members.map((m) => (
                  <span
                    key={m.peerId}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-raised px-2 py-1 text-[11px] text-fg"
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        m.presence === 'away' ? 'bg-warn' : 'bg-success'
                      }`}
                      title={m.presence === 'away' ? '暂离' : '在线'}
                    />
                    {m.role === 'dm' ? (
                      <Crown className="h-3 w-3 shrink-0 text-accent" />
                    ) : (
                      <Users className="h-3 w-3 shrink-0 text-fg-subtle" />
                    )}
                    <span className="truncate">{m.name}</span>
                    {m.characterId && (
                      <span className="shrink-0 text-fg-subtle">
                        · {characterName(m.characterId) ?? '未知角色'}
                      </span>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>

          {state.phase === 'host' && (
            <div>
              <div className="mb-1.5 text-[11px] text-fg-muted">
                导演节拍（广播给所有玩家，影响导演引擎的走向权重）
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {(Object.keys(BEAT_LABEL) as RoomBeatEvent['beat'][]).map((b) => {
                  const BeatIcon = BEAT_ICON[b];
                  return (
                    <Button
                      key={b}
                      size="xs"
                      variant={currentBeat === b ? 'accent-soft' : 'secondary'}
                      icon={<BeatIcon className="h-3 w-3" />}
                      onClick={() => actions.pushBeat(b)}
                      className="justify-start"
                    >
                      {BEAT_LABEL[b]}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-fg-muted">
              <span>房间动态</span>
              <span className="flex items-center gap-2">
                <span className="text-[11px] text-fg-subtle">seq {state.snapshot?.seq ?? 0}</span>
                <button
                  type="button"
                  onClick={() => setWide((v) => !v)}
                  title={wide ? '切回标准宽度' : '切到宽屏视图'}
                  aria-label={wide ? '切回标准宽度' : '切到宽屏视图'}
                  className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-hover hover:text-fg cursor-pointer"
                >
                  {wide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                </button>
                {state.phase === 'guest' && (
                  <button
                    type="button"
                    onClick={() => setReaderMode(true)}
                    title="沉浸阅读视图（全屏动态流）"
                    aria-label="沉浸阅读视图"
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-fg-subtle transition-colors hover:bg-hover hover:text-fg cursor-pointer"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    沉浸阅读
                  </button>
                )}
              </span>
            </div>
            <div className="space-y-1.5">
              {visibleEvents.length === 0 && (
                <p className="rounded-lg border border-dashed border-line px-2.5 py-3 text-center text-[11px] text-fg-subtle">
                  还没有动静：DM 跑一轮，或玩家发一条指令。
                </p>
              )}
              {visibleEvents.map((event, index) => (
                <RoomEventItem key={`${event.kind}-${index}`} event={event} />
              ))}
            </div>
          </div>

          {state.phase === 'guest' && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] text-fg-muted">
                  {directiveMode === 'ic'
                    ? '我的行动（IC）：进入 DM 的待认领收集箱'
                    : '场外发言（OOC）：只进房间动态，不打扰 DM'}
                </span>
                <span className="flex gap-1">
                  <Button
                    size="xs"
                    variant={directiveMode === 'ic' ? 'accent-soft' : 'ghost'}
                    onClick={() => setDirectiveMode('ic')}
                  >
                    IC 行动
                  </Button>
                  <Button
                    size="xs"
                    variant={directiveMode === 'ooc' ? 'accent-soft' : 'ghost'}
                    onClick={() => setDirectiveMode('ooc')}
                  >
                    OOC 场外
                  </Button>
                </span>
              </div>
              <Textarea
                rows={2}
                value={directiveText}
                onChange={(e) => setDirectiveText(e.target.value)}
                onKeyDown={handleDirectiveKeyDown}
                placeholder={
                  directiveMode === 'ic'
                    ? '想做什么？例如：我检定侦查，看看四周有没有埋伏（Enter 发送，Shift+Enter 换行）'
                    : '说点场外的：吐槽、提问、闲聊都行（Enter 发送，Shift+Enter 换行）'
                }
                maxLength={500}
              />
              <Button
                variant="primary"
                className="mt-1.5 w-full"
                icon={<Send className="h-3.5 w-3.5" />}
                disabled={!directiveText.trim() || cooling}
                onClick={() => void handleSendDirective()}
              >
                {cooling
                  ? '稍等片刻…'
                  : directiveMode === 'ic'
                    ? '发送给 DM'
                    : '发到房间动态'}
              </Button>

              <div className="mt-2 rounded-lg border border-line bg-raised px-2 py-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-fg-muted">掷骰</span>
                  {['1d20', '1d100', '2d6'].map((expr) => (
                    <Button
                      key={expr}
                      size="xs"
                      variant="secondary"
                      onClick={() => void actions.sendRoll(expr, secretRoll)}
                    >
                      {expr}
                    </Button>
                  ))}
                  <div className="w-32 shrink-0">
                    <Input
                      value={rollExpr}
                      onChange={(e) => setRollExpr(e.target.value)}
                      placeholder="自定义：coc 55、2d6+3"
                      className="py-1 text-[11px]"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSendRoll();
                        }
                      }}
                    />
                  </div>
                  <label className="flex cursor-pointer items-center gap-1 text-[11px] text-fg-muted">
                    <input
                      type="checkbox"
                      checked={secretRoll}
                      onChange={(e) => setSecretRoll(e.target.checked)}
                    />
                    暗骰给 DM
                  </label>
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={!rollExpr.trim()}
                    onClick={() => void handleSendRoll()}
                  >
                    投
                  </Button>
                </div>
                {rollHint && <p className="mt-1 text-[11px] text-fg-subtle">{rollHint}</p>}
              </div>

              {sentDirectives.length > 0 && renderSentDirectives()}
            </div>
          )}
          {state.phase === 'host' && (state.directives.length > 0 || roomPhase === 'playing') && (
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-fg-muted">
                <span className="inline-flex items-center gap-1">
                  <Inbox className="h-3 w-3" />
                  待认领指令（{state.directives.length}）
                </span>
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={state.directives.length === 0}
                  onClick={() => actions.claimDirective('', 'merge')}
                >
                  全部合并填入输入框
                </Button>
              </div>
              {actionProgress && state.members.length > 0 && (
                <p className="mb-1.5 text-[11px] leading-relaxed text-fg-subtle">
                  已提交：{actionProgress.done.length ? actionProgress.done.join('、') : '还没有人'}
                  · 还在等：{actionProgress.waiting.length ? actionProgress.waiting.join('、') : '全到齐了'}
                </p>
              )}
              {state.directives.length === 0 && (
                <p className="rounded-lg border border-dashed border-line px-2.5 py-2 text-center text-[11px] text-fg-subtle">
                  还没有玩家提交行动：玩家在「跑团中」用 IC 行动发送后就会出现在这里。
                </p>
              )}
              <div className="space-y-1.5">
                {state.directives.map((d) => (
                  <div
                    key={d.directiveId}
                    className="rounded-lg border border-accent-line bg-accent-soft/40 px-2.5 py-2"
                  >
                    <div className="mb-0.5 text-[11px] text-fg-subtle">
                      {d.characterName || d.authorName} 的指令
                    </div>
                    <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-fg">
                      {d.text}
                    </p>
                    <div className="mt-1.5 flex gap-1">
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => actions.claimDirective(d.directiveId, 'fill')}
                      >
                        填入输入框
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => actions.dismissDirective(d.directiveId)}
                      >
                        忽略
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {state.phase === 'host' && (
            <p className="text-[11px] leading-relaxed text-fg-subtle">
              玩家的指令会先进入上方收件箱，认领后填进你的输入框待编辑；本地回合结束与世界账本变化会自动同步给所有人。
            </p>
          )}
        </div>
      )}

      {inRoom && (
        <p className="text-center text-[11px] leading-relaxed text-fg-subtle/80">
          收起面板（点 X / 面板外）房间仍保持在线；只有点下方按钮才会结束。
        </p>
      )}

      {readerMode && inRoom && state.phase === 'guest' && (
        <div className="fixed inset-0 z-[60] flex flex-col bg-bg">
          <div className="flex min-h-0 items-center gap-2 border-b border-line px-3 py-2 sm:px-5">
            <div className="min-w-0 flex-1 rounded-lg border border-line bg-inset px-2.5 py-1.5">
              {showSceneBar ? (
                sceneStrip
              ) : (
                <span className="text-[11px] text-fg-subtle">联机跑团 · 沉浸阅读</span>
              )}
            </div>
            <span className="hidden shrink-0 text-[11px] text-fg-subtle sm:inline">
              {state.snapshot?.roomId ?? ''} · {state.members.length} 名成员
            </span>
            <Button
              size="sm"
              variant="secondary"
              icon={<X className="h-3.5 w-3.5" />}
              onClick={() => setReaderMode(false)}
            >
              退出阅读
            </Button>
          </div>

          <div ref={readerFeedRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6">
            <div className="mx-auto max-w-3xl space-y-2">
              {visibleEvents.length === 0 ? (
                <p className="rounded-lg border border-dashed border-line px-3 py-10 text-center text-xs text-fg-subtle">
                  还没有动静：DM 跑一轮，或发一条指令。
                </p>
              ) : (
                visibleEvents.map((event, index) => (
                  <RoomEventItem key={`${event.kind}-${index}`} event={event} />
                ))
              )}
            </div>
          </div>

          <div className="shrink-0 border-t border-line px-3 py-2.5 sm:px-6">
            <div className="mx-auto max-w-3xl space-y-2">
              {renderSentDirectives()}
              <div className="flex items-center gap-1">
                <Button
                  size="xs"
                  variant={directiveMode === 'ic' ? 'accent-soft' : 'ghost'}
                  onClick={() => setDirectiveMode('ic')}
                >
                  IC 行动
                </Button>
                <Button
                  size="xs"
                  variant={directiveMode === 'ooc' ? 'accent-soft' : 'ghost'}
                  onClick={() => setDirectiveMode('ooc')}
                >
                  OOC 场外
                </Button>
                <span className="ml-auto text-[11px] text-fg-subtle">
                  {directiveMode === 'ic' ? '进 DM 的待认领收集箱' : '只进房间动态，不打扰 DM'}
                </span>
              </div>
              <Textarea
                rows={2}
                value={directiveText}
                onChange={(e) => setDirectiveText(e.target.value)}
                onKeyDown={handleDirectiveKeyDown}
                placeholder={
                  directiveMode === 'ic'
                    ? '想做什么？例如：我检定侦查，看看四周有没有埋伏（Enter 发送，Shift+Enter 换行）'
                    : '说点场外的：吐槽、提问、闲聊都行（Enter 发送，Shift+Enter 换行）'
                }
                maxLength={500}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="primary"
                  disabled={!directiveText.trim() || cooling}
                  onClick={() => void handleSendDirective()}
                >
                  {cooling
                    ? '稍等片刻…'
                    : directiveMode === 'ic'
                      ? '发送给 DM'
                      : '发到房间动态'}
                </Button>
                <span className="text-[11px] text-fg-muted">掷骰</span>
                {['1d20', '1d100', '2d6'].map((expr) => (
                  <Button
                    key={expr}
                    size="xs"
                    variant="secondary"
                    onClick={() => void actions.sendRoll(expr, secretRoll)}
                  >
                    {expr}
                  </Button>
                ))}
                <Input
                  value={rollExpr}
                  onChange={(e) => setRollExpr(e.target.value)}
                  placeholder="自定义：coc 55、2d6+3"
                  className="w-32 text-[11px]"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSendRoll();
                    }
                  }}
                />
                <label className="flex cursor-pointer items-center gap-1 text-[11px] text-fg-muted">
                  <input
                    type="checkbox"
                    checked={secretRoll}
                    onChange={(e) => setSecretRoll(e.target.checked)}
                  />
                  暗骰给 DM
                </label>
              </div>
              {rollHint && <p className="text-[11px] text-fg-subtle">{rollHint}</p>}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
