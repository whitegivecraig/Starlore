import React from 'react';
import { Play, RefreshCw } from 'lucide-react';

export interface StoppedNoticeProps {
  disabled?: boolean;
  canContinue: boolean;
  canRegenerate: boolean;
  onContinue: () => void;
  onRegenerate: () => void;
}

/**
 * 用户主动点停止后的轻量提示条：明确告诉用户「已停在这里」，并给出继续写 / 重新生成两个下一步。
 * 只做展示与按钮，不改写任何消息内容。
 */
export const StoppedNotice: React.FC<StoppedNoticeProps> = ({
  disabled = false,
  canContinue,
  canRegenerate,
  onContinue,
  onRegenerate,
}) => {
  const btnClass =
    'inline-flex items-center gap-1 rounded-lg border border-line bg-raised px-2 py-0.5 text-[11px] font-medium text-fg transition-colors hover:border-accent-line hover:bg-hover disabled:cursor-default disabled:opacity-45 cursor-pointer';
  return (
    <div
      data-stopped-notice
      role="status"
      className="mt-1 flex flex-wrap items-center gap-1.5 px-1 text-[11px] text-fg-subtle"
    >
      <span>已停止生成，已写出的内容会保留</span>
      {canContinue && (
        <button type="button" disabled={disabled} onClick={onContinue} className={btnClass}>
          <Play className="h-3 w-3" />
          继续写
        </button>
      )}
      {canRegenerate && (
        <button type="button" disabled={disabled} onClick={onRegenerate} className={btnClass}>
          <RefreshCw className="h-3 w-3" />
          重新生成
        </button>
      )}
    </div>
  );
};