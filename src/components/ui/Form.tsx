import React from 'react';
import { cn } from './cn.ts';

/* ── 表单控件的公共外观：只在这里定义一次 ─────────────────── */

const CONTROL_BASE =
  'w-full px-2.5 py-2 text-xs bg-inset border border-line text-fg placeholder:text-fg-subtle ' +
  'rounded-[var(--radius-control)] transition-colors outline-none focus-visible:outline-none ' +
  'focus:border-accent disabled:opacity-50';

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>;

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, ...rest }, ref) => (
    <input ref={ref} className={cn(CONTROL_BASE, className)} {...rest} />
  )
);
Input.displayName = 'Input';

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>;

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, ...rest }, ref) => (
    <textarea
      ref={ref}
      className={cn(CONTROL_BASE, 'leading-relaxed resize-y', className)}
      {...rest}
    />
  )
);
Textarea.displayName = 'Textarea';

export type SelectProps = React.SelectHTMLAttributes<HTMLSelectElement>;

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, children, ...rest }, ref) => (
    <select ref={ref} className={cn(CONTROL_BASE, 'cursor-pointer', className)} {...rest}>
      {children}
    </select>
  )
);
Select.displayName = 'Select';

export type RangeProps = React.InputHTMLAttributes<HTMLInputElement>;

/** 滑块：数值实时显示在 Field 的 label 上 */
export const Range = React.forwardRef<HTMLInputElement, RangeProps>(
  ({ className, ...rest }, ref) => (
    <input ref={ref} type="range" className={cn('w-full accent-accent cursor-pointer', className)} {...rest} />
  )
);
Range.displayName = 'Range';

interface FieldProps {
  label: React.ReactNode;
  /** 标签右侧的小字说明，例如取值范围 */
  aside?: React.ReactNode;
  /** 控件下方的补充说明 */
  hint?: React.ReactNode;
  /** 标签右侧放操作按钮（如「拉取模型列表」） */
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

/** 表单字段外壳：标签 + 控件 + 说明，间距和字色统一 */
export const Field: React.FC<FieldProps> = ({ label, aside, hint, action, className, children }) => (
  <label className={cn('block', className)}>
    <span className="mb-1 flex items-center justify-between gap-2 text-[11px] text-fg-muted">
      <span className="truncate">{label}</span>
      {aside && <span className="shrink-0 text-[10px] text-fg-subtle">{aside}</span>}
      {action}
    </span>
    {children}
    {hint && <span className="mt-1 block text-[10px] leading-relaxed text-fg-subtle">{hint}</span>}
  </label>
);

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
  className?: string;
}

/** 带说明文字的开关卡片：设置面板里那些「推荐开启」的选项都用它 */
export const Switch: React.FC<SwitchProps> = ({
  checked,
  onChange,
  label,
  description,
  disabled,
  className,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={cn(
      'w-full flex items-start gap-3 p-2.5 text-left rounded-[var(--radius-control)] border transition-colors cursor-pointer',
      'bg-raised border-line hover:border-line-strong disabled:opacity-50',
      className
    )}
  >
    <span
      className={cn(
        'mt-0.5 h-4 w-7 shrink-0 rounded-full p-0.5 transition-colors',
        checked ? 'bg-accent' : 'bg-[color-mix(in_srgb,var(--fg)_18%,transparent)]'
      )}
    >
      <span
        className={cn(
          'block h-3 w-3 rounded-full bg-white transition-transform',
          checked ? 'translate-x-3' : 'translate-x-0'
        )}
      />
    </span>
    <span className="min-w-0 text-xs leading-relaxed text-fg">
      {label}
      {description && <span className="mt-0.5 block text-[11px] text-fg-subtle">{description}</span>}
    </span>
  </button>
);
