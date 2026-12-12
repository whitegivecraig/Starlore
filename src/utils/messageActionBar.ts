/**
 * 消息操作条偏好：显隐 + 顺序。
 *
 * 纯函数集中在这里，设置面板与消息气泡共用同一套解析规则，
 * 存档里被外部工具写坏的字段也只在 `normalizeActionPrefs` 一处收敛。
 */

export type MessageActionId =
  | 'swipe'
  | 'regenerate'
  | 'continue'
  | 'replySuggest'
  | 'speak'
  | 'image'
  | 'visibility'
  | 'edit'
  | 'copy'
  | 'branch'
  | 'delete';

export interface ActionBarItemMeta {
  id: MessageActionId;
  label: string;
  hint: string;
}

/** 默认顺序 = 旧版硬编码顺序（继续写与接话插在重新生成后面） */
export const ACTION_BAR_ITEMS: ActionBarItemMeta[] = [
  { id: 'swipe', label: '版本切换', hint: '重新生成出多个版本时出现的左右翻页' },
  { id: 'regenerate', label: '重新生成', hint: '换一种说法重写这条回复' },
  { id: 'continue', label: '继续写', hint: '从断点接着写，不重复已写内容' },
  { id: 'replySuggest', label: '接话选项', hint: '让 AI 先给几条玩家视角的候选台词 / 行动' },
  { id: 'speak', label: '朗读', hint: '用角色音色读出来' },
  { id: 'image', label: '配图', hint: '为这段剧情生成插图' },
  { id: 'visibility', label: '知情范围', hint: '这条消息只让部分角色知道' },
  { id: 'edit', label: '编辑', hint: '就地修改这条消息的正文' },
  { id: 'copy', label: '复制', hint: '复制正文到剪贴板' },
  { id: 'branch', label: '分叉', hint: '从这里开一条新的剧情线' },
  { id: 'delete', label: '删除', hint: '删除这条消息（可撤销）' },
];

export const DEFAULT_ACTION_ORDER: MessageActionId[] = ACTION_BAR_ITEMS.map((item) => item.id);

export interface ActionBarPrefs {
  /** 完整顺序：未知 id 会被丢弃，缺失的 id 自动补回末尾 */
  order: MessageActionId[];
  /** 勾掉不显示的按钮 */
  hidden: MessageActionId[];
}

const KNOWN_ACTIONS = new Set<string>(DEFAULT_ACTION_ORDER);

function isActionId(value: unknown): value is MessageActionId {
  return typeof value === 'string' && KNOWN_ACTIONS.has(value);
}

/** 脏数据 / 旧存档缺字段 → 默认顺序；未知 id 丢弃，重复项只保留第一次 */
export function normalizeActionPrefs(raw: unknown): ActionBarPrefs {
  const rec =
    raw && typeof raw === 'object' ? (raw as { order?: unknown; hidden?: unknown }) : {};

  const seen = new Set<MessageActionId>();
  const order: MessageActionId[] = [];
  if (Array.isArray(rec.order)) {
    for (const id of rec.order) {
      if (isActionId(id) && !seen.has(id)) {
        seen.add(id);
        order.push(id);
      }
    }
  }
  for (const id of DEFAULT_ACTION_ORDER) {
    if (!seen.has(id)) order.push(id);
  }

  const hidden: MessageActionId[] = [];
  if (Array.isArray(rec.hidden)) {
    for (const id of rec.hidden) {
      if (isActionId(id) && !hidden.includes(id)) hidden.push(id);
    }
  }

  return { order, hidden };
}

/** 设置面板与消息气泡共用的最终渲染顺序 */
export function resolveVisibleActions(prefs?: ActionBarPrefs | null): MessageActionId[] {
  const { order, hidden } = normalizeActionPrefs(prefs);
  return hidden.length === 0 ? order : order.filter((id) => !hidden.includes(id));
}

export function toggleActionHidden(
  hidden: MessageActionId[],
  id: MessageActionId
): MessageActionId[] {
  return hidden.includes(id) ? hidden.filter((item) => item !== id) : [...hidden, id];
}

/** 上移 / 下移一位；越界或未知项返回原数组（避免无意义的新引用） */
export function moveActionItem(
  order: MessageActionId[],
  id: MessageActionId,
  delta: -1 | 1
): MessageActionId[] {
  const index = order.indexOf(id);
  if (index === -1) return order;
  const next = index + delta;
  if (next < 0 || next >= order.length) return order;
  const copy = [...order];
  copy[index] = order[next];
  copy[next] = order[index];
  return copy;
}

/** 拖拽排序：把 id 移到 targetIndex（超界自动夹到两端）；位置没变时返回原数组 */
export function moveActionToIndex(
  order: MessageActionId[],
  id: MessageActionId,
  targetIndex: number
): MessageActionId[] {
  const from = order.indexOf(id);
  if (from === -1) return order;
  const to = Math.max(0, Math.min(order.length - 1, Math.trunc(targetIndex)));
  if (to === from) return order;
  const copy = order.filter((item) => item !== id);
  copy.splice(to, 0, id);
  return copy;
}
