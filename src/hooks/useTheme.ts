import { useCallback, useEffect, useState } from 'react';
import { writeUiPref } from '../utils/uiPrefs.ts';

export type Theme = 'dark' | 'light';

const STORAGE_KEY = 'starlore.theme';

const readTheme = (): Theme => {
  if (typeof document === 'undefined') return 'dark';
  const attr = document.documentElement.getAttribute('data-theme');
  return attr === 'light' ? 'light' : 'dark';
};

/**
 * 主题只改 <html data-theme>，颜色全靠 index.css 里的令牌跟着换。
 * 首屏由 index.html 里的内联脚本先落定，避免刷新时闪一下白。
 */
export const useTheme = () => {
  const [theme, setThemeState] = useState<Theme>(readTheme);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'light' ? '#ffffff' : '#141724');
    }
    const bridge = (window as { StarloreAndroid?: { setTheme?: (t: string) => void } }).StarloreAndroid;
    bridge?.setTheme?.(theme);
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    writeUiPref(STORAGE_KEY, next);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(readTheme() === 'light' ? 'dark' : 'light');
  }, [setTheme]);

  return { theme, setTheme, toggleTheme };
};
