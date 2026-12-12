import React from 'react';
import type { PricingWindow } from '../utils/pricingCatalog.ts';
import { formatWindowRange } from '../utils/pricingClock.ts';

interface PricingTimelineProps {
  /** 高峰时段（分钟数）；其余时间都是谷时半价 */
  peakWindows: PricingWindow[];
  /** 当前本地时间分钟数：给了就画一根「现在」指针 */
  nowMinute?: number;
  className?: string;
}

const AXIS_LABELS = ['00:00', '06:00', '12:00', '18:00', '24:00'];
const MINUTES_PER_DAY = 1440;

/**
 * 24 小时时段条：把高峰窗口涂色，撑起「现在值不值得发」这一眼。
 * 只是示意图，真正的判定在 pricingClock 里，这里不参与计价。
 */
export const PricingTimeline: React.FC<PricingTimelineProps> = ({
  peakWindows,
  nowMinute,
  className,
}) => {
  const segments = peakWindows.flatMap((w) => {
    if (w.endMin > w.startMin) {
      return [{ left: w.startMin, width: w.endMin - w.startMin }];
    }
    // 跨零点：拆成「起点→24:00」和「00:00→终点」两截
    return [
      { left: w.startMin, width: MINUTES_PER_DAY - w.startMin },
      { left: 0, width: w.endMin },
    ];
  });

  const label = peakWindows.length
    ? `高峰 ${peakWindows.map((w) => `${formatWindowRange(w)}（${w.label}）`).join('、')}`
    : '无错峰时段';

  return (
    <div className={className} role="img" aria-label={`24 小时峰谷时段：${label}`}>
      <div className="relative h-2 w-full overflow-hidden rounded-full bg-ink/[0.08]">
        {segments.map((seg, i) => (
          <span
            key={`${seg.left}-${i}`}
            className="absolute inset-y-0 bg-warning/80"
            style={{
              left: `${(seg.left / MINUTES_PER_DAY) * 100}%`,
              width: `${(seg.width / MINUTES_PER_DAY) * 100}%`,
            }}
          />
        ))}
        {nowMinute !== undefined && (
          <span
            className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-fg"
            style={{ left: `${(nowMinute / MINUTES_PER_DAY) * 100}%` }}
            aria-hidden="true"
          />
        )}
      </div>
      <div className="mt-1 flex justify-between text-[10px] tabular-nums text-fg-subtle">
        {AXIS_LABELS.map((t) => (
          <span key={t}>{t}</span>
        ))}
      </div>
    </div>
  );
};
