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
  isRestDay,
  localMinuteOfDay,
  resolvePricingPhase,
} from '../src/utils/pricingClock.ts';

/**
 * 以本机时区的墙钟时刻构造时间戳。
 * 峰谷判定跟随设备本地时区，这样断言在任何 TZ 的运行环境下都成立。
 */
const at = (date: string, hms: string) => new Date(`${date}T${hms}`).getTime();

/** 2026-12-14 是周一（工作日），12-12/13 是周末 */
const MON = '2026-12-14';
const TUE = '2026-12-15';
const SAT = '2026-12-12';

const baseApiConfig: ApiConfig = {
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-chat',
  temperature: 0.7,
  maxTokens: 1000,
  contextWindow: 20,
  systemDirective: '',
};

test('pricingCatalog: 按模型名命中错峰价目，未收录返回 null', () => {
  const chat = resolveModelPricing('deepseek-chat');
  assert.ok(chat, 'deepseek-chat 应有错峰价目');
  assert.equal(chat?.peak.inPerM, 0.3);
  assert.equal(offPeakRatio(chat!), 0.5);
  // 现行规则：工作日 9:00–12:00、14:00–18:00 为高峰
  assert.deepEqual(
    chat?.peakWindows?.map((w) => [w.startMin, w.endMin]),
    [
      [540, 720],
      [840, 1080],
    ]
  );

  const reasoner = resolveModelPricing('deepseek-reasoner');
  assert.ok(reasoner);
  assert.equal(offPeakRatio(reasoner!), 0.5);

  // 前缀/别名也要能命中
  assert.ok(resolveModelPricing('DeepSeek-V3.2'));
  assert.equal(resolveModelPricing('gpt-4o-mini'), null);
  assert.equal(resolveModelPricing(''), null);
});

test('pricingClock: 工作日峰谷按 9:00–12:00、14:00–18:00 左闭右开', () => {
  const pricing = resolveModelPricing('deepseek-chat')!;

  const beforeNine = resolvePricingPhase(at(MON, '08:59:00'), pricing);
  assert.equal(beforeNine.phase, 'offpeak');
  assert.equal(beforeNine.msUntilChange, 60_000);
  assert.equal(beforeNine.nextChangeAt, at(MON, '09:00:00'));

  const atNine = resolvePricingPhase(at(MON, '09:00:00'), pricing);
  assert.equal(atNine.phase, 'peak');
  assert.equal(atNine.ratio, 1);
  assert.equal(atNine.label, '标准价');
  assert.equal(atNine.msUntilChange, 3 * 60 * 60 * 1000);
  assert.equal(atNine.nextChangeAt, at(MON, '12:00:00'));

  const atNoon = resolvePricingPhase(at(MON, '12:00:00'), pricing);
  assert.equal(atNoon.phase, 'offpeak');
  assert.equal(atNoon.msUntilChange, 2 * 60 * 60 * 1000);

  const atTwo = resolvePricingPhase(at(MON, '14:00:00'), pricing);
  assert.equal(atTwo.phase, 'peak');

  const atSix = resolvePricingPhase(at(MON, '18:00:00'), pricing);
  assert.equal(atSix.phase, 'offpeak');
  // 下一段高峰在明天 09:00，正好 15 小时
  assert.equal(atSix.msUntilChange, 15 * 60 * 60 * 1000);
  assert.equal(atSix.nextChangeAt, at(TUE, '09:00:00'));
});

test('pricingClock: 周末全天谷时，倒计时跨周跳到下周一', () => {
  const pricing = resolveModelPricing('deepseek-chat')!;

  const saturdayMorning = resolvePricingPhase(at(SAT, '10:00:00'), pricing);
  assert.equal(saturdayMorning.phase, 'offpeak');
  assert.equal(saturdayMorning.label, '谷时 5 折');
  // 周六 10:00 → 周一 09:00，共 47 小时
  assert.equal(saturdayMorning.msUntilChange, 47 * 60 * 60 * 1000);
  assert.equal(saturdayMorning.nextChangeAt, at(MON, '09:00:00'));

  // 用户截图场景：周六深夜仍是谷时，不该出现「距半价」
  const saturdayNight = resolvePricingPhase(at(SAT, '23:52:00'), pricing);
  assert.equal(saturdayNight.phase, 'offpeak');
  const chip = buildPeakOffPeakChip(pricing, saturdayNight);
  assert.equal(chip?.offPeak, true);
  assert.match(chip?.label ?? '', /^谷时 5 折 · 33h8m$/);
});

test('pricingClock: 法定节假日全天空闲，调休上班日按工作日算', () => {
  const pricing = resolveModelPricing('deepseek-chat')!;
  assert.equal(isRestDay(at('2027-01-01', '10:00:00')), true);
  assert.equal(isRestDay(at('2027-02-10', '10:00:00')), true); // 春节假期
  // 2027-01-31 是周日但调休上班
  assert.equal(isRestDay(at('2027-01-31', '10:00:00')), false);

  const holiday = resolvePricingPhase(at('2027-01-01', '10:00:00'), pricing);
  assert.equal(holiday.phase, 'offpeak');

  const workSwap = resolvePricingPhase(at('2027-01-31', '10:00:00'), pricing);
  assert.equal(workSwap.phase, 'peak');
  assert.equal(workSwap.msUntilChange, 2 * 60 * 60 * 1000);
});

test('pricingClock: 跨零点峰时窗口也能覆盖前后半夜', () => {
  const pricing: ModelPricing = {
    label: '测试跨零点',
    currency: 'USD',
    peak: { inPerM: 1, outPerM: 2 },
    offPeak: { inPerM: 0.5, outPerM: 1 },
    peakWindows: [{ startMin: 22 * 60, endMin: 2 * 60, label: '高峰时段' }],
    timezone: 'Asia/Shanghai',
    updatedAt: '2026-12',
    source: '测试价目',
  };

  const lateNight = resolvePricingPhase(at(MON, '23:00:00'), pricing);
  assert.equal(lateNight.phase, 'peak');
  assert.equal(lateNight.nextChangeAt, at(TUE, '02:00:00'));
  assert.equal(lateNight.msUntilChange, 3 * 60 * 60 * 1000);

  const earlyMorning = resolvePricingPhase(at(TUE, '01:00:00'), pricing);
  assert.equal(earlyMorning.phase, 'peak');
  assert.equal(earlyMorning.nextChangeAt, at(TUE, '02:00:00'));
  assert.equal(earlyMorning.msUntilChange, 60 * 60 * 1000);

  const noon = resolvePricingPhase(at(TUE, '12:00:00'), pricing);
  assert.equal(noon.phase, 'offpeak');
  assert.equal(noon.msUntilChange, 10 * 60 * 60 * 1000);
});

test('pricingClock: 没有峰时配置时恒为标准价且不倒计时', () => {
  const flat: ModelPricing = { ...resolveModelPricing('deepseek-chat')!, peakWindows: undefined, offPeak: undefined };
  const phase = resolvePricingPhase(at(MON, '23:00:00'), flat);
  assert.equal(phase.phase, 'peak');
  assert.equal(phase.msUntilChange, Number.POSITIVE_INFINITY);
  assert.equal(buildPeakOffPeakChip(flat, phase), null);
});

test('pricingClock: 换算跟随设备本地时区', () => {
  assert.equal(localMinuteOfDay(at(MON, '08:30:00')), 510);
  // 同一个 UTC 时间戳，分钟数等于本机墙钟读数（而不是写死的 +08:00）
  const utc = Date.parse('2026-01-05T00:30:00Z');
  const wall = new Date(utc);
  assert.equal(localMinuteOfDay(utc), wall.getHours() * 60 + wall.getMinutes());
  assert.equal(formatMinuteOfDay(30), '00:30');
  assert.equal(formatMinuteOfDay(1440), '00:00');
  assert.equal(formatWindowRange({ startMin: 540, endMin: 720, label: '' }), '09:00–12:00');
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

  const offPeak = buildPeakOffPeakChip(pricing, resolvePricingPhase(at(SAT, '12:00:00'), pricing));
  assert.ok(offPeak);
  assert.equal(offPeak?.offPeak, true);
  assert.equal(offPeak?.shortLabel, '5 折');
  assert.match(offPeak?.label ?? '', /^谷时 5 折 · 45h$/);

  // 峰时 09:30 离出峰还有 2.5 小时，不打扰
  assert.equal(buildPeakOffPeakChip(pricing, resolvePricingPhase(at(MON, '09:30:00'), pricing)), null);

  const nearEnd = buildPeakOffPeakChip(pricing, resolvePricingPhase(at(MON, '11:30:00'), pricing));
  assert.ok(nearEnd);
  assert.equal(nearEnd?.offPeak, false);
  assert.equal(nearEnd?.shortLabel, undefined);
  assert.match(nearEnd?.label ?? '', /^距半价 30m$/);

  const boundary = buildPeakOffPeakChip(pricing, resolvePricingPhase(at(MON, '17:30:00'), pricing));
  assert.match(boundary?.label ?? '', /^距半价 30m$/);
});

test('estimateContextCost: 峰谷双价与当日省下的钱', () => {
  const atPeak = estimateContextCost({
    inputTokens: 1_000_000,
    outputTokensEst: 1_000_000,
    apiConfig: baseApiConfig,
    now: at(MON, '10:00:00'),
  });
  assert.equal(atPeak.peakOffPeak?.phase, 'peak');
  assert.ok(Math.abs((atPeak.peakOffPeak?.peakRound ?? 0) - 1.5) < 1e-9);
  assert.ok(Math.abs((atPeak.peakOffPeak?.offPeakRound ?? 0) - 0.75) < 1e-9);
  assert.equal(atPeak.roundUsd, atPeak.peakOffPeak?.peakRound);
  assert.equal(atPeak.peakOffPeak?.savedRound, 0);
  assert.match(atPeak.tierLabel, /标准价/);

  // 工作日午休 12:30 是谷时
  const atDawn = estimateContextCost({
    inputTokens: 1_000_000,
    outputTokensEst: 1_000_000,
    apiConfig: baseApiConfig,
    now: at(MON, '12:30:00'),
  });
  assert.equal(atDawn.peakOffPeak?.phase, 'offpeak');
  assert.ok(Math.abs(atDawn.roundUsd - 0.75) < 1e-9);
  assert.ok(Math.abs((atDawn.peakOffPeak?.savedRound ?? 0) - 0.75) < 1e-9);
  assert.ok(Math.abs(atDawn.hundredRoundsUsd - 75) < 1e-9);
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
