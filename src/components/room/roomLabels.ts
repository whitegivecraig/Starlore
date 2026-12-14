/**
 * 房间相关展示文案常量（与组件分离，避免 Fast Refresh 告警）。
 */

import type { RoomRuleset } from '../../utils/roomProtocol.ts';

export const RULESET_LABEL: Record<RoomRuleset, string> = {
  free: '自由发挥',
  coc: 'COC 克苏鲁',
  dnd: 'DND 龙与地下城',
};
