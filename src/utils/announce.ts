export const ANNOUNCE_EVENT = 'starlore-announce';
const DEDUPE_MS = 300;

let lastMessage = '';
let lastTime = 0;

/**
 * 向读屏软件发起一次 polite 状态播报（300ms 内相同文案去重）。
 */
export function announce(message: string): void {
  const text = message.trim();
  if (!text || typeof window === 'undefined') return;
  const now = Date.now();
  if (text === lastMessage && now - lastTime < DEDUPE_MS) return;
  lastMessage = text;
  lastTime = now;
  window.dispatchEvent(new CustomEvent<string>(ANNOUNCE_EVENT, { detail: text }));
}
