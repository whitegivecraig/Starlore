import React, { useMemo } from 'react';
import { Gauge } from 'lucide-react';
import { Badge, SectionCard } from './ui/index.ts';
import type { ContextBreakdown } from '../utils/promptBuilder.ts';
import { computeFourSegmentBudget } from '../utils/sessionMemory/budget.ts';

interface FourSegmentBudgetCardProps {
  breakdown: ContextBreakdown;
  totalCharsBudget: number;
}

/** 分项硬预算可视化卡片（静态底座 / 永恒记忆 / 世界书与召回 / 原文窗口） */
export const FourSegmentBudgetCard: React.FC<FourSegmentBudgetCardProps> = ({
  breakdown,
  totalCharsBudget,
}) => {
  const report = useMemo(() => {
    let staticChars = 0;
    let memoryChars = 0;
    let worldbookAndRagChars = 0;
    for (const s of breakdown.sections) {
      const tag = `${s.key} ${s.label}`.toLowerCase();
      if (tag.includes('memory') || tag.includes('summary') || tag.includes('记忆') || tag.includes('摘要') || tag.includes('幕志')) {
        memoryChars += s.chars;
      } else if (tag.includes('worldbook') || tag.includes('world_lore') || tag.includes('world_entries') || tag.includes('rag') || tag.includes('世界书') || tag.includes('世界观') || tag.includes('设定条目') || tag.includes('召回')) {
        worldbookAndRagChars += s.chars;
      } else {
        staticChars += s.chars;
      }
    }
    return computeFourSegmentBudget({
      totalCharsBudget,
      staticChars,
      memoryChars,
      worldbookAndRagChars,
      windowChars: breakdown.history.chars,
    });
  }, [breakdown, totalCharsBudget]);

  return (
    <SectionCard
      title="四段分项预算"
      icon={<Gauge className="h-3.5 w-3.5" />}
      aside={
        <Badge tone={report.overBudget ? 'warn' : 'success'} className="tabular-nums">
          {report.overBudget ? '存在超限段' : '稳态正常'} · ~{report.estimatedTokens.toLocaleString()} tok
        </Badge>
      }
    >
      <div className="space-y-2.5">
        {report.segments.map((seg) => {
          const pct = seg.capChars > 0 ? Math.min(100, Math.round((seg.usedChars / seg.capChars) * 100)) : 0;
          const nearCap = !seg.overBudget && pct >= 85;
          const barClass = seg.overBudget ? 'bg-warn' : nearCap ? 'bg-warn/75' : 'bg-accent';
          const textClass = seg.overBudget ? 'font-medium text-warn-fg' : nearCap ? 'text-fg' : 'text-fg-muted';
          return (
            <div key={seg.key} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className={textClass}>
                  {seg.label}
                </span>
                <span className={`tabular-nums ${seg.overBudget ? 'font-medium text-warn-fg' : 'text-fg-subtle'}`}>
                  {seg.usedChars.toLocaleString()} / {seg.capChars.toLocaleString()} 字
                  <span className="ml-1.5 text-[10px] opacity-80">{pct}%</span>
                </span>
              </div>
              <span
                role="progressbar"
                aria-label={`${seg.label}预算使用率`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
                className="block h-1.5 w-full overflow-hidden rounded-full bg-ink/[0.06]"
              >
                <span
                  className={`block h-full rounded-full transition-[width] duration-300 ease-out ${barClass}`}
                  style={{ width: `${pct}%` }}
                />
              </span>
            </div>
          );
        })}
      </div>
    </SectionCard>
  );
};
