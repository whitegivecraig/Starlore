/**
 * 手机端扩展状态胶囊 → 本场档案定位焦点的共享状态。
 *
 * 单独抽成 hook，让 ChatView 只负责透传：点击胶囊时先记下要定位的 ext_ctx 键，
 * 档案尚未打开则顺便打开；抽屉完成滚动定位后回调清空，避免下次打开重复跳动。
 */
import { useCallback, useState } from 'react';

export function useArchiveExtCtxFocus(archiveOpen: boolean, toggleArchive: () => void) {
  const [extCtxFocusKey, setExtCtxFocusKey] = useState<string | null>(null);
  const clearExtCtxFocus = useCallback(() => setExtCtxFocusKey(null), []);
  const openExtCtx = useCallback(
    (key: string) => {
      setExtCtxFocusKey(key);
      if (!archiveOpen) toggleArchive();
    },
    [archiveOpen, toggleArchive]
  );
  return { extCtxFocusKey, openExtCtx, clearExtCtxFocus };
}