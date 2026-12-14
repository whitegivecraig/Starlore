/**
 * 房主 / 玩家两条面板共用的大厅与动态流展示件：
 * - SceneStrip：世界账本状态条（时间 / 地点 / 天气 / 在场 / 节拍）
 * - RoomLobbyCard：跑团大厅（剧本信息、角色认领、开局 / 准备）
 * - RoomEventFeed：房间动态流（宽屏切换、沉浸阅读入口）
 */

import React from 'react';
import {
  BookOpen,
  Clock,
  CloudSun,
  MapPin,
  Maximize2,
  Minimize2,
  Play,
  UserCheck,
  Users,
} from 'lucide-react';
import { Badge, Button } from '../ui/index.ts';
import type {
  RoomBeatEvent,
  RoomEvent,
  RoomPlayableRole,
  RoomWorldIntro,
} from '../../utils/roomProtocol.ts';
import { RoomEventItem } from './RoomEventItem.tsx';
import { BEAT_LABEL } from './roomBeats.ts';
import { RULESET_LABEL } from './roomLabels.ts';

export function SceneStrip({
  timeLabel,
  location,
  weather,
  presentNames,
  beat,
}: {
  timeLabel?: string;
  location?: string;
  weather?: string;
  presentNames: string[];
  beat?: RoomBeatEvent['beat'];
}): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-muted">
      {timeLabel && (
        <span className="inline-flex items-center gap-1">
          <Clock className="h-3 w-3 shrink-0 text-fg-subtle" />
          {timeLabel}
        </span>
      )}
      {location && (
        <span className="inline-flex items-center gap-1">
          <MapPin className="h-3 w-3 shrink-0 text-fg-subtle" />
          {location}
        </span>
      )}
      {weather && (
        <span className="inline-flex items-center gap-1">
          <CloudSun className="h-3 w-3 shrink-0 text-fg-subtle" />
          {weather}
        </span>
      )}
      {presentNames.length > 0 && (
        <span className="inline-flex min-w-0 items-center gap-1">
          <Users className="h-3 w-3 shrink-0 text-fg-subtle" />
          <span className="truncate">在场：{presentNames.join('、')}</span>
        </span>
      )}
      {beat && <Badge tone="cast">{BEAT_LABEL[beat]}</Badge>}
    </div>
  );
}

export function RoomLobbyCard({
  worldIntro,
  fallbackTitle,
  phase,
  myPeerId,
  ready,
  playableRoles,
  memberNameOf,
  onClaimRole,
  onStartPlaying,
  onToggleReady,
}: {
  worldIntro?: RoomWorldIntro;
  /** 快照没有世界观简介时用于标题兜底（所选存档名） */
  fallbackTitle: string;
  phase: 'host' | 'guest';
  myPeerId: string | null;
  ready: boolean;
  playableRoles: RoomPlayableRole[];
  memberNameOf: (peerId?: string) => string | undefined;
  onClaimRole: (roleId: string | null) => void;
  onStartPlaying: () => void;
  onToggleReady: () => void;
}): React.ReactElement {
  return (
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
          {worldIntro?.title || fallbackTitle || '未命名剧本'}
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
              const mine = phase === 'guest' && role.claimedByPeerId === myPeerId;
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
                  {phase === 'guest' && (
                    <Button
                      size="xs"
                      variant={mine ? 'secondary' : 'accent-soft'}
                      disabled={!mine && !!claimedBy}
                      onClick={() => onClaimRole(mine ? null : role.id)}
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
        {phase === 'host' ? (
          <Button variant="primary" icon={<Play className="h-3.5 w-3.5" />} onClick={onStartPlaying}>
            开始跑团
          </Button>
        ) : (
          <Button
            variant={ready ? 'accent-soft' : 'secondary'}
            icon={<UserCheck className="h-3.5 w-3.5" />}
            onClick={() => void onToggleReady()}
          >
            {ready ? '已准备 · 点击取消' : '我准备好了'}
          </Button>
        )}
        <span className="text-[11px] leading-relaxed text-fg-subtle">
          大厅阶段可自由认领 / 改选 / 放弃；开局后认领冻结，角色只能由 DM 改派。
          {phase === 'host' &&
            ' 踢人只拦当次会话凭证：对方换浏览器会话、甚至同一浏览器重新加入都能再进房（无账号体系，无法根治）。需要彻底清场时请直接重建房间。'}
        </span>
      </div>
    </div>
  );
}

export function RoomEventFeed({
  events,
  seq,
  wide,
  showReader,
  emptyText,
  onToggleWide,
  onOpenReader,
}: {
  events: RoomEvent[];
  seq: number;
  wide: boolean;
  /** 是否显示「沉浸阅读」入口（仅 guest） */
  showReader: boolean;
  emptyText: string;
  onToggleWide: () => void;
  onOpenReader: () => void;
}): React.ReactElement {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-[11px] text-fg-muted">
        <span>房间动态</span>
        <span className="flex items-center gap-2">
          <span className="text-[11px] text-fg-subtle">seq {seq}</span>
          <button
            type="button"
            onClick={onToggleWide}
            title={wide ? '切回标准宽度' : '切到宽屏视图'}
            aria-label={wide ? '切回标准宽度' : '切到宽屏视图'}
            className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-hover hover:text-fg cursor-pointer"
          >
            {wide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          {showReader && (
            <button
              type="button"
              onClick={onOpenReader}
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
        {events.length === 0 && (
          <p className="rounded-lg border border-dashed border-line px-2.5 py-3 text-center text-[11px] text-fg-subtle">
            {emptyText}
          </p>
        )}
        {events.map((event, index) => (
          <RoomEventItem key={`${event.kind}-${index}`} event={event} />
        ))}
      </div>
    </div>
  );
}
