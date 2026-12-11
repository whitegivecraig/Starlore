import { useCallback, useEffect, useRef, useState } from 'react';

interface UseChatScrollOptions {
  sessionId: string;
  messageCount: number;
  /** 最后一条消息的正文：流式输出时长度在变，条数不变，需要单独跟随 */
  lastContent: string;
}

/**
 * 聊天区的滚动策略：
 * - 用户贴底时自动跟随新内容；
 * - 往回翻历史时绝不抢滚动，只亮出「回到底部」。
 */
export const useChatScroll = ({
  sessionId,
  messageCount,
  lastContent,
}: UseChatScrollOptions) => {
  const scrollRef = useRef<HTMLElement | null>(null);
  const stickToBottom = useRef(true);
  const scrollRaf = useRef<number | null>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);

  const isNearBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    stickToBottom.current = true;
    setShowJumpToBottom(false);
  }, []);

  // 用 requestAnimationFrame 合并滚动检测，避免每次原生 scroll 事件都同步读取 scrollHeight 引发重排卡顿
  const handleScroll = useCallback(() => {
    if (scrollRaf.current !== null) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = null;
      const near = isNearBottom();
      stickToBottom.current = near;
      setShowJumpToBottom((prev) => (prev === !near ? prev : !near));
    });
  }, [isNearBottom]);

  useEffect(
    () => () => {
      if (scrollRaf.current !== null) cancelAnimationFrame(scrollRaf.current);
    },
    []
  );

  /** 自己发言 / 重生成后强制跟到底 */
  const pinToBottom = useCallback(() => {
    stickToBottom.current = true;
  }, []);

  // 切换存档：直接跳到最新一条，不做动画
  useEffect(() => {
    stickToBottom.current = true;
    const raf = requestAnimationFrame(() => scrollToBottom(false));
    return () => cancelAnimationFrame(raf);
  }, [sessionId, scrollToBottom]);

  // 新消息出现时，只有原本贴底才跟随
  useEffect(() => {
    if (stickToBottom.current) scrollToBottom(true);
  }, [messageCount, scrollToBottom]);

  useEffect(() => {
    if (!stickToBottom.current) return;
    const raf = requestAnimationFrame(() => scrollToBottom(false));
    return () => cancelAnimationFrame(raf);
  }, [lastContent, scrollToBottom]);

  return { scrollRef, showJumpToBottom, handleScroll, scrollToBottom, pinToBottom };
};
