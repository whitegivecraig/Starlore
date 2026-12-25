import React from 'react';
import { resolveStreamWaitStatus } from '../../utils/streamWaitPhase.ts';

export interface StreamPendingBodyProps {
  thinkingChars: number;
  waitSeconds: number;
  isLocalBaseUrl: boolean;
  firstTokenTimeoutSec?: number;
  /** 直达「设置 → 模型与引擎 → 接口与模型 → 常用生成与上下文预算 → 流式等待上限」 */
  onOpenTimeoutSettings?: () => void;
}

/** 等待首字时占位气泡的内容：分阶段文案 + 慢模型说明 + 可点的「去放宽等待上限」。 */
export const StreamPendingBody: React.FC<StreamPendingBodyProps> = ({
  thinkingChars,
  waitSeconds,
  isLocalBaseUrl,
  firstTokenTimeoutSec,
  onOpenTimeoutSettings,
}) => {
  const status = resolveStreamWaitStatus({
    elapsedSec: waitSeconds,
    thinkingChars,
    isLocalBaseUrl,
    firstTokenTimeoutSec,
  });

  return (
    <span role="status" aria-live="polite" className="flex flex-col gap-1 text-sm text-fg-muted">
      <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
        <span>{status.label}</span>
      </span>
      {status.hint && (
        <span className="text-[11px] leading-relaxed text-fg-subtle">{status.hint}</span>
      )}
      {status.showTimeoutLink && onOpenTimeoutSettings && (
        <button
          type="button"
          onClick={onOpenTimeoutSettings}
          data-open-wait-timeout
          className="self-start rounded-lg border border-accent-line bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg transition hover:brightness-110 cursor-pointer"
        >
          去放宽等待上限
        </button>
      )}
    </span>
  );
};