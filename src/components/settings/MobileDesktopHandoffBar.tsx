import React, { Suspense, useState } from 'react';
import { ArrowRight, MonitorSmartphone, X } from 'lucide-react';
import { useMediaQuery } from '../../hooks/useMediaQuery.ts';
import {
  buildDesktopHandoffIntent,
  DESKTOP_HANDOFF_MEDIA_QUERY,
} from '../../utils/syncHandoff.ts';
import { lazyWithRetry } from '../ui/lazyRetry.ts';

const SyncModal = lazyWithRetry(() =>
  import('../SyncModal.tsx').then((m) => ({ default: m.SyncModal }))
);

/**
 * 手机端编排面板顶部的接力引导条（仅 < md 显示）：
 * - 点击只打开多端同步弹窗并聚焦「生成同步短码」流程，绝不自动导出/上传任何数据；
 * - 桌面端既不渲染，也由 md:hidden 兜底隐藏；
 * - 可一键收起，不打扰只想在手机上直接编辑的用户。
 */
export const MobileDesktopHandoffBar: React.FC = () => {
  const isMobile = useMediaQuery(DESKTOP_HANDOFF_MEDIA_QUERY);
  const [dismissed, setDismissed] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  if (!isMobile || dismissed) return null;
  const intent = buildDesktopHandoffIntent();
  return (
    <>
      <div
        data-testid="desktop-handoff-bar"
        className="md:hidden flex items-center gap-2 rounded-xl border border-accent-line/60 bg-accent-soft/35 px-2.5 py-1.5 text-[11px]"
      >
        <MonitorSmartphone className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate leading-snug text-fg-muted">
          复杂编排建议在电脑端完成
        </span>
        <button
          type="button"
          onClick={() => setSyncOpen(true)}
          className="inline-flex shrink-0 items-center gap-0.5 rounded-lg px-1.5 py-0.5 font-medium text-accent transition-colors hover:bg-accent-soft cursor-pointer"
        >
          去电脑编辑
          <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="收起电脑端编辑引导"
          onClick={() => setDismissed(true)}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg cursor-pointer"
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>
      {syncOpen && (
        <Suspense fallback={null}>
          <SyncModal
            open
            initialMode={intent.mode}
            focusExport={intent.focusExport}
            onClose={() => setSyncOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
};