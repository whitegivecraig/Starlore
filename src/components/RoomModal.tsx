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
  LogOut,
  MapPin,
  Maximize2,
  Minimize2,
  Send,
  Swords,
  UserX,
  Users,
  Wind,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore.ts';
import { copyText } from '../utils/clipboard.ts';
import {
  isEventVisibleTo,
  type RoomBeatEvent,
  type RoomEvent,
  type RoomTurnEndEvent,
  type RoomWorldPatchEvent,
} from '../utils/roomProtocol.ts';
import { useRoomChannel } from '../hooks/useRoomChannel.ts';
import { Alert, Badge, Button, Field, Input, Modal, Select, Textarea } from './ui/index.ts';

interface RoomModalProps {
  open: boolean;
  onClose: () => void;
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
        <div className="mb-1 flex items-center gap-1.5 text-[10px] text-fg-subtle">
          {narrator ? (
            <span className="italic">旁白</span>
          ) : (
            <span
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold"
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
    return (
      <div className="rounded-lg border border-accent-line bg-accent-soft/40 px-2.5 py-2">
        <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-fg-subtle">
          <span>{event.authorName} 的指令</span>
          {time && <span className="text-fg-subtle/70">{time}</span>}
        </div>
        <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-fg">
          {event.text}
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

export const RoomModal: React.FC<RoomModalProps> = ({ open, onClose }) => {
  const { characters, activeSession } = useAppStore();
  const { state, relayUrl, actions } = useRoomChannel();
  const [nickname, setNickname] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [characterId, setCharacterId] = useState('');
  const [directiveText, setDirectiveText] = useState('');
  const [copied, setCopied] = useState(false);
  const [wide, setWide] = useState(false);
  const [cooling, setCooling] = useState(false);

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

  const inRoom = state.phase !== 'setup';

  /** 角色名优先用 host 下发的公开列表，旧存档没这个角色时再退回本地 */
  const characterName = (id?: string) => {
    if (!id) return undefined;
    return (
      state.characters.find((c) => c.id === id)?.name ?? characters.find((c) => c.id === id)?.name
    );
  };

  /** guest 的角色以 host 成员表下发的绑定为准（房主可改派），本地选择只是加入前的兜底 */
  const myCharacterId = useMemo(() => {
    if (state.phase !== 'guest') return undefined;
    const mine = state.members.find((m) => m.peerId === state.myPeerId);
    return mine?.characterId || characterId || undefined;
  }, [state.phase, state.members, state.myPeerId, characterId]);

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
      publicEvents = snap.events.filter((e) => isEventVisibleTo(e, myCharacterId, allIds));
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
  }, [state.snapshot, state.phase, state.fogEvents, myCharacterId, characters, state.characters]);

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

  /** 加入前的选角列表：优先 host 预览下发的角色表；拿不到再退本地存档并提示 */
  const joinCharacterOptions = useMemo(
    () =>
      state.previewCharacters ??
      characters.map((c) => ({ id: c.id, name: c.name, epithet: c.tagline || undefined })),
    [state.previewCharacters, characters]
  );

  /** 邀请码输入停顿后预读房间公开快照里的角色表（不加入、不发上行） */
  useEffect(() => {
    if (inRoom) return;
    const code = joinCode.trim();
    if (!code) return;
    const timer = setTimeout(() => {
      void actions.fetchRoomPreview(code);
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinCode, inRoom]);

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

    const directiveId = await actions.sendDirective(text);
    setSentDirectives((prev) =>
      directiveId
        ? prev.map((d) => (d.localId === localId ? { ...d, status: 'delivered' } : d))
        : prev.filter((d) => d.localId !== localId)
    );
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
      maxWidthClass={wide ? 'max-w-3xl' : 'max-w-lg'}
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
            <Button
              variant="primary"
              className="w-full"
              loading={state.busy}
              onClick={() => void actions.startHost(nickname)}
            >
              创建房间并生成邀请码
            </Button>
          </div>

          <div className="flex items-center gap-2 text-[10px] text-fg-subtle">
            <span className="h-px flex-1 bg-line" />
            或者
            <span className="h-px flex-1 bg-line" />
          </div>

          <Field label="我有邀请码，直接加入">
            <Input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder="RM-XXXXXXXX.密钥…"
              className="font-mono"
            />
          </Field>
          <Field
            label="绑定角色（可选）"
            hint={
              state.previewCharacters
                ? '来自房主下发的角色表；未绑定则只看全场公开消息'
                : '还没拿到房主的角色表，暂用本地存档角色；加入后可由房主改派'
            }
          >
            <Select value={characterId} onChange={(e) => setCharacterId(e.target.value)}>
              <option value="">不绑定（仅看全场公开消息）</option>
              {joinCharacterOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.epithet ? ` · ${c.epithet}` : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Button
            variant="accent-soft"
            className="w-full"
            loading={state.busy}
            disabled={!joinCode.trim()}
            onClick={() => void actions.joinRoom(joinCode, nickname, characterId || undefined)}
          >
            加入房间
          </Button>

          <p className="text-[10px] leading-relaxed text-fg-subtle">
            中转通道：{relayUrl || '未配置'}
            {activeSession ? ` · 当前存档「${activeSession.title}」` : ''}
          </p>
        </div>
      )}

      {inRoom && (
        <div className="space-y-3">
          {state.phase === 'host' && state.invitationCode && (
            <div className="flex items-center gap-2 rounded-xl border border-accent-line bg-accent-soft/40 px-2.5 py-2">
              <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-fg">
                {state.invitationCode}
              </code>
              <Button size="xs" variant="secondary" icon={copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} onClick={() => void handleCopy()}>
                {copied ? '已复制' : '复制'}
              </Button>
            </div>
          )}

          {showSceneBar && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line bg-inset px-2.5 py-2 text-[11px] text-fg-muted">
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
          )}

          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-fg-muted">
              <span>
                成员（{state.members.length}）
                {state.linkDown && <span className="ml-1 text-danger-fg">· 连接中断</span>}
              </span>
              {state.phase === 'host' && (
                <span className="text-[10px] text-fg-subtle">绿点在线 · 黄点暂离</span>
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
                    <span className="min-w-0 truncate text-[11px] text-fg">{m.name}</span>
                    {m.role === 'player' && (
                      <>
                        <Select
                          value={m.characterId ?? ''}
                          onChange={(e) =>
                            actions.assignMemberCharacter(m.peerId, e.target.value || undefined)
                          }
                          className="ml-auto w-32 shrink-0 text-[11px]"
                        >
                          <option value="">未分配角色</option>
                          {state.characters.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </Select>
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
                <span className="text-[10px] text-fg-subtle">seq {state.snapshot?.seq ?? 0}</span>
                <button
                  type="button"
                  onClick={() => setWide((v) => !v)}
                  title={wide ? '切回标准宽度' : '切到宽屏视图'}
                  aria-label={wide ? '切回标准宽度' : '切到宽屏视图'}
                  className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-hover hover:text-fg cursor-pointer"
                >
                  {wide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                </button>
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
              <div className="mb-1.5 text-[11px] text-fg-muted">
                我的指令（发出后进入 DM 的输入框，由 DM 决定怎么跑）
              </div>
              <Textarea
                rows={2}
                value={directiveText}
                onChange={(e) => setDirectiveText(e.target.value)}
                onKeyDown={handleDirectiveKeyDown}
                placeholder="想做什么？例如：我检定侦查，看看四周有没有埋伏（Enter 发送，Shift+Enter 换行）"
                maxLength={500}
              />
              <Button
                variant="primary"
                className="mt-1.5 w-full"
                icon={<Send className="h-3.5 w-3.5" />}
                disabled={!directiveText.trim() || cooling}
                onClick={() => void handleSendDirective()}
              >
                {cooling ? '稍等片刻…' : '发送给 DM'}
              </Button>
              {sentDirectives.length > 0 && (
                <div className="mt-1.5 space-y-1">
                  {sentDirectives.slice(-6).map((d) => {
                    const streamed = d.status === 'delivered' && latestTurnAt > 0 && d.at <= latestTurnAt;
                    const tone = streamed ? 'success' : d.status === 'delivered' ? 'warn' : 'neutral';
                    return (
                      <div key={d.localId} className="flex items-center gap-1.5 text-[10px]">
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
              )}
            </div>
          )}
          {state.phase === 'host' && state.directives.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-fg-muted">
                <span className="inline-flex items-center gap-1">
                  <Inbox className="h-3 w-3" />
                  待认领指令（{state.directives.length}）
                </span>
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => actions.claimDirective('', 'merge')}
                >
                  全部合并填入输入框
                </Button>
              </div>
              <div className="space-y-1.5">
                {state.directives.map((d) => (
                  <div
                    key={d.directiveId}
                    className="rounded-lg border border-accent-line bg-accent-soft/40 px-2.5 py-2"
                  >
                    <div className="mb-0.5 text-[10px] text-fg-subtle">{d.authorName} 的指令</div>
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
            <p className="text-[10px] leading-relaxed text-fg-subtle">
              玩家的指令会先进入上方收件箱，认领后填进你的输入框待编辑；本地回合结束与世界账本变化会自动同步给所有人。
            </p>
          )}
        </div>
      )}

      {inRoom && (
        <p className="text-center text-[10px] leading-relaxed text-fg-subtle/80">
          收起面板（点 X / 面板外）房间仍保持在线；只有点下方按钮才会结束。
        </p>
      )}
    </Modal>
  );
}
