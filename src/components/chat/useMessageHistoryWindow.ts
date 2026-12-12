import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ChatMessage } from '../../types/index.ts';
import {
  EARLIER_MESSAGE_PAGE_SIZE,
  RECENT_MESSAGE_LIMIT,
  expandEarlierMessageRange,
  resolveAroundMessageRange,
  resolveRecentMessageRange,
  type ChatMessageRange,
} from '../../utils/chatHistoryView.ts';

/** 当前存档的消息渲染窗口 */
export type ChatHistoryWindow =
  | { mode: 'recent'; limit: number }
  | { mode: 'anchor'; anchorId: string; earlierPages: number };

/** 默认窗口用常量，避免每次渲染都生成新对象导致 memo / effect 反复触发 */
const DEFAULT_HISTORY_WINDOW: ChatHistoryWindow = {
  mode: 'recent',
  limit: RECENT_MESSAGE_LIMIT,
};

interface UseMessageHistoryWindowOptions {
  sessionId: string;
  messages: ChatMessage[];
}

/**
 * 长对话渲染窗口：
 * - recent：只渲染最近 N 条（默认 50），点「显示更早」逐步向前扩；
 * - anchor：从剧情图定位旧消息时，只渲染目标前后各 20 条，不为一条消息挂载全部后续历史。
 *
 * 这里只算窗口，不碰 DOM：滚动补偿由调用方在点击时配合 `holdScrollAnchor` 完成，
 * 避免与 `useChatScroll` 的 `renderKey` 形成循环依赖。
 */
export function useMessageHistoryWindow({
  sessionId,
  messages,
}: UseMessageHistoryWindowOptions) {
  const [historyViews, setHistoryViews] = useState<Record<string, ChatHistoryWindow>>({});
  const historyView: ChatHistoryWindow = historyViews[sessionId] ?? DEFAULT_HISTORY_WINDOW;

  const messageRange = useMemo<ChatMessageRange>(() => {
    const total = messages.length;
    if (historyView.mode === 'anchor') {
      const index = messages.findIndex((m) => m.id === historyView.anchorId);
      const around = index >= 0 ? resolveAroundMessageRange(total, index) : null;
      if (around) {
        return historyView.earlierPages > 0
          ? expandEarlierMessageRange(around, historyView.earlierPages * EARLIER_MESSAGE_PAGE_SIZE)
          : around;
      }
    }
    const limit = historyView.mode === 'recent' ? historyView.limit : RECENT_MESSAGE_LIMIT;
    return resolveRecentMessageRange(total, limit);
  }, [messages, historyView]);

  const renderKey = `${messageRange.start}:${messageRange.end}`;

  const resetHistoryView = useCallback(() => {
    setHistoryViews((prev) => {
      const current = prev[sessionId];
      if (!current) return prev;
      if (current.mode === 'recent' && current.limit <= RECENT_MESSAGE_LIMIT) return prev;
      return { ...prev, [sessionId]: { mode: 'recent', limit: RECENT_MESSAGE_LIMIT } };
    });
  }, [sessionId]);

  /** 向前加载一页历史（调用前请先 `holdScrollAnchor()`，让眼前消息不跳动） */
  const loadEarlierMessages = useCallback(() => {
    setHistoryViews((prev) => {
      const current: ChatHistoryWindow =
        prev[sessionId] ?? { mode: 'recent', limit: RECENT_MESSAGE_LIMIT };
      if (current.mode === 'anchor') {
        return {
          ...prev,
          [sessionId]: { ...current, earlierPages: current.earlierPages + 1 },
        };
      }
      return {
        ...prev,
        [sessionId]: { mode: 'recent', limit: current.limit + EARLIER_MESSAGE_PAGE_SIZE },
      };
    });
  }, [sessionId]);

  /** 从剧情图定位到某条旧消息：只渲染它附近，避免为一条消息挂载整段后续历史 */
  const jumpToMessage = useCallback(
    (messageId: string) => {
      if (!messages.some((m) => m.id === messageId)) return;
      setHistoryViews((prev) => ({
        ...prev,
        [sessionId]: { mode: 'anchor', anchorId: messageId, earlierPages: 0 },
      }));
    },
    [sessionId, messages]
  );

  const returnToLatest = useCallback(() => {
    setHistoryViews((prev) => ({
      ...prev,
      [sessionId]: { mode: 'recent', limit: RECENT_MESSAGE_LIMIT },
    }));
  }, [sessionId]);

  return {
    historyView,
    messageRange,
    renderKey,
    resetHistoryView,
    loadEarlierMessages,
    jumpToMessage,
    returnToLatest,
  };
}

/** 定位窗口渲染完成后滚到目标；连滚两次，兼容屏幕外消息首次渲染尺寸与预估高度不同 */
export function useAnchorScrollEffect(
  historyView: ChatHistoryWindow,
  scrollRef: React.RefObject<HTMLElement | null>
): void {
  useEffect(() => {
    if (historyView.mode !== 'anchor') return;
    const anchorId = historyView.anchorId;
    let second = 0;
    const first = requestAnimationFrame(() => {
      const el = scrollRef.current?.querySelector(`[data-msg-id="${anchorId}"]`);
      el?.scrollIntoView({ block: 'center' });
      second = requestAnimationFrame(() => {
        el?.scrollIntoView({ block: 'center' });
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [historyView, scrollRef]);
}
