/**
 * 玩家（guest）面板：大厅认领 + 成员徽标 + 房间动态 + 指令 / 掷骰输入区，
 * 以及本地独占的「沉浸阅读」全屏视图（状态与节流计时器都收在这里）。
 */

import React, { useEffect, useRef, useState } from 'react';
import { Crown, Send, Users, X } from 'lucide-react';
import { Badge, Button, Input, Textarea } from '../ui/index.ts';
import type {
  RoomEvent,
  RoomPhase,
  RoomPlayableRole,
  RoomWorldIntro,
} from '../../utils/roomProtocol.ts';
import type { RoomChannelActions, RoomChannelState } from '../../hooks/useRoomChannel.ts';
import { RoomEventItem } from './RoomEventItem.tsx';
import { RoomEventFeed, RoomLobbyCard } from './RoomShared.tsx';

/** guest 已发出的指令：本地只记到「已送达」，是否进流按最新回合时间戳在渲染期推导 */
interface SentDirective {
  localId: number;
  text: string;
  at: number;
  status: 'sending' | 'delivered';
}

const DIRECTIVE_THROTTLE_MS = 1500;

export function RoomGuestPanel({
  state,
  actions,
  myCharacterId,
  characterName,
  visibleEvents,
  latestTurnAt,
  roomPhase,
  worldIntro,
  fallbackTitle,
  playableRoles,
  memberNameOf,
  sceneStrip,
  showSceneBar,
  wide,
  onToggleWide,
}: {
  state: RoomChannelState;
  actions: RoomChannelActions;
  /** guest 的角色以 host 成员表下发的绑定为准（房主可改派）；未绑定时为 undefined */
  myCharacterId?: string;
  characterName: (id?: string) => string | undefined;
  visibleEvents: RoomEvent[];
  /** 动态流里最新回合的时间戳：指令已送达且不晚于它即视为「已进入动态流」 */
  latestTurnAt: number;
  roomPhase: RoomPhase;
  worldIntro?: RoomWorldIntro;
  fallbackTitle: string;
  playableRoles: RoomPlayableRole[];
  memberNameOf: (peerId?: string) => string | undefined;
  sceneStrip: React.ReactNode;
  showSceneBar: boolean;
  wide: boolean;
  onToggleWide: () => void;
}): React.ReactElement {
  const [ready, setReady] = useState(false);
  const [directiveText, setDirectiveText] = useState('');
  const [directiveMode, setDirectiveMode] = useState<'ic' | 'ooc'>('ic');
  const [rollExpr, setRollExpr] = useState('');
  const [secretRoll, setSecretRoll] = useState(false);
  const [rollHint, setRollHint] = useState<string | null>(null);
  const [sentDirectives, setSentDirectives] = useState<SentDirective[]>([]);
  const sentLocalIdRef = useRef(0);
  const lastSentAtRef = useRef(0);
  const coolingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [cooling, setCooling] = useState(false);

  /** 玩家沉浸阅读视图：全屏动态流 + 紧凑输入区（不影响底层房间面板状态） */
  const [readerMode, setReaderMode] = useState(false);
  const readerFeedRef = useRef<HTMLDivElement | null>(null);

  /** 沉浸阅读视图：有新动静自动滚到底部（旧事件在顶部，读剧情不丢上下文） */
  useEffect(() => {
    if (!readerMode) return;
    const el = readerFeedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [readerMode, visibleEvents.length]);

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

  return (
    <>
      <div className="space-y-3">
        {roomPhase === 'lobby' && (
          <RoomLobbyCard
            worldIntro={worldIntro}
            fallbackTitle={fallbackTitle}
            phase="guest"
            myPeerId={state.myPeerId}
            ready={ready}
            playableRoles={playableRoles}
            memberNameOf={memberNameOf}
            onClaimRole={(roleId) => void actions.requestRole(roleId)}
            onStartPlaying={() => undefined}
            onToggleReady={async () => {
              const next = !ready;
              setReady(next);
              await actions.setPlayerReady(next);
            }}
          />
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
          </div>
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
        </div>

        <RoomEventFeed
          events={visibleEvents}
          seq={state.snapshot?.seq ?? 0}
          wide={wide}
          showReader
          emptyText="还没有动静：DM 跑一轮，或玩家发一条指令。"
          onToggleWide={onToggleWide}
          onOpenReader={() => setReaderMode(true)}
        />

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
      </div>

      {readerMode && (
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
    </>
  );
}
