/**
 * 每个存档独立的输入框草稿 + 本机草稿保护（v0.7.4 M3）。
 *
 * 原来草稿只放在内存里：刷新、崩溃、切窗口就没了。这里把「内存草稿表 → 节流写
 * `draftStore`（本机 uiPrefs）→ 切存档 / 重启自动读回」收成一个小 hook，ChatView 只管用。
 * 不写进存档状态，也不进同步包。
 */

import { useCallback, useEffect, useState } from 'react';
import { createDraftSaver, loadDraft, type DraftSaver } from '../../utils/draftStore.ts';

export function useDrafts(sessionId: string) {
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    const stored = loadDraft(sessionId);
    return stored ? { [sessionId]: stored } : {};
  });
  const [saver] = useState<DraftSaver>(() => createDraftSaver());
  const [loadedFor, setLoadedFor] = useState(sessionId);

  // 切到别的存档时把它的草稿从本机读回来（渲染期同步一次：内存里已有条目就不动，避免覆盖刚打的字）
  if (loadedFor !== sessionId) {
    setLoadedFor(sessionId);
    if (!(sessionId in drafts)) {
      const stored = loadDraft(sessionId);
      if (stored) setDrafts({ ...drafts, [sessionId]: stored });
    }
  }

  const input = drafts[sessionId] ?? '';

  // 任何来源的草稿变化（手动输入、语音回填、房间指令）都会被节流落盘
  useEffect(() => {
    saver.schedule(sessionId, input);
  }, [saver, sessionId, input]);

  // 关页 / 离开聊天视图前，把还没落盘的草稿写掉
  useEffect(() => {
    const flush = () => saver.flush();
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      saver.flush();
    };
  }, [saver]);

  const setInput = useCallback(
    (value: string) => {
      setDrafts((prev) => (prev[sessionId] === value ? prev : { ...prev, [sessionId]: value }));
    },
    [sessionId]
  );

  return { drafts, setDrafts, input, setInput };
}