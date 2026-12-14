/**
 * 导演节拍的展示常量与动态流排序键（与组件分离，避免 Fast Refresh 告警）。
 */

import type { ComponentType } from 'react';
import { Coffee, Flame, Swords, Wind } from 'lucide-react';
import type { RoomBeatEvent, RoomEvent } from '../../utils/roomProtocol.ts';

export const BEAT_LABEL: Record<RoomBeatEvent['beat'], string> = {
  daily: '日常',
  foreshadow: '伏笔',
  conflict: '冲突',
  climax: '高潮',
};

type BeatIconComponent = ComponentType<{ className?: string }>;

export const BEAT_ICON: Record<RoomBeatEvent['beat'], BeatIconComponent> = {
  daily: Coffee,
  foreshadow: Wind,
  conflict: Swords,
  climax: Flame,
};

/**
 * 动态流排序键：公开事件与迷雾私密事件按时间戳交织还原真实顺序。
 * 老事件缺时间戳时排最前（新事件都会带 at，见 relayHost 各 append 处）。
 */
export function roomEventSortKey(event: RoomEvent): number {
  switch (event.kind) {
    case 'turnEnd':
      return event.at ?? 0;
    case 'directive':
      return event.at;
    default:
      return event.at ?? 0;
  }
}
