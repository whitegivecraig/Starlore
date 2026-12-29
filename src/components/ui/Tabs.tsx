import React from 'react';
import { cn } from './cn.ts';

export interface TabItem<T extends string> {
  id: T;
  label: string;
  /** 窄屏（< sm）短标签，避免 4 列均分时全部省略号 */
  shortLabel?: string;
  icon?: React.ReactNode;
  /** 右侧补充说明，例如条目数量 */
  badge?: React.ReactNode;
}

interface TabsProps<T extends string> {
  items: TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * 分类切换：窄屏是顶部横向标签条（可滑动），宽屏（lg+）自动变成左侧竖排导航。
 * 同一个组件同时覆盖手机和桌面，设置弹窗不用写两套布局。
 */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel = '分类',
  className,
}: TabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        'no-scrollbar grid grid-cols-4 border-b border-line px-1.5 pt-1 shrink-0 sm:flex sm:gap-1 sm:overflow-x-auto sm:px-2 sm:pt-1.5',
        'lg:w-44 lg:flex-col lg:gap-1 lg:overflow-visible lg:border-b-0 lg:border-r lg:p-3',
        className
      )}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={item.shortLabel ? item.label : undefined}
            onClick={() => onChange(item.id)}
            className={cn(
              'flex min-h-11 min-w-0 shrink-0 items-center justify-center gap-1 px-1.5 py-2 text-[11px] font-medium transition-colors cursor-pointer sm:justify-start sm:gap-1.5 sm:px-3 sm:text-xs md:min-h-0',
              'border-b-2 lg:border-b-0 lg:border-l-2 lg:rounded-lg',
              active
                ? 'border-accent bg-accent-soft text-fg lg:pl-2.5'
                : 'border-transparent text-fg-muted hover:bg-hover hover:text-fg'
            )}
          >
            {item.icon}
            {item.shortLabel ? (
              <>
                <span className="truncate whitespace-nowrap sm:hidden">{item.shortLabel}</span>
                <span className="hidden truncate whitespace-nowrap sm:inline">{item.label}</span>
              </>
            ) : (
              <span className="truncate whitespace-nowrap">{item.label}</span>
            )}
            {item.badge && <span className="ml-auto text-[11px] text-fg-subtle">{item.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}
