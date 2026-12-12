/**
 * 峰谷时段判定
 *
 * 时段窗口按设备本地时区解释：以本机当天 0 点为基准换算分钟数，
 * 不写死 UTC+8，设备在哪个时区就按哪个时区的墙钟判峰谷；
 * 星期与节假日也都按本机日历判定。
 *
 * windows（peakWindows）是「峰时窗口」：落在窗口内才是标准价，
 * 其余时间——夜间、周末、法定节假日——都是谷时半价。
 */

import type { ModelPricing, PricingWindow } from './pricingCatalog.ts';
import { offPeakRatio } from './pricingCatalog.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export interface PricingPhase {
  phase: 'peak' | 'offpeak';
  /** 当前档位相对标准价的比例（0.5 = 五折）；峰时恒为 1 */
  ratio: number;
  /** 当前时段标签：峰时「标准价」，谷时「谷时 N 折」 */
  label: string;
  /** 下一次切换的时刻（epoch ms）；没有时段配置时为 0 */
  nextChangeAt: number;
  /** 距下一次切换的毫秒数；没有时段配置时为 Infinity */
  msUntilChange: number;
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

/** 时段区间的展示文案，例如「09:00–12:00」 */
export function formatWindowRange(window: PricingWindow): string {
  return `${formatMinuteOfDay(window.startMin)}–${formatMinuteOfDay(window.endMin)}`;
}

/**
 * 中国法定节假日（全天谷时）。
 *
 * 数据来自国务院办公厅每年发布的放假安排，需要逐年更新；
 * 表未覆盖的年份只按周末判定，不影响多数使用场景。
 */
const CN_PUBLIC_HOLIDAYS = new Set<string>([
  // 2027 年（国务院办公厅 2026-11 通知）
  '2027-01-01', '2027-01-02', '2027-01-03', // 元旦
  '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09',
  '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13', // 春节（含除夕）
  '2027-04-03', '2027-04-04', '2027-04-05', // 清明
  '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05', // 劳动节
  '2027-06-09', // 端午
  '2027-09-15', // 中秋
  '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04', '2027-10-05',
  '2027-10-06', '2027-10-07', // 国庆
]);

/**
 * 调休上班日：这些周六/周日要按工作日计峰时。
 * 同样来自国务院放假安排，逐年更新。
 */
const CN_WORKDAY_SWAPS = new Set<string>([
  '2027-01-31', '2027-02-14', // 春节调休
  '2027-05-08', // 劳动节调休
  '2027-09-26', '2027-10-09', // 国庆调休
]);

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 是否「休息日」（谷时日）：周末、法定节假日；调休上班日除外 */
export function isRestDay(ms: number): boolean {
  if (CN_WORKDAY_SWAPS.has(dayKey(ms))) return false;
  if (CN_PUBLIC_HOLIDAYS.has(dayKey(ms))) return true;
  const wd = new Date(ms).getDay();
  return wd === 0 || wd === 6;
}

/** 把折扣比例写成「5 折 / 2.5 折」 */
function formatDiscount(ratio: number): string {
  const n = ratio * 10;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** 找到 now 之后的下一个峰时起点（跳过周末与节假日） */
function nextPeakStartAfter(now: number, dayStart: number, windows: PricingWindow[]): number {
  for (let offset = 0; offset < 8; offset++) {
    const dayMs = dayStart + offset * DAY_MS;
    if (isRestDay(dayMs + 12 * 60 * MINUTE_MS)) continue;
    let best = Number.POSITIVE_INFINITY;
    for (const w of windows) {
      const start = dayMs + w.startMin * MINUTE_MS;
      if (start > now && start < best) best = start;
    }
    if (best !== Number.POSITIVE_INFINITY) return best;
  }
  // 兜底：表覆盖之外或异常数据，给出一天后的估计
  return now + DAY_MS;
}

/**
 * 判断某个时刻落在峰时还是谷时。
 *
 * 休息日（周末/节假日）全天空闲；工作日落在 peakWindows 内是标准价。
 * 边界按左闭右开处理：09:00 已经进高峰，12:00 已经回空闲。
 */
export function resolvePricingPhase(now: number, pricing: ModelPricing): PricingPhase {
  const windows = pricing.peakWindows ?? [];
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

  if (!isRestDay(now)) {
    // 每段窗口按「当天轮」和「昨天轮」各试一次，跨零点窗口的凌晨部分才能落到上一轮
    for (const w of windows) {
      const rawSpan = (w.endMin - w.startMin) * MINUTE_MS;
      const span = rawSpan > 0 ? rawSpan : rawSpan + DAY_MS; // 跨零点时终点顺延到次日
      for (const offset of [0, -1]) {
        const start = dayStart + offset * DAY_MS + w.startMin * MINUTE_MS;
        const end = start + span;
        if (now >= start && now < end) {
          return {
            phase: 'peak',
            ratio: 1,
            label: '标准价',
            nextChangeAt: end,
            msUntilChange: end - now,
          };
        }
      }
    }
  }

  const nextStart = nextPeakStartAfter(now, dayStart, windows);
  const ratio = offPeakRatio(pricing);
  return {
    phase: 'offpeak',
    ratio,
    label: `谷时 ${formatDiscount(ratio)} 折`,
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
  const windowsText = (pricing.peakWindows ?? []).map(formatWindowRange).join('、');
  const base = `${pricing.label} · 本地时间${windowsText ? ` 高峰 ${windowsText}` : ''}`;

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
