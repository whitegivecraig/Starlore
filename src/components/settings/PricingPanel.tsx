import React from 'react';
import { ChevronRight, Clock } from 'lucide-react';
import type { ApiConfig } from '../../types/index.ts';
import { isLocalBaseUrl } from '../../utils/llmClient.ts';
import {
  formatMinuteOfDay,
  formatRemainingLong,
  formatWindowRange,
  localMinuteOfDay,
} from '../../utils/pricingClock.ts';
import { usePricingPhase } from '../../hooks/usePricingPhase.ts';
import { cn } from '../ui/index.ts';
import { PricingTimeline } from '../PricingTimeline.tsx';

interface PricingPanelProps {
  apiConfig: ApiConfig;
}

/** 价目统一按美元 / 百万 token 展示，和上下文成本估算同一口径 */
const fmtPrice = (n: number) => (n < 0.01 ? `$${n.toFixed(3)}` : `$${n.toFixed(2)}`);

/**
 * 设置页的峰谷定价卡：价目表 + 24 小时时段条 + 时区与更新日期。
 * 没收录错峰价目的模型不硬凑，直接说明为什么看不到。
 */
export const PricingPanel: React.FC<PricingPanelProps> = ({ apiConfig }) => {
  const isLocal = isLocalBaseUrl(apiConfig.baseUrl);
  const { pricing, phase, now } = usePricingPhase(apiConfig);
  const windows = pricing?.peakWindows ?? [];

  return (
    <details className="group rounded-xl border border-line bg-surface/40">
      <summary className="flex cursor-pointer list-none items-center justify-between rounded-xl px-3.5 py-2.5 text-xs font-medium text-fg hover:bg-hover/60">
        <span className="inline-flex items-center gap-2">
          <Clock className="h-3.5 w-3.5 text-accent" />
          峰谷定价
          {phase && (
            <span
              className={cn(
                'rounded-full px-1.5 py-0.5 text-[10px] font-medium',
                phase.phase === 'offpeak'
                  ? 'bg-success-soft text-success-fg'
                  : 'bg-hover text-fg-subtle'
              )}
            >
              {phase.label}
            </span>
          )}
        </span>
        <ChevronRight className="h-3.5 w-3.5 text-fg-muted transition-transform group-open:rotate-90" />
      </summary>

      <div className="border-t border-line/60 p-3">
        {!pricing ? (
          <p className="text-[11px] leading-relaxed text-fg-subtle">
            {isLocal
              ? '当前指向本地推理服务，只有算力成本、没有峰谷价，不需要看这一栏。'
              : '当前模型还没有收录错峰价目（或这家服务商不做分时定价），上下文成本仍按通用参考价估算。'}
          </p>
        ) : (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-muted">
              <span className="font-medium text-fg">{apiConfig.model || '未填写模型名'}</span>
              {phase && (
                <span>
                  当前 <strong className="text-fg">{phase.label}</strong>
                  {phase.phase === 'offpeak' && (
                    <span> · 还剩 {formatRemainingLong(phase.msUntilChange)}</span>
                  )}
                </span>
              )}
            </div>

            <div className="overflow-hidden rounded-lg border border-line">
              <div className="grid grid-cols-3 gap-1 bg-inset px-2.5 py-1.5 text-[10px] text-fg-subtle">
                <span>单价 / 百万 token</span>
                <span className="text-right">峰时</span>
                <span className="text-right">谷时</span>
              </div>
              <div className="grid grid-cols-3 gap-1 px-2.5 py-1.5 text-[11px] text-fg">
                <span>输入</span>
                <span className="text-right tabular-nums">{fmtPrice(pricing.peak.inPerM)}</span>
                <span className="text-right tabular-nums text-success-fg">
                  {pricing.offPeak ? fmtPrice(pricing.offPeak.inPerM) : '—'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 border-t border-line/60 px-2.5 py-1.5 text-[11px] text-fg">
                <span>输出</span>
                <span className="text-right tabular-nums">{fmtPrice(pricing.peak.outPerM)}</span>
                <span className="text-right tabular-nums text-success-fg">
                  {pricing.offPeak ? fmtPrice(pricing.offPeak.outPerM) : '—'}
                </span>
              </div>
            </div>

            <PricingTimeline peakWindows={windows} nowMinute={localMinuteOfDay(now)} />

            <p className="text-[10px] leading-relaxed text-fg-subtle">
              当前本地时间 {formatMinuteOfDay(localMinuteOfDay(now))}（按本机时区判峰谷）· 时段跟随设备时区
              {windows.length > 0
                ? `，高峰 ${windows.map(formatWindowRange).join('、')}，其余时间（含周末及法定节假日）谷时半价`
                : ''}。
              {pricing.source} · 价目更新于 {pricing.updatedAt}；这里只是估算，实际账单以服务商为准。
            </p>
          </div>
        )}
      </div>
    </details>
  );
};
