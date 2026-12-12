/**
 * 峰谷时段判定
 *
 * 时段窗口按设备本地时区解释：以本机当天 0 点为基准换算分钟数，
 * 不写死 UTC+8，设备在哪个时区就按哪个时区的墙钟判峰谷。
 */

import type { ModelPricing, PricingWindow } from './pricingCatalog.ts';
import { offPeakRatio } from './pricingCatalog.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export interface PricingPhase {
  phase: 'peak' | 'offpeak';
  /** 当前档位相对标准价的比例（0.5 = 五折）；峰时恒为 1 */
  ratio: number;
  /** 当前时段标签，峰时为「标准价」 */
  label: string;
  /** 下一次切换的时刻（epoch ms）；没有时段配置时为 0 */
  nextChangeAt: number;
  /** 距下一次切换的毫秒数；没有时段配置时为 Infinity */
  msUntilChange: number;
}

interface Interval {
  start: number;
  end: number;
  label: string;
}

/** 本地当天 0 点的时间戳 */
export function localDayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 本地当天已过的分钟数（0–1439） */
export function localMinuteOfDay(ms: number): number {
  return Math.floor((ms - localDayStart(ms)) / MINUTE_MS);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 分钟数格式化成 HH:MM */
export function formatMinuteOfDay(min: number): string {
  const normalized = ((min % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(normalized / 60))}:${pad2(normalized % 60)}`;
}

/** 时段区间的展示文案，例如「00:30–08:30」 */
export function formatWindowRange(window: PricingWindow): string {
  return `${formatMinuteOfDay(window.startMin)}–${formatMinuteOfDay(window.endMin)}`;
}

/** 把一条时段摊成不给定时区的区间；跨零点时终点顺延一天 */
function toInterval(window: PricingWindow, dayStart: number): Interval {
  const start = dayStart + window.startMin * MINUTE_MS;
  const end = dayStart + window.endMin * MINUTE_MS;
  return {
    start,
    end: window.endMin > window.startMin ? end : end + DAY_MS,
    label: window.label,
  };
}

/**
 * 判断某个时刻落在峰时还是谷时。
 *
 * 前后各多铺一天，跨零点窗口（startMin > endMin）也能被覆盖到；
 * 边界按左闭右开处理：00:30 已经进谷时，08:30 已经回标准价。
 */
export function resolvePricingPhase(now: number, pricing: ModelPricing): PricingPhase {
  const windows = pricing.windows ?? [];
  if (windows.length === 0) {
    return {
      phase: 'peak',
      ratio: 1,
      label: '标准价',
      nextChangeAt: 0,
      msUntilChange: Number.POSITIVE_INFINITY,
    };
  }

  const dayStart = localDayStart(now);
  const intervals: Interval[] = [];
  for (const offset of [-1, 0, 1]) {
    for (const window of windows) {
      intervals.push(toInterval(window, dayStart + offset * DAY_MS));
    }
  }
  intervals.sort((a, b) => a.start - b.start);

  const active = intervals.find((item) => now >= item.start && now < item.end);
  if (active) {
    return {
      phase: 'offpeak',
      ratio: offPeakRatio(pricing),
      label: active.label,
      nextChangeAt: active.end,
      msUntilChange: active.end - now,
    };
  }

  const next = intervals.find((item) => item.start > now);
  const nextStart = next ? next.start : now + DAY_MS;
  return {
    phase: 'peak',
    ratio: 1,
    label: '标准价',
    nextChangeAt: nextStart,
    msUntilChange: nextStart - now,
  };
}

/** 胶囊里用的短倒计时：2h14m / 14m / 2h */
export function formatRemainingShort(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '即将切换';
  const totalMin = Math.max(1, Math.ceil(ms / MINUTE_MS));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h <= 0) return `${m}m`;
  return m > 0 ? `${h}h${m}m` : `${h}h`;
}

/** 悬停说明里用的长倒计时：2 小时 14 分钟 */
export function formatRemainingLong(ms: number): string {
  if (!Number.isFinite(ms)) return '未定';
  if (ms <= 0) return '即将切换';
  const totalMin = Math.max(1, Math.ceil(ms / MINUTE_MS));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h <= 0) return `${m} 分钟`;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

/** 顶栏峰谷胶囊的展示信息 */
export interface PeakOffPeakChip {
  /** 宽屏完整文案，例如「谷时 5 折 · 2h14m」 */
  label: string;
  /** 窄屏并入余额胶囊的短文案，例如「5 折」；峰时不占位 */
  shortLabel?: string;
  title: string;
  offPeak: boolean;
}

/** 峰时提前多久开始提示「快进谷时了」 */
const PEAK_LEAD_MS = 2 * 60 * 60 * 1000;

/**
 * 组装顶栏胶囊：谷时亮折扣与剩余时间；峰时只在快进谷时才提示，
 * 其余时间返回 null 表示整块不渲染（顶栏不常驻一条「原价」噪音）。
 */
export function buildPeakOffPeakChip(
  pricing: ModelPricing,
  phase: PricingPhase
): PeakOffPeakChip | null {
  const windowsText = (pricing.windows ?? []).map(formatWindowRange).join('、');
  const base = `${pricing.label} · 本地时间${windowsText ? ` ${windowsText}` : ''}`;

  if (phase.phase === 'offpeak') {
    return {
      label: `${phase.label} · ${formatRemainingShort(phase.msUntilChange)}`,
      // 窄屏只并进余额胶囊一个折数，倒计时留给悬停说明
      shortLabel: phase.label.replace(/^谷时\s*/, ''),
      title: `${base}，${formatRemainingLong(phase.msUntilChange)}后恢复标准价（点击进入设置-接口）`,
      offPeak: true,
    };
  }

  if (phase.msUntilChange > PEAK_LEAD_MS) return null;
  return {
    label: `距半价 ${formatRemainingShort(phase.msUntilChange)}`,
    title: `${base}，${formatRemainingLong(phase.msUntilChange)}后进入谷时（点击进入设置-接口）`,
    offPeak: false,
  };
}
