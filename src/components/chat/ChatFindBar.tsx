import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { IconButton } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';
import { useAndroidBack } from '../../hooks/useAndroidBack.ts';
import { BACK_PRIORITY_SUBMENU } from '../../utils/androidBackStack.ts';

interface ChatFindBarProps {
  query: string;
  onQueryChange: (value: string) => void;
  /** 当前命中下标（0 起）；无命中时为 0 */
  activeIndex: number;
  /** 命中的消息条数 */
  hitCount: number;
  /** 命中处总数（一条消息可能多处命中） */
  occurrences: number;
  onStep: (delta: number) => void;
  onClose: () => void;
}

/**
 * 当前存档内的查找栏：输入即搜、Enter / Shift+Enter 切上下条、Esc 关闭。
 * 只做展示层交互，不改任何消息原文。
 */
export const ChatFindBar: React.FC<ChatFindBarProps> = ({
  query,
  onQueryChange,
  activeIndex,
  hitCount,
  occurrences,
  onStep,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useAndroidBack(true, onClose, true, BACK_PRIORITY_SUBMENU);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const hasQuery = query.trim().length > 0;
  const statusText = !hasQuery
    ? '输入关键词开始检索'
    : hitCount === 0
      ? '无匹配'
      : `${activeIndex + 1} / ${hitCount} 条 · 共 ${occurrences} 处`;

  return (
    <div
      role="search"
      className="flex shrink-0 items-center gap-2 border-b border-line bg-raised/80 px-3 py-2"
    >
      <Search className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onStep(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
        placeholder="搜索当前存档的消息…"
        aria-label="搜索当前存档的消息"
        className="h-6 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-subtle outline-none"
      />
      <span
        className={cn(
          'shrink-0 text-[11px] tabular-nums',
          hasQuery && hitCount === 0 ? 'text-warn-fg' : 'text-fg-muted'
        )}
      >
        {statusText}
      </span>
      <IconButton
        size="icon-sm"
        label="上一条命中（Shift + Enter）"
        disabled={hitCount === 0}
        onClick={() => onStep(-1)}
      >
        <ChevronUp className="h-3.5 w-3.5" />
      </IconButton>
      <IconButton
        size="icon-sm"
        label="下一条命中（Enter）"
        disabled={hitCount === 0}
        onClick={() => onStep(1)}
      >
        <ChevronDown className="h-3.5 w-3.5" />
      </IconButton>
      <IconButton size="icon-sm" label="关闭搜索（Esc）" onClick={onClose}>
        <X className="h-3.5 w-3.5" />
      </IconButton>
    </div>
  );
};
