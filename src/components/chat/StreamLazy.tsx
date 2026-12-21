import React, { Suspense } from 'react';
import type { StreamPendingBodyProps } from './StreamPendingBody.tsx';
import type { StoppedNoticeProps } from './StoppedNotice.tsx';

/**
 * 等待期占位内容与「已停止生成」提示条按需加载：
 * 它们只在首字到达前 / 用户点停止后出现，挪出首屏主包，入口预算不涨。
 */
const StreamPendingBodyInner = React.lazy(() =>
  import('./StreamPendingBody.tsx').then((m) => ({ default: m.StreamPendingBody }))
);
const StoppedNoticeInner = React.lazy(() =>
  import('./StoppedNotice.tsx').then((m) => ({ default: m.StoppedNotice }))
);

/** 分块加载期间的兜底：与 v0.6.4 的等待文案一致，不闪空白 */
export const StreamPendingBody: React.FC<StreamPendingBodyProps> = (props) => (
  <Suspense
    fallback={
      <span className="inline-flex items-center gap-1.5 text-sm text-fg-muted">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
        正在处理…
      </span>
    }
  >
    <StreamPendingBodyInner {...props} />
  </Suspense>
);

export const StoppedNotice: React.FC<StoppedNoticeProps> = (props) => (
  <Suspense fallback={null}>
    <StoppedNoticeInner {...props} />
  </Suspense>
);