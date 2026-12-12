/**
 * 峰谷定价价目表
 *
 * 只收录官方明确给出「错峰时段 + 谷时单价」的模型，单价统一按美元 / 百万 token 录入，
 * 与上下文成本估算的既有口径一致。价目表随版本内置更新、不做远程拉取：
 * 客户端 CSP 收得很紧，为一份价目表放开新的域名不划算，离线用户也用不上。
 *
 * windows 的语义是「峰时（标准价）窗口」：只有落在这些窗口内才是标准价，
 * 其余时间——包括夜间、周末与中国法定节假日——都是谷时半价。
 */

export type PricingCurrency = 'USD' | 'CNY';

export interface TokenPrice {
  /** 每百万输入 token 的单价（缓存未命中口径） */
  inPerM: number;
  /** 每百万输出 token 的单价 */
  outPerM: number;
}

export interface PricingWindow {
  /** 峰时起点：本地当天 0 点起的分钟数（按设备时区解释） */
  startMin: number;
  /** 峰时终点：分钟数 */
  endMin: number;
  /** 时段展示标签，例如「高峰时段」 */
  label: string;
}

export interface ModelPricing {
  /** 展示用档位名 */
  label: string;
  currency: PricingCurrency;
  /** 峰时（标准价）单价 */
  peak: TokenPrice;
  /** 谷时单价；缺省表示该模型没有错峰优惠 */
  offPeak?: TokenPrice;
  /**
   * 峰时时段（本地分钟数）；落在其中的时间是标准价，
   * 其余时间（含周末与法定节假日）按谷时价。缺省表示全天标准价。
   */
  peakWindows?: PricingWindow[];
  /** 官方价目原始时区；界面展示与峰谷判定统一按设备本地时区 */
  timezone: string;
  /** 价目表更新时间（YYYY-MM） */
  updatedAt: string;
  /** 来源说明，展示在设置页 */
  source: string;
}

/** DeepSeek 现行规则：工作日 9:00–12:00、14:00–18:00 为高峰，其余全天空闲（半价） */
const DEEPSEEK_PEAK_WINDOWS: PricingWindow[] = [
  { startMin: 9 * 60, endMin: 12 * 60, label: '高峰时段' },
  { startMin: 14 * 60, endMin: 18 * 60, label: '高峰时段' },
];

/**
 * 价目表：按顺序首个命中生效，更具体的型号要排在同族通用规则前面。
 * 新增厂商时照着 `peakWindows` 填峰时段（分钟数）即可。
 */
const PRICING_TABLE: ReadonlyArray<{ match: RegExp; pricing: ModelPricing }> = [
  {
    match: /deepseek-(reasoner|r1|v4-pro)/,
    pricing: {
      label: 'DeepSeek 推理档错峰价',
      currency: 'USD',
      peak: { inPerM: 1.32, outPerM: 3.96 },
      offPeak: { inPerM: 0.66, outPerM: 1.98 },
      peakWindows: DEEPSEEK_PEAK_WINDOWS,
      timezone: 'Asia/Shanghai',
      updatedAt: '2026-12',
      source: 'DeepSeek 官方价目 · 高峰为工作日 9:00–12:00、14:00–18:00，其余全天空闲半价（按本机时区显示）',
    },
  },
  {
    match: /deepseek-(chat|v3|flash)/,
    pricing: {
      label: 'DeepSeek 主力档错峰价',
      currency: 'USD',
      peak: { inPerM: 0.3, outPerM: 1.2 },
      offPeak: { inPerM: 0.15, outPerM: 0.6 },
      peakWindows: DEEPSEEK_PEAK_WINDOWS,
      timezone: 'Asia/Shanghai',
      updatedAt: '2026-12',
      source: 'DeepSeek 官方价目 · 高峰为工作日 9:00–12:00、14:00–18:00，其余全天空闲半价（按本机时区显示）',
    },
  },
];

/**
 * 按模型名查价目表。
 *
 * 调用方要先自己排除本地推理（本地跑的 deepseek 也不该按云端价算钱），
 * 这里只看名字，命中不了就返回 null，由调用方回落到通用估算档。
 */
export function resolveModelPricing(model: string): ModelPricing | null {
  const name = (model || '').trim().toLowerCase();
  if (!name) return null;
  const hit = PRICING_TABLE.find((entry) => entry.match.test(name));
  return hit ? hit.pricing : null;
}

/** 谷时相对峰时的价格比例（0.5 = 五折）；没有谷时价时返回 1 */
export function offPeakRatio(pricing: ModelPricing): number {
  if (!pricing.offPeak || pricing.peak.inPerM <= 0) return 1;
  return pricing.offPeak.inPerM / pricing.peak.inPerM;
}
