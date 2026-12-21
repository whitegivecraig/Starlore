import { loadReadingPrefs, saveReadingPrefs, stepReadingFontSize } from '../utils/readingPrefs.ts';

const isEditable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);

/**
 * 全局快捷键：Alt + = / Alt + - 调正文字号（与设置页 A− / A+ 等价）。
 * 输入框、下拉框与输入法组合期间不拦截，避免影响打字与符号输入。
 * 返回解绑函数；由 App 按需动态加载，避免把这段逻辑放进首屏入口包。
 */
export function installReadingShortcuts(): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.isComposing || isEditable(e.target)) return;
    const delta = e.key === '=' || e.key === '+' ? 1 : e.key === '-' || e.key === '_' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const current = loadReadingPrefs();
    saveReadingPrefs({ ...current, fontSize: stepReadingFontSize(current.fontSize, delta) });
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}