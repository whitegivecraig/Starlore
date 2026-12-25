import React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from './cn.ts';

export type ButtonVariant =
  | 'primary'
  | 'accent-soft'
  | 'secondary'
  | 'ghost'
  | 'success'
  | 'warn'
  | 'danger'
  | 'info'
  | 'cast'
  | 'art';

export type ButtonSize = 'xs' | 'sm' | 'md' | 'icon' | 'icon-sm';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent-solid hover:bg-accent-solid-hover text-accent-fg border border-transparent shadow-soft',
  'accent-soft': 'bg-accent-soft hover:bg-[color-mix(in_srgb,var(--accent)_26%,transparent)] text-fg border border-accent-line',
  secondary: 'bg-hover hover:bg-[color-mix(in_srgb,var(--fg)_12%,transparent)] text-fg border border-line',
  ghost: 'bg-transparent hover:bg-hover text-fg-muted hover:text-fg border border-transparent',
  success: 'bg-success-soft hover:bg-[color-mix(in_srgb,var(--success)_22%,transparent)] text-success-fg border border-success-line',
  warn: 'bg-warn-soft hover:bg-[color-mix(in_srgb,var(--warn)_22%,transparent)] text-warn-fg border border-warn-line',
  danger: 'bg-danger-soft hover:bg-[color-mix(in_srgb,var(--danger)_24%,transparent)] text-danger-fg border border-danger-line',
  info: 'bg-info-soft hover:bg-[color-mix(in_srgb,var(--info)_22%,transparent)] text-info-fg border border-info-line',
  cast: 'bg-cast-soft hover:bg-[color-mix(in_srgb,var(--cast)_22%,transparent)] text-cast-fg border border-cast-line',
  art: 'bg-art-soft hover:bg-[color-mix(in_srgb,var(--art)_24%,transparent)] text-art-fg border border-art-line',
};

const SIZES: Record<ButtonSize, string> = {
  xs: 'px-2 py-1 text-[11px] rounded-lg gap-1',
  sm: 'px-2.5 py-1.5 text-xs rounded-lg gap-1.5',
  md: 'px-3.5 py-2 text-xs rounded-xl gap-1.5',
  'icon-sm': 'p-1 rounded-md starlore-touch-target',
  icon: 'p-2 rounded-xl',
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** 左侧图标，loading 时会被转圈替换 */
  icon?: React.ReactNode;
}

/** 全站统一的按钮：样式只在 tokens 里定义一次，语义靠 variant 表达 */
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = 'secondary', size = 'sm', loading = false, icon, className, children, disabled, type = 'button', ...rest }, ref) => (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn(
        'inline-flex shrink-0 items-center justify-center whitespace-nowrap font-medium transition-colors select-none',
        'disabled:opacity-45 disabled:pointer-events-none cursor-pointer',
        VARIANTS[variant],
        SIZES[size],
        className
      )}
      {...rest}
    >
      {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : icon}
      {children}
    </button>
  )
);

Button.displayName = 'Button';

/** 只有图标的按钮：必须给 label（同时用作 title 与 aria-label），否则读屏软件无从知道它做什么 */
export const IconButton = React.forwardRef<
  HTMLButtonElement,
  Omit<ButtonProps, 'children'> & { label: string; children: React.ReactNode }
>(({ label, children, className, variant = 'ghost', size = 'icon', ...rest }, ref) => (
  <Button
    ref={ref}
    variant={variant}
    size={size}
    title={label}
    aria-label={label}
    className={cn('shrink-0', className)}
    {...rest}
  >
    {children}
  </Button>
));

IconButton.displayName = 'IconButton';
