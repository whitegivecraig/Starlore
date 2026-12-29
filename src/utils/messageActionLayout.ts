import type { MessageActionId } from './messageActionBar.ts';

export interface SplitActionBarResult {
  primary: MessageActionId[];
  overflow: MessageActionId[];
}

export interface SplitActionBarOptions {
  /** 窄屏 / 触屏模式：主区最多保留 3 个 */
  compact?: boolean;
  /** 自定义主区上限（不传时 compact=3，桌面=5） */
  maxPrimary?: number;
}

/**
 * 将用户可见的操作条动作分层为「主操作 + 更多菜单」。
 *
 * 规则：
 * - 保持用户自定义顺序；
 * - 危险操作（delete）永远不进入主区，只在「更多」里出现，降低误触；
 * - 隐藏项早已在 resolveVisibleActions 中剔除，这里不会重新暴露。
 */
export function splitActionBar(
  visibleIds: readonly MessageActionId[],
  opts: SplitActionBarOptions = {}
): SplitActionBarResult {
  const maxPrimary = Math.max(0, opts.maxPrimary ?? (opts.compact ? 3 : 5));
  const primary: MessageActionId[] = [];
  const overflow: MessageActionId[] = [];

  for (const id of visibleIds) {
    if (id === 'delete') {
      overflow.push(id);
      continue;
    }
    if (primary.length < maxPrimary) {
      primary.push(id);
    } else {
      overflow.push(id);
    }
  }

  return { primary, overflow };
}

/** 窄屏常驻操作的优先顺序：继续写 / 接话最常用，其次复制 / 编辑（玩家消息没有前两者） */
export const COMPACT_PRIMARY_PRIORITY: readonly MessageActionId[] = [
  'continue',
  'replySuggest',
  'copy',
  'edit',
];

/** 窄屏默认常驻上限：2 个主操作 + 1 个「更多」= 一行 3 个按钮 */
export const COMPACT_MAX_PRIMARY = 2;

export interface SplitCompactActionBarOptions {
  /** 窄屏主区上限，默认 2 */
  maxPrimary?: number;
}

/**
 * 窄屏精简操作条：按「最常用优先」挑出最多 maxPrimary 个动作常驻，
 * 其余全部收进底部 Action Sheet（「更多」）；delete 永远不进主区。
 * 没有命中优先项时按用户自定义顺序回退补齐，保证操作条不会凭空消失。
 */
export function splitCompactActionBar(
  visibleIds: readonly MessageActionId[],
  opts: SplitCompactActionBarOptions = {}
): SplitActionBarResult {
  const maxPrimary = Math.max(0, opts.maxPrimary ?? COMPACT_MAX_PRIMARY);
  const picked: MessageActionId[] = [];

  for (const id of COMPACT_PRIMARY_PRIORITY) {
    if (picked.length >= maxPrimary) break;
    if (id !== 'delete' && visibleIds.includes(id) && !picked.includes(id)) picked.push(id);
  }
  if (picked.length < maxPrimary) {
    for (const id of visibleIds) {
      if (picked.length >= maxPrimary) break;
      if (id === 'delete' || picked.includes(id)) continue;
      picked.push(id);
    }
  }

  return {
    primary: picked,
    overflow: visibleIds.filter((id) => !picked.includes(id)),
  };
}
