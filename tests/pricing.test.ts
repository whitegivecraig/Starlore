import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiConfig } from '../src/types/index.ts';
import { estimateContextCost } from '../src/utils/contextDiagnostics.ts';
import { offPeakRatio, resolveModelPricing } from '../src/utils/pricingCatalog.ts';
import type { ModelPricing } from '../src/utils/pricingCatalog.ts';
import {
  buildPeakOffPeakChip,
  formatMinuteOfDay,
  formatRemainingLong,
  formatRemainingShort,
  formatWindowRange,
  localMinuteOfDay,
  resolvePricingPhase,
} from '../src/utils/pricingClock.ts';

/**
 * 以本机时区的墙钟时刻（HH:mm:ss）构造时间戳。
 * 峰谷判定跟随设备本地时区，这样断言在任何 TZ 的运行环境下都成立。
 */
const at = (hms: string, dayOffset = 0) => {
  const [h, m, s] = hms.split(':').map(Number);
  return new Date(2026, 0, 5 + dayOffset, h, m, s).getTime();
};

const baseApiConfig: ApiConfig = {
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-chat',
  temperature: 0.7,
  maxTokens: 1000,
  contextWindow: 20,
  systemDirective: '',
};

const crossMidnight: ModelPricing = {
  label: '测试跨零点',
  currency: 'USD',
  peak: { inPerM: 1, outPerM: 2 },
  offPeak: { inPerM: 0.5, outPerM: 1 },
  windows: [{ startMin: 22 * 60, endMin: 2 * 60, label: '谷时 5 折' }],
  timezone: 'Asia/Shanghai',
  updatedAt: '2026-12',
  source: '测试价目',
};

test('pricingCatalog: 按模型名命中错峰价目，未收录返回 null', () => {
  const chat = resolveModelPricing('deepseek-chat');
  assert.ok(chat, 'deepseek-chat 应有错峰价目');
  assert.equal(chat?.peak.inPerM, 0.28);
  assert.equal(offPeakRatio(chat!), 0.5);

  const reasoner = resolveModelPricing('deepseek-reasoner');
  assert.ok(reasoner);
  assert.equal(offPeakRatio(reasoner!), 0.25);

  // 前缀/别名也要能命中
  assert.ok(resolveModelPricing('DeepSeek-V3.2'));
  assert.equal(resolveModelPricing('gpt-4o-mini'), null);
  assert.equal(resolveModelPricing(''), null);
});

test('pricingClock: 谷时边界按左闭右开，卡在 00:30 / 08:30 也不飘', () => {
  const pricing = resolveModelPricing('deepseek-chat')!;

  const beforeStart = resolvePricingPhase(at('00:29:00'), pricing);
  assert.equal(beforeStart.phase, 'peak');
  assert.equal(beforeStart.msUntilChange, 60_000);
  assert.equal(beforeStart.nextChangeAt, at('00:30:00'));

  const atStart = resolvePricingPhase(at('00:30:00'), pricing);
  assert.equal(atStart.phase, 'offpeak');
  assert.equal(atStart.ratio, 0.5);
  assert.equal(atStart.msUntilChange, 8 * 60 * 60 * 1000);

  const beforeEnd = resolvePricingPhase(at('08:29:00'), pricing);
  assert.equal(beforeEnd.phase, 'offpeak');
  assert.equal(beforeEnd.msUntilChange, 60_000);

  const atEnd = resolvePricingPhase(at('08:30:00'), pricing);
  assert.equal(atEnd.phase, 'peak');
  // 下一次谷时是次日 00:30，正好 16 小时
  assert.equal(atEnd.msUntilChange, 16 * 60 * 60 * 1000);
  assert.equal(atEnd.nextChangeAt, at('00:30:00') + 24 * 60 * 60 * 1000);
});

test('pricingClock: 跨零点窗口能被前后各铺一天覆盖', () => {
  const lateNight = resolvePricingPhase(at('23:00:00'), crossMidnight);
  assert.equal(lateNight.phase, 'offpeak');
  assert.equal(lateNight.nextChangeAt, at('02:00:00') + 24 * 60 * 60 * 1000);
  assert.equal(lateNight.msUntilChange, 3 * 60 * 60 * 1000);

  // 凌晨这一段属于「昨天 22:00」起的那一轮
  const earlyMorning = resolvePricingPhase(at('01:00:00'), crossMidnight);
  assert.equal(earlyMorning.phase, 'offpeak');
  assert.equal(earlyMorning.nextChangeAt, at('02:00:00'));
  assert.equal(earlyMorning.msUntilChange, 60 * 60 * 1000);

  const noon = resolvePricingPhase(at('12:00:00'), crossMidnight);
  assert.equal(noon.phase, 'peak');
  assert.equal(noon.msUntilChange, 10 * 60 * 60 * 1000);
});

test('pricingClock: 多段窗口取最近的一段切换点', () => {
  const pricing: ModelPricing = {
    ...crossMidnight,
    windows: [
      { startMin: 60, endMin: 120, label: '谷时 A' },
      { startMin: 600, endMin: 660, label: '谷时 B' },
    ],
  };

  const beforeFirst = resolvePricingPhase(at('00:30:00'), pricing);
  assert.equal(beforeFirst.phase, 'peak');
  assert.equal(beforeFirst.msUntilChange, 30 * 60 * 1000);

  const inSecond = resolvePricingPhase(at('10:30:00'), pricing);
  assert.equal(inSecond.phase, 'offpeak');
  assert.equal(inSecond.label, '谷时 B');
  assert.equal(inSecond.msUntilChange, 30 * 60 * 1000);
});

test('pricingClock: 没有时段配置时恒为标准价且不倒计时', () => {
  const flat: ModelPricing = { ...crossMidnight, windows: undefined, offPeak: undefined };
  const phase = resolvePricingPhase(at('23:00:00'), flat);
  assert.equal(phase.phase, 'peak');
  assert.equal(phase.msUntilChange, Number.POSITIVE_INFINITY);
  assert.equal(buildPeakOffPeakChip(flat, phase), null);
});

test('pricingClock: 换算跟随设备本地时区', () => {
  assert.equal(localMinuteOfDay(at('08:30:00')), 510);
  // 同一个 UTC 时间戳，分钟数等于本机墙钟读数（而不是写死的 +08:00）
  const utc = Date.parse('2026-01-05T00:30:00Z');
  const wall = new Date(utc);
  assert.equal(localMinuteOfDay(utc), wall.getHours() * 60 + wall.getMinutes());
  assert.equal(formatMinuteOfDay(30), '00:30');
  assert.equal(formatMinuteOfDay(1440), '00:00');
  assert.equal(formatWindowRange({ startMin: 30, endMin: 510, label: '' }), '00:30–08:30');
});

test('pricingClock: 倒计时文案短长两版', () => {
  const twoHours14 = (2 * 60 + 14) * 60 * 1000;
  assert.equal(formatRemainingShort(twoHours14), '2h14m');
  assert.equal(formatRemainingShort(14 * 60 * 1000), '14m');
  assert.equal(formatRemainingShort(2 * 60 * 60 * 1000), '2h');
  assert.equal(formatRemainingShort(0), '即将切换');
  assert.equal(formatRemainingLong(twoHours14), '2 小时 14 分钟');
  assert.equal(formatRemainingLong(90 * 60 * 1000), '1 小时 30 分钟');
  assert.equal(formatRemainingLong(30 * 60 * 1000), '30 分钟');
});

test('pricingChip: 谷时亮折扣，峰时只在两小时内提示', () => {
  const pricing = resolveModelPricing('deepseek-chat')!;

  const offPeak = buildPeakOffPeakChip(pricing, resolvePricingPhase(at('02:00:00'), pricing));
  assert.ok(offPeak);
  assert.equal(offPeak?.offPeak, true);
  assert.equal(offPeak?.shortLabel, '5 折');
  assert.match(offPeak?.label ?? '', /^谷时 5 折 · 6h30m$/);

  // 正午离次日谷时还有 12.5 小时，不打扰
  assert.equal(buildPeakOffPeakChip(pricing, resolvePricingPhase(at('12:00:00'), pricing)), null);

  const lateNight = buildPeakOffPeakChip(pricing, resolvePricingPhase(at('23:00:00'), pricing));
  assert.ok(lateNight);
  assert.equal(lateNight?.offPeak, false);
  assert.equal(lateNight?.shortLabel, undefined);
  assert.match(lateNight?.label ?? '', /^距半价 1h30m$/);

  const boundary = buildPeakOffPeakChip(pricing, resolvePricingPhase(at('00:00:00'), pricing));
  assert.match(boundary?.label ?? '', /^距半价 30m$/);
});

test('estimateContextCost: 峰谷双价与当日省下的钱', () => {
  const atNoon = estimateContextCost({
    inputTokens: 1_000_000,
    outputTokensEst: 1_000_000,
    apiConfig: baseApiConfig,
    now: at('12:00:00'),
  });
  assert.equal(atNoon.peakOffPeak?.phase, 'peak');
  assert.ok(Math.abs((atNoon.peakOffPeak?.peakRound ?? 0) - 0.7) < 1e-9);
  assert.ok(Math.abs((atNoon.peakOffPeak?.offPeakRound ?? 0) - 0.35) < 1e-9);
  assert.equal(atNoon.roundUsd, atNoon.peakOffPeak?.peakRound);
  assert.equal(atNoon.peakOffPeak?.savedRound, 0);
  assert.match(atNoon.tierLabel, /标准价/);

  const atDawn = estimateContextCost({
    inputTokens: 1_000_000,
    outputTokensEst: 1_000_000,
    apiConfig: baseApiConfig,
    now: at('02:00:00'),
  });
  assert.equal(atDawn.peakOffPeak?.phase, 'offpeak');
  assert.ok(Math.abs(atDawn.roundUsd - 0.35) < 1e-9);
  assert.ok(Math.abs((atDawn.peakOffPeak?.savedRound ?? 0) - 0.35) < 1e-9);
  assert.ok(Math.abs(atDawn.hundredRoundsUsd - 35) < 1e-9);
  assert.match(atDawn.tierLabel, /谷时 5 折/);
});

test('estimateContextCost: 本地推理与未收录模型都不出峰谷段', () => {
  const local = estimateContextCost({
    inputTokens: 5000,
    apiConfig: { ...baseApiConfig, baseUrl: 'http://127.0.0.1:1234/v1' },
  });
  assert.equal(local.isLocal, true);
  assert.equal(local.roundUsd, 0);
  assert.equal(local.peakOffPeak, undefined);

  const unpriced = estimateContextCost({
    inputTokens: 5000,
    apiConfig: { ...baseApiConfig, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  });
  assert.equal(unpriced.isLocal, false);
  assert.equal(unpriced.peakOffPeak, undefined);
  assert.ok(unpriced.roundUsd > 0);
});
