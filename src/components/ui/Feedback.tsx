import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { cn } from './cn.ts';

export type Tone = 'info' | 'success' | 'warn' | 'danger' | 'cast' | 'art' | 'neutral';

const TONE_CLASS: Record<Tone, string> = {
  info: 'bg-info-soft border-info-line text-info-fg',
  success: 'bg-success-soft border-success-line text-success-fg',
  warn: 'bg-warn-soft border-warn-line text-warn-fg',
  danger: 'bg-danger-soft border-danger-line text-danger-fg',
  cast: 'bg-cast-soft border-cast-line text-cast-fg',
  art: 'bg-art-soft border-art-line text-art-fg',
  neutral: 'bg-raised border-line text-fg-muted',
};

const TONE_ICON: Partial<Record<Tone, LucideIcon>> = {
  info: Info,
  success: CheckCircle2,
  warn: AlertTriangle,
  danger: XCircle,
};

interface AlertProps {
  tone?: Tone;
  title?: React.ReactNode;
  /** 默认按 tone 配图标；传 false 关掉 */
  icon?: React.ReactNode | false;
  action?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}

/** 行内提示条：报错、已完成、需要注意，三种语气一眼能分清 */
export const Alert: React.FC<AlertProps> = ({
  tone = 'info',
  title,
  icon,
  action,
  className,
  children,
}) => {
  const Fallback = TONE_ICON[tone];
  const rendered =
    icon === false ? null : icon ? (
      icon
    ) : Fallback ? (
      <Fallback className="mt-px h-3.5 w-3.5 shrink-0" />
    ) : null;

  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex items-start justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-2 text-[11px] leading-relaxed',
        TONE_CLASS[tone],
        className
      )}
    >
      <div className="flex min-w-0 items-start gap-1.5">
        {rendered}
        <div className="min-w-0">
          {title && <div className="font-medium">{title}</div>}
          {children && <div className="break-words opacity-90">{children}</div>}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
};

interface BadgeProps {
  tone?: Tone;
  icon?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

/** 小标签：状态、分类、标记 */
export const Badge: React.FC<BadgeProps> = ({ tone = 'neutral', icon, className, children }) => (
  <span
    className={cn(
      'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-px text-[10px] leading-tight',
      TONE_CLASS[tone],
      className
    )}
  >
    {icon}
    {children}
  </span>
);

interface SectionCardProps {
  title?: React.ReactNode;
  icon?: React.ReactNode;
  aside?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}

/** 设置面板里的分组卡片 */
export const SectionCard: React.FC<SectionCardProps> = ({
  title,
  icon,
  aside,
  className,
  bodyClassName,
  children,
}) => (
  <section className={cn('card p-3 space-y-3', className)}>
    {(title || aside) && (
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        {title && (
          <h3 className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-fg">
            {icon}
            {title}
          </h3>
        )}
        {aside}
      </div>
    )}
    <div className={cn('space-y-3', bodyClassName)}>{children}</div>
  </section>
);

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  hint?: React.ReactNode;
  action?: React.ReactNode;
}

/** 列表为空时的占位：说清楚为什么空、下一步能做什么 */
export const EmptyState: React.FC<EmptyStateProps> = ({ icon, title, hint, action }) => (
  <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line px-4 py-6 text-center">
    {icon && <div className="text-fg-subtle">{icon}</div>}
    <p className="text-xs text-fg-muted">{title}</p>
    {hint && <p className="max-w-sm text-[11px] leading-relaxed text-fg-subtle">{hint}</p>}
    {action}
  </div>
);
