import React from 'react';
import { Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { IconButton } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';

interface ReplySuggestBarProps {
  open: boolean;
  loading: boolean;
  items: string[];
  error: string | null;
  /** 候选来自离线兜底（演示模式 / 没配模型） */
  demoFallback: boolean;
  onPick: (text: string) => void;
  onRetry: () => void;
  onClose: () => void;
  /** 只有聊天一列时铺满整列宽度，不再限宽居中 */
  fullWidth?: boolean;
}

/**
 * 接话选项条：贴着输入框上方的三条胶囊。
 * 点一条只填入输入框（可以改完再发），不替用户直接发送。
 */
export const ReplySuggestBar: React.FC<ReplySuggestBarProps> = ({
  open,
  loading,
  items,
  error,
  demoFallback,
  onPick,
  onRetry,
  onClose,
  fullWidth = false,
}) => {
  if (!open) return null;

  return (
    <div
      data-reply-suggest="open"
      className="relative z-10 shrink-0 border-t border-line bg-raised/85 px-2.5 py-2 backdrop-blur-xs sm:px-3"
    >
      <div className={cn('mx-auto w-full', fullWidth ? 'max-w-none' : 'max-w-[var(--reading-column-max,68rem)]')}>
        <div className="mb-1.5 flex items-center gap-1.5 px-0.5">
          <Sparkles className="h-3 w-3 text-accent" />
          <span className="text-[11px] font-medium text-fg">接话选项</span>
          <span className="hidden text-[11px] text-fg-subtle sm:inline">
            点一条填入输入框，可改完再发
          </span>
          <div className="ml-auto flex items-center gap-0.5">
            <IconButton
              size="icon-sm"
              label="换一批接话"
              onClick={onRetry}
              disabled={loading}
            >
              <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
            </IconButton>
            <IconButton size="icon-sm" label="关闭接话选项" onClick={onClose}>
              <X className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        </div>

        {loading && (
          <p className="flex items-center gap-1.5 px-0.5 pb-0.5 text-[11px] text-fg-muted">
            <Loader2 className="h-3 w-3 animate-spin" />
            正在按当前剧情想几条可以接的话…
          </p>
        )}

        {!loading && error && (
          <p className="px-0.5 pb-0.5 text-[11px] leading-relaxed text-warn-fg">{error}</p>
        )}

        {!loading && !error && demoFallback && (
          <p className="px-0.5 pb-1 text-[11px] text-fg-subtle">
            离线演示：先用示例候选顶着，配置 API 后会按剧情生成
          </p>
        )}

        {!loading && items.length > 0 && (
          <div className="flex max-h-24 flex-wrap items-center gap-1.5 overflow-y-auto overscroll-contain">
            {items.map((text) => (
              <button
                key={text}
                type="button"
                data-reply-option
                onClick={() => onPick(text)}
                title="点击填入输入框，可直接发送或修改"
                className="line-clamp-2 max-w-full break-words rounded-2xl border border-accent-line bg-accent-soft/40 px-3 py-1 text-left text-[11px] leading-relaxed text-fg transition-colors hover:border-accent hover:bg-accent-soft cursor-pointer"
              >
                {text}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
