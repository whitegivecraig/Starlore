import { useCallback, useEffect, useState } from 'react';

export type EnterKeyMode = 'send' | 'newline';

const STORAGE_KEY = 'starlore.enterKeyMode';
const SYNC_EVENT = 'starlore:enter-key-mode';

const readEnterKeyMode = (): EnterKeyMode => {
  if (typeof window === 'undefined') return 'send';
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'newline' ? 'newline' : 'send';
  } catch {
    return 'send';
  }
};

/**
 * 回车键行为偏好（设备本地存储）：
 * - 'send'（默认）：Enter 发送，Shift+Enter 换行
 * - 'newline'：Enter 换行，Ctrl/Cmd+Enter 或点击发送按钮发送
 */
export const useEnterBehavior = () => {
  const [enterKeyMode, setEnterKeyModeState] = useState<EnterKeyMode>(readEnterKeyMode);

  useEffect(() => {
    const handleSync = (e: Event) => {
      const next = (e as CustomEvent<EnterKeyMode>).detail;
      if (next === 'send' || next === 'newline') {
        setEnterKeyModeState(next);
      }
    };
    const handleStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setEnterKeyModeState(readEnterKeyMode());
      }
    };
    window.addEventListener(SYNC_EVENT, handleSync);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(SYNC_EVENT, handleSync);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const setEnterKeyMode = useCallback((next: EnterKeyMode) => {
    setEnterKeyModeState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略写入失败，当前会话仍生效
    }
    window.dispatchEvent(new CustomEvent<EnterKeyMode>(SYNC_EVENT, { detail: next }));
  }, []);

  return { enterKeyMode, setEnterKeyMode };
};
