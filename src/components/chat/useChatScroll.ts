import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../../utils/motionPrefs.ts';

interface UseChatScrollOptions {
  sessionId: string;
  messageCount: number;
  /** 最后一条消息的正文：流式输出时长度在变，条数不变，需要单独跟随 */
  lastContent: string;
  /** 渲染窗口变化标识（如「显示更早消息」前后）：用于加载历史后补偿滚动位置 */
  renderKey?: string;
}

/**
 * 聊天区的滚动策略：
 * - 用户贴底时自动跟随新内容；
 * - 往回翻历史时绝不抢滚动，只亮出「回到底部」；
 * - 加载更早消息时保持眼前那条消息不动（scrollHeight 差值补偿）。
 */
export const useChatScroll = ({
  sessionId,
  messageCount,
  lastContent,
  renderKey,
}: UseChatScrollOptions) => {
  const scrollRef = useRef<HTMLElement | null>(null);
  const stickToBottom = useRef(true);
  const scrollRaf = useRef<number | null>(null);
  const anchorRef = useRef<{ height: number; top: number } | null>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);

  const isNearBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    const useSmooth = smooth && !prefersReducedMotion();
    el.scrollTo({ top: el.scrollHeight, behavior: useSmooth ? 'smooth' : 'auto' });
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

  /** 定位到旧消息时先解除自动跟随，否则下一帧会被拉回底部 */
  const releaseFollow = useCallback(() => {
    stickToBottom.current = false;
  }, []);

  /** 在触发「加载更早消息」等会改变列表高度的操作前，记录当前滚动基准 */
  const holdScrollAnchor = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    anchorRef.current = { height: el.scrollHeight, top: el.scrollTop };
  }, []);

  // 渲染窗口变化后（DOM 已提交、尚未绘制）按高度差回填滚动位置，眼前的消息不会跳走
  useLayoutEffect(() => {
    const saved = anchorRef.current;
    const el = scrollRef.current;
    if (!saved || !el) return;
    anchorRef.current = null;
    const delta = el.scrollHeight - saved.height;
    if (delta !== 0) el.scrollTop = saved.top + delta;
  }, [renderKey]);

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

  return {
    scrollRef,
    showJumpToBottom,
    handleScroll,
    scrollToBottom,
    pinToBottom,
    releaseFollow,
    holdScrollAnchor,
  };
};
