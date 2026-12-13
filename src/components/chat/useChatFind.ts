import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage } from '../../types/index.ts';
import { searchChatMessages, type ChatSearchOutcome } from '../../utils/chatSearch.ts';

interface UseChatFindOptions {
  /** 查找栏是否展开 */
  open: boolean;
  query: string;
  messages: ChatMessage[];
  /** 展示态文本：检索与高亮都基于它，保证「看到的就能搜到」 */
  displayOf: (msg: ChatMessage) => string;
  /** 定位到某条消息（内部会切到 anchor 渲染窗口并滚动居中） */
  jumpToMessage: (messageId: string) => void;
  /** 解除底部吸附，避免定位后被自动跟底拉走 */
  releaseFollow: () => void;
}

/**
 * 当前存档内的消息检索状态机：
 * - 输入即搜（结果跟随展示态文本）；
 * - 打开或换词时游标回到第一条命中并滚过去；
 * - 上一条 / 下一条在命中消息间循环（复用 history window 的 anchor 定位）。
 *
 * 游标只做「下标意图」，实际下标按当前结果集夹取，避免结果收缩后越界。
 */
export function useChatFind({
  open,
  query,
  messages,
  displayOf,
  jumpToMessage,
  releaseFollow,
}: UseChatFindOptions) {
  const normalizedQuery = query.trim();

  const outcome = useMemo<ChatSearchOutcome>(
    () => searchChatMessages(messages, normalizedQuery, { getText: displayOf }),
    [messages, normalizedQuery, displayOf]
  );

  const [wantedIndex, setWantedIndex] = useState(0);

  // 最新的跳转函数放进 ref：滚动定位不随 results 变化重复触发
  const jumpToRef = useRef<(index: number) => void>(() => {});
  useEffect(() => {
    jumpToRef.current = (index: number) => {
      const hit = outcome.hits[index];
      if (!hit) return;
      releaseFollow();
      jumpToMessage(hit.message.id);
    };
  });

  // 打开 / 换词：游标归零（React 官方支持的「props 变化时调整 state」渲染期写法），
  // 随后由下面的 effect 滚到第一条命中。
  const autoKey = open && normalizedQuery ? normalizedQuery : '';
  const [lastAutoKey, setLastAutoKey] = useState(autoKey);
  if (autoKey !== lastAutoKey) {
    setLastAutoKey(autoKey);
    setWantedIndex(0);
  }

  useEffect(() => {
    if (!open || !normalizedQuery) return;
    jumpToRef.current(0);
  }, [open, normalizedQuery]);

  const activeIndex = outcome.hits.length === 0 ? 0 : Math.min(wantedIndex, outcome.hits.length - 1);
  const activeHit = outcome.hits[activeIndex] ?? null;

  const step = useCallback(
    (delta: number) => {
      const len = outcome.hits.length;
      if (len === 0) return;
      const next = (activeIndex + delta + len) % len;
      setWantedIndex(next);
      const hit = outcome.hits[next];
      if (hit) {
        releaseFollow();
        jumpToMessage(hit.message.id);
      }
    },
    [outcome, activeIndex, releaseFollow, jumpToMessage]
  );

  return {
    outcome,
    activeIndex,
    activeHit,
    step,
  };
}
