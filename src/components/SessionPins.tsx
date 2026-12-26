/**
 * 存档置顶（收藏）的 UI 小零件（v0.7.4 M3）：置顶按钮 + 「只看置顶」筛选切换。
 * 置顶列表的读写与订阅在 sessionPinsStore.ts。
 */

import React from 'react';
import { Pin } from 'lucide-react';
import { IconButton } from './ui/index.ts';
import { cn } from './ui/cn.ts';

export const SessionPinButton: React.FC<{
  sessionId: string;
  pinned: boolean;
  onToggle: (id: string) => void;
}> = ({ sessionId, pinned, onToggle }) => (
  <IconButton
    size="icon-sm"
    variant="ghost"
    label={pinned ? '取消置顶这份存档' : '置顶这份存档'}
    aria-pressed={pinned}
    onClick={(e) => {
      e.stopPropagation();
      onToggle(sessionId);
    }}
    className={cn(
      'transition-opacity',
      pinned
        ? 'text-accent opacity-100'
        : 'opacity-70 sm:opacity-0 sm:group-hover:opacity-100'
    )}
  >
    <Pin className="h-3.5 w-3.5" />
  </IconButton>
);

export const PinnedOnlyToggle: React.FC<{
  onlyPinned: boolean;
  count: number;
  onToggle: () => void;
}> = ({ onlyPinned, count, onToggle }) => (
  <button
    type="button"
    aria-pressed={onlyPinned}
    onClick={onToggle}
    title={
      count > 0
        ? `只看置顶的 ${count} 份存档`
        : '还没有置顶的存档：把鼠标移到存档上点图钉就能置顶'
    }
    className={cn(
      'inline-flex cursor-pointer items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[11px] transition-colors',
      onlyPinned ? 'bg-accent-soft font-medium text-accent' : 'bg-inset text-fg-subtle hover:text-fg'
    )}
  >
    <Pin className="h-3 w-3" />
    只看置顶{count > 0 ? `（${count}）` : ''}
  </button>
);