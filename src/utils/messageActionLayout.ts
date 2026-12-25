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
