/**
 * 房间动态流中的单条事件：回合正文 / 指令 / 掷骰 / 节拍 / 世界变化。
 * 着色、时间格式化与节拍图标都内聚在这里，面板与沉浸阅读视图共用。
 */

import React from 'react';
import { BookOpen } from 'lucide-react';
import { Badge } from '../ui/index.ts';
import {
  normalizeDirectiveMode,
  type RoomBeatEvent,
  type RoomEvent,
  type RoomTurnEndEvent,
  type RoomWorldPatchEvent,
} from '../../utils/roomProtocol.ts';
import { BEAT_ICON, BEAT_LABEL } from './roomBeats.ts';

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

export function RoomEventItem({ event }: { event: RoomEvent }): React.ReactElement {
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
