import { readingPrefsToCssVars, type ReadingPrefs } from './readingPrefs.ts';

/**
 * 把阅读偏好写入 <html> 的 CSS 变量。只影响消费 --reading-* 变量的元素
 * （.bubble 与消息正文），不改变设置面板、顶栏等界面字号。
 */
export function applyReadingPrefsToRoot(prefs: ReadingPrefs): void {
  if (typeof document === 'undefined') return;
  const vars = readingPrefsToCssVars(prefs);
  const style = document.documentElement.style;
  for (const [name, value] of Object.entries(vars)) {
    style.setProperty(name, value);
  }
}