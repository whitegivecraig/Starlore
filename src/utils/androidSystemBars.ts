/**
 * Android 状态栏 / 导航栏底色与 UI 皮肤同步。
 *
 * 从 index.css 设计令牌读取当前皮肤（深色 / 浅色 / 琥珀羊皮卷 / 樱花 / 自定义）
 * 的真实底色，连同明暗档交给原生 StarloreAndroid.setSystemBarTheme，
 * 避免浅色或羊皮卷皮肤下顶栏与系统状态栏色差割裂。
 */
import { UI_SKIN_CHANGE_EVENT } from './uiSkins.ts';

interface StarloreAndroidSystemBarBridge {
  setSystemBarTheme?: (
    isLight: boolean,
    topColorHex?: string | null,
    navColorHex?: string | null
  ) => void;
  setTheme?: (theme: string) => void;
}

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGB_RE = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/i;

/** 把 CSS 颜色值规整为 #RRGGBB；无法识别（渐变 / 变量引用等）返回 null 走原生默认 */
export function normalizeBarColor(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  const hex = HEX_RE.exec(value);
  if (hex) {
    const h = hex[1];
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    return `#${full.toUpperCase()}`;
  }
  const rgb = RGB_RE.exec(value);
  if (!rgb) return null;
  const parts = [rgb[1], rgb[2], rgb[3]].map((n) =>
    Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, '0')
  );
  return `#${parts.join('').toUpperCase()}`;
}

function readToken(style: CSSStyleDeclaration, name: string): string | null {
  try {
    return normalizeBarColor(style.getPropertyValue(name));
  } catch {
    return null;
  }
}

/** 读取 <html data-theme> 与当前皮肤令牌，调用原生同步状态栏 / 导航栏颜色 */
export function syncAndroidSystemBars(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const bridge = (window as unknown as { StarloreAndroid?: StarloreAndroidSystemBarBridge })
    .StarloreAndroid;
  if (!bridge) return;
  const root = document.documentElement;
  const isLight = root.getAttribute('data-theme') === 'light';
  const style = getComputedStyle(root);
  const topColor = readToken(style, '--bg-raised') ?? readToken(style, '--bg-surface');
  const navColor = readToken(style, '--bg-app') ?? readToken(style, '--bg-surface');
  if (typeof bridge.setSystemBarTheme === 'function') {
    bridge.setSystemBarTheme(isLight, topColor, navColor);
  } else if (typeof bridge.setTheme === 'function') {
    bridge.setTheme(isLight ? 'light' : 'dark');
  }
}

/** 监听皮肤切换事件并立即同步一次，返回取消监听函数 */
export function watchAndroidSystemBars(): () => void {
  if (typeof window === 'undefined') return () => {};
  const onChange = () => syncAndroidSystemBars();
  window.addEventListener(UI_SKIN_CHANGE_EVENT, onChange);
  syncAndroidSystemBars();
  return () => window.removeEventListener(UI_SKIN_CHANGE_EVENT, onChange);
}