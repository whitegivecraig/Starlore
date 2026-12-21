import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_READING_PREFS,
  READING_PREFS_CHANGE_EVENT,
  loadReadingPrefs,
  normalizeReadingPrefs,
  saveReadingPrefs,
  stepReadingFontSize,
  type ReadingPrefs,
} from '../utils/readingPrefs.ts';
import { applyReadingPrefsToRoot } from '../utils/readingPrefsDom.ts';

function samePrefs(a: ReadingPrefs, b: ReadingPrefs): boolean {
  return (
    a.fontSize === b.fontSize &&
    a.lineHeight === b.lineHeight &&
    a.readingWidth === b.readingWidth &&
    a.fontFamily === b.fontFamily
  );
}

export interface UseReadingPrefsResult {
  prefs: ReadingPrefs;
  updatePrefs: (patch: Partial<ReadingPrefs>) => void;
  stepFontSize: (delta: number) => void;
  resetPrefs: () => void;
}

/**
 * 正文阅读偏好：读 localStorage 初始化、写入 <html> CSS 变量、监听跨组件 / 跨标签页变更。
 * 顶栏快捷行、设置面板与快捷键修改的是同一份 pref，任意一处修改其它处即时同步。
 */
export function useReadingPrefs(): UseReadingPrefsResult {
  const [prefs, setPrefs] = useState<ReadingPrefs>(() => loadReadingPrefs());
  const prefsRef = useRef(prefs);
  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);

  useEffect(() => {
    applyReadingPrefsToRoot(prefs);
  }, [prefs]);

  useEffect(() => {
    const sync = () => {
      const next = loadReadingPrefs();
      if (samePrefs(prefsRef.current, next)) return;
      prefsRef.current = next;
      applyReadingPrefsToRoot(next);
      setPrefs(next);
    };
    window.addEventListener(READING_PREFS_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(READING_PREFS_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const commit = useCallback((next: ReadingPrefs) => {
    const normalized = normalizeReadingPrefs(next);
    if (samePrefs(prefsRef.current, normalized)) return;
    prefsRef.current = normalized;
    applyReadingPrefsToRoot(normalized);
    setPrefs(normalized);
    saveReadingPrefs(normalized);
  }, []);

  const updatePrefs = useCallback(
    (patch: Partial<ReadingPrefs>) => {
      commit({ ...prefsRef.current, ...patch });
    },
    [commit]
  );

  const stepFontSize = useCallback(
    (delta: number) => {
      const size = stepReadingFontSize(prefsRef.current.fontSize, delta);
      commit({ ...prefsRef.current, fontSize: size });
    },
    [commit]
  );

  const resetPrefs = useCallback(() => commit(DEFAULT_READING_PREFS), [commit]);

  return { prefs, updatePrefs, stepFontSize, resetPrefs };
}