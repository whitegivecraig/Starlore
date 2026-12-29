import React from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type { VarDiffItem } from '../../utils/varDiff.ts';

interface VarDiffChipsProps {
  diffs: readonly VarDiffItem[];
  onOpenArchive?: () => void;
}

const TONE_CLASS: Record<VarDiffItem['tone'], string> = {
  success: 'border-success-line bg-success-soft text-success-fg',
  danger: 'border-danger-line bg-danger-soft text-danger-fg',
  neutral: 'border-line bg-surface/80 text-fg-muted',
};

/** 气泡底部变量变更微回执：零变动时不渲染 DOM，点击直达本场档案侧栏 */
export const VarDiffChips: React.FC<VarDiffChipsProps> = React.memo(({ diffs, onOpenArchive }) => {
  if (diffs.length === 0) return null;
  const Tag = onOpenArchive ? 'button' : 'div';
  return (
    <Tag
      {...(onOpenArchive ? { type: 'button' as const, onClick: onOpenArchive, title: '点击打开本场档案查看或补算状态' } : {})}
      className="mt-1 flex max-w-full flex-wrap items-center gap-1 px-1 text-left transition-opacity hover:opacity-90 cursor-pointer"
    >
      <span className="inline-flex items-center gap-1 text-[11px] text-fg-subtle">
        <SlidersHorizontal className="h-3 w-3" />
        状态
      </span>
      {diffs.map((item) => (
        <span
          key={item.key}
          className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] leading-none tabular-nums ${TONE_CLASS[item.tone]}`}
        >
          {item.text}
        </span>
      ))}
    </Tag>
  );
});
