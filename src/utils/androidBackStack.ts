/**
 * Android 系统返回键协调栈（优先级 + LIFO）。
 *
 * 原生按下返回键 → WebView 调用 window.__starloreOnBackPress()：
 * - 有浮层可关（子菜单/键盘 → 顶层弹窗 → 左右抽屉）时关闭最上层并返回 true，消费返回键；
 * - 栈为空返回 false，原生才走「2 秒内再按一次退出星语剧场」。
 */
export type BackCloseHandler = () => void;

/** 左右抽屉（存档列表 / 本场档案） */
export const BACK_PRIORITY_DRAWER = 0;
/** 顶层弹窗（设置 / AI 管家 / 上下文透视 / 同步 / 剧情树等） */
export const BACK_PRIORITY_MODAL = 1;
/** 子菜单 / 弹出 popover / 查找栏 / 大图预览等最轻一层的浮层 */
export const BACK_PRIORITY_SUBMENU = 2;

interface BackEntry {
  handler: BackCloseHandler;
  priority: number;
  seq: number;
}

const entries: BackEntry[] = [];
let nextSeq = 1;

/** 注册关闭回调，返回注销函数；同优先级内后注册的先关闭（LIFO） */
export function registerBackHandler(
  handler: BackCloseHandler,
  priority: number = BACK_PRIORITY_MODAL
): () => void {
  const entry: BackEntry = { handler, priority, seq: nextSeq++ };
  entries.push(entry);
  return () => {
    const index = entries.indexOf(entry);
    if (index >= 0) entries.splice(index, 1);
  };
}

/** 处理一次返回键：命中最高优先级中最后注册的一项并关闭，返回是否消费 */
export function handleAndroidBackPress(): boolean {
  if (entries.length === 0) return false;
  let best = 0;
  for (let i = 1; i < entries.length; i += 1) {
    const cur = entries[i];
    const top = entries[best];
    if (
      cur.priority > top.priority ||
      (cur.priority === top.priority && cur.seq > top.seq)
    ) {
      best = i;
    }
  }
  const [entry] = entries.splice(best, 1);
  entry.handler();
  return true;
}

/** 仅用于测试 / 热重载清理 */
export function clearBackHandlers(): void {
  entries.length = 0;
}

declare global {
  interface Window {
    __starloreOnBackPress?: () => boolean;
  }
}

if (typeof window !== 'undefined') {
  window.__starloreOnBackPress = handleAndroidBackPress;
}