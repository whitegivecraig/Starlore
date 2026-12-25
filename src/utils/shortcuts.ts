export type ShortcutId =
  | 'open-workbench'
  | 'find-in-chat'
  | 'show-shortcuts'
  | 'font-increase'
  | 'font-decrease'
  | 'escape';

export type ShortcutPlatform = 'mac' | 'other';

export interface ShortcutMatchContext {
  platform: ShortcutPlatform;
  /** 焦点是否位于输入框 / textarea / contenteditable */
  editable: boolean;
  /** 当前是否有模态弹窗打开 */
  modalOpen: boolean;
  /** 输入法组合输入中（isComposing） */
  composing?: boolean;
}

export interface ShortcutDef {
  id: ShortcutId;
  /** 展示用按键名（mac 会自动转 ⌘ / ⌥） */
  keys: { mac: string[]; other: string[] };
  label: string;
  group: string;
}

export const SHORTCUT_DEFS: readonly ShortcutDef[] = [
  {
    id: 'open-workbench',
    keys: { mac: ['⌘', 'K'], other: ['Ctrl', 'K'] },
    label: '打开 / 关闭 AI 管家',
    group: '导航与检索',
  },
  {
    id: 'find-in-chat',
    keys: { mac: ['⌘', 'F'], other: ['Ctrl', 'F'] },
    label: '在当前存档中查找聊天记录',
    group: '导航与检索',
  },
  {
    id: 'show-shortcuts',
    keys: { mac: ['?'], other: ['?'] },
    label: '打开快捷键速查表',
    group: '导航与检索',
  },
  {
    id: 'font-increase',
    keys: { mac: ['⌥', '+'], other: ['Alt', '+'] },
    label: '放大正文字号',
    group: '阅读控制',
  },
  {
    id: 'font-decrease',
    keys: { mac: ['⌥', '−'], other: ['Alt', '−'] },
    label: '缩小正文字号',
    group: '阅读控制',
  },
  {
    id: 'escape',
    keys: { mac: ['Esc'], other: ['Esc'] },
    label: '关闭当前浮层 / 退出查找 / 取消编辑',
    group: '通用',
  },
];

export interface KeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
}

export function detectShortcutPlatform(): ShortcutPlatform {
  if (typeof navigator === 'undefined') return 'other';
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '')
    ? 'mac'
    : 'other';
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined') return false;
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  return target.isContentEditable;
}

/**
 * 统一匹配全局快捷键，严格遵守编辑态 / 弹窗态 / 输入法组合态抑制规则。
 */
export function matchShortcut(e: KeyEventLike, ctx: ShortcutMatchContext): ShortcutId | null {
  if (ctx.composing || e.isComposing) return null;

  const key = e.key;
  const lower = key.toLowerCase();
  const primaryMod = ctx.platform === 'mac' ? Boolean(e.metaKey && !e.ctrlKey) : Boolean(e.ctrlKey && !e.metaKey);

  if (key === 'Escape') return 'escape';

  // 编辑态只放行 Escape（上面已返回）以及 Ctrl/Cmd+K 管家入口？按任务书规范：输入框内只放行 Escape
  if (ctx.editable) return null;

  // 问号速查：Shift+/ 或直接 '?'，不允许携带主修饰键或 Alt
  if ((key === '?' || (key === '/' && e.shiftKey)) && !e.ctrlKey && !e.metaKey && !e.altKey) {
    return 'show-shortcuts';
  }

  // 弹窗打开时只放行 Esc 与 ?
  if (ctx.modalOpen) return null;

  if (primaryMod && !e.altKey && !e.shiftKey) {
    if (lower === 'k') return 'open-workbench';
    if (lower === 'f') return 'find-in-chat';
  }

  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    if (key === '+' || key === '=') return 'font-increase';
    if (key === '-' || key === '_') return 'font-decrease';
  }

  return null;
}

export function formatShortcutKeys(def: ShortcutDef, platform: ShortcutPlatform): string[] {
  return platform === 'mac' ? def.keys.mac : def.keys.other;
}
