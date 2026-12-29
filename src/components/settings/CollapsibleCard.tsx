import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';

interface CollapsibleCardProps {
  title: string;
  summary?: string;
  icon?: React.ReactNode;
  anchor?: string;
  defaultOpen?: boolean;
  /** 大屏（>= 1024px）默认展开，移动端仍默认收起以减少滚动 */
  defaultOpenDesktop?: boolean;
  children: React.ReactNode;
}

/**
 * 设置页统一折叠卡片（基于原生 <details>）：
 * - 默认收起低频配置，头部展示实时状态摘要，减少视觉噪音；
 * - SettingsModal 的锚点定位会自动展开包含目标 anchor 的 <details>，零额外状态同步。
 */
export const CollapsibleCard: React.FC<CollapsibleCardProps> = ({
  title,
  summary,
  icon,
  anchor,
  defaultOpen = false,
  defaultOpenDesktop = false,
  children,
}) => {
  const [initialOpen] = useState(() => {
    if (defaultOpen) return true;
    if (!defaultOpenDesktop || typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(min-width: 1024px)').matches;
  });

  return (
    <details
      open={initialOpen || undefined}
      data-setting-anchor={anchor}
      className="group rounded-2xl border border-line bg-raised/70 transition-colors open:border-line-strong"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-fg select-none hover:text-accent">
        <span className="flex min-w-0 items-center gap-2">
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle transition-transform group-open:rotate-90" />
          {icon && <span className="shrink-0 text-accent">{icon}</span>}
          <span className="truncate font-semibold">{title}</span>
        </span>
        {summary && (
          <span className="max-w-[52%] shrink-0 truncate text-[11px] font-normal text-fg-subtle">
            {summary}
          </span>
        )}
      </summary>
      <div className="space-y-3 border-t border-line/70 px-3.5 py-3">{children}</div>
    </details>
  );
};
