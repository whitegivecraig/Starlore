/**
 * DM（房主）面板：邀请码条 + 大厅 + 场景条 + 成员管理表 + 导演节拍 +
 * 房间动态 + 待认领指令收件箱 + 脚注。
 */

import React from 'react';
import { ArrowRightLeft, Check, Copy, Crown, Inbox, Link2, UserX, Users } from 'lucide-react';
import { Button, Select } from '../ui/index.ts';
import type {
  RoomBeatEvent,
  RoomEvent,
  RoomPhase,
  RoomPlayableRole,
  RoomWorldIntro,
} from '../../utils/roomProtocol.ts';
import type { RoomChannelActions, RoomChannelState } from '../../hooks/useRoomChannel.ts';
import { BEAT_ICON, BEAT_LABEL } from './roomBeats.ts';
import { RoomEventFeed, RoomLobbyCard } from './RoomShared.tsx';

export function RoomHostPanel({
  state,
  actions,
  relayUrl,
  usingDefaultRelay,
  copied,
  copiedLink,
  isNativeApp,
  onCopy,
  onCopyLink,
  visibleEvents,
  currentBeat,
  roomPhase,
  worldIntro,
  fallbackTitle,
  playableRoles,
  memberNameOf,
  actionProgress,
  sceneStrip,
  showSceneBar,
  wide,
  onToggleWide,
}: {
  state: RoomChannelState;
  actions: RoomChannelActions;
  relayUrl: string;
  usingDefaultRelay: boolean;
  copied: boolean;
  copiedLink: boolean;
  isNativeApp: boolean;
  onCopy: () => void;
  onCopyLink: () => void;
  visibleEvents: RoomEvent[];
  currentBeat?: RoomBeatEvent['beat'];
  roomPhase: RoomPhase;
  worldIntro?: RoomWorldIntro;
  fallbackTitle: string;
  playableRoles: RoomPlayableRole[];
  memberNameOf: (peerId?: string) => string | undefined;
  actionProgress: { done: string[]; waiting: string[] } | null;
  sceneStrip: React.ReactNode;
  showSceneBar: boolean;
  wide: boolean;
  onToggleWide: () => void;
}): React.ReactElement {
  return (
    <div className="space-y-3">
      {state.invitationCode && (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-accent-line bg-accent-soft/40 px-2.5 py-2">
            <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-fg">
              {state.invitationCode}
            </code>
            <Button size="xs" variant="secondary" icon={copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} onClick={() => void onCopy()}>
              {copied ? '已复制' : '复制邀请码'}
            </Button>
            <Button size="xs" variant="accent-soft" icon={copiedLink ? <Check className="h-3 w-3" /> : <Link2 className="h-3 w-3" />} onClick={() => void onCopyLink()}>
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
        <RoomLobbyCard
          worldIntro={worldIntro}
          fallbackTitle={fallbackTitle}
          phase="host"
          myPeerId={state.myPeerId}
          ready={false}
          playableRoles={playableRoles}
          memberNameOf={memberNameOf}
          onClaimRole={() => undefined}
          onStartPlaying={() => actions.setRoomPhase('playing')}
          onToggleReady={() => undefined}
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
          <span className="text-[11px] text-fg-subtle">绿点在线 · 黄点暂离</span>
        </div>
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
      </div>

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

      <RoomEventFeed
        events={visibleEvents}
        seq={state.snapshot?.seq ?? 0}
        wide={wide}
        showReader={false}
        emptyText="还没有动静：DM 跑一轮，或玩家发一条指令。"
        onToggleWide={onToggleWide}
        onOpenReader={() => undefined}
      />

      {state.directives.length > 0 || roomPhase === 'playing' ? (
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
      ) : null}

      <p className="text-[11px] leading-relaxed text-fg-subtle">
        玩家的指令会先进入上方收件箱，认领后填进你的输入框待编辑；本地回合结束与世界账本变化会自动同步给所有人。
      </p>
    </div>
  );
}
