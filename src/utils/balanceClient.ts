import type { ApiConfig } from '../types';

/**
 * API 余额查询
 *
 * 各家 OpenAI 兼容服务并没有统一的余额接口，这里按 baseUrl 识别厂商，
 * 走各自的端点；识别不出来时自动探测几个常见路径，也允许用户手填自定义接口。
 */

export interface BalanceItem {
  label: string;
  amount: string;
  currency?: string;
}

export interface BalanceResult {
  provider: string;
  endpoint: string;
  items: BalanceItem[];
  note?: string;
  raw?: string;
  checkedAt: number;
  baseUrl: string;
}

export class BalanceQueryError extends Error {
  hint?: string;

  constructor(message: string, hint?: string) {
    super(message);
    this.name = 'BalanceQueryError';
    this.hint = hint;
  }
}

function originOf(baseUrl: string): string {
  try {
    const u = new URL(baseUrl.trim());
    return `${u.protocol}//${u.host}`;
  } catch {
    return baseUrl.trim().replace(/\/+$/, '');
  }
}

function baseOf(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function fmt(v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return v.toFixed(2);
  }
  if (typeof v === 'string' && v.trim() && !Number.isNaN(Number(v))) {
    return Number(v).toFixed(2);
  }
  return String(v ?? '');
}

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

interface ProviderSpec {
  key: string;
  name: string;
  endpoints: (baseUrl: string) => string[];
  parse: (json: unknown) => { items: BalanceItem[]; note?: string } | null;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

const PROVIDERS: ProviderSpec[] = [
  {
    key: 'deepseek',
    name: 'DeepSeek',
    endpoints: (b) => [`${originOf(b)}/user/balance`, `${baseOf(b)}/user/balance`],
    parse: (json) => {
      const j = asRecord(json);
      const infos = Array.isArray(j.balance_infos) ? j.balance_infos : [];
      if (infos.length === 0) return null;
      const items: BalanceItem[] = [];
      for (const raw of infos) {
        const b = asRecord(raw);
        const currency = typeof b.currency === 'string' ? b.currency : undefined;
        if (num(b.total_balance) !== null) {
          items.push({ label: '可用余额', amount: fmt(b.total_balance), currency });
        }
        if (num(b.granted_balance) !== null) {
          items.push({ label: '赠送余额', amount: fmt(b.granted_balance), currency });
        }
        if (num(b.topped_up_balance) !== null) {
          items.push({ label: '充值余额', amount: fmt(b.topped_up_balance), currency });
        }
      }
      return {
        items,
        note: j.is_available === false ? '账户当前不可用（余额不足或未完成实名）' : undefined,
      };
    },
  },
  {
    key: 'openrouter',
    name: 'OpenRouter',
    endpoints: (b) => [`${originOf(b)}/api/v1/credits`, `${baseOf(b)}/credits`],
    parse: (json) => {
      const data = asRecord(asRecord(json).data);
      const total = num(data.total_credits);
      const used = num(data.total_usage);
      if (total === null && used === null) return null;
      const items: BalanceItem[] = [];
      if (total !== null && used !== null) {
        items.push({ label: '剩余额度', amount: fmt(total - used), currency: 'USD' });
        items.push({ label: '总额度', amount: fmt(total), currency: 'USD' });
        items.push({ label: '已用', amount: fmt(used), currency: 'USD' });
      } else if (total !== null) {
        items.push({ label: '总额度', amount: fmt(total), currency: 'USD' });
      }
      return { items };
    },
  },
  {
    key: 'moonshot',
    name: 'Moonshot / Kimi',
    endpoints: (b) => [`${baseOf(b)}/users/me/balance`, `${originOf(b)}/v1/users/me/balance`],
    parse: (json) => {
      const data = asRecord(asRecord(json).data);
      const avail = num(data.available_balance);
      if (avail === null) return null;
      const items: BalanceItem[] = [{ label: '可用余额', amount: fmt(avail), currency: 'CNY' }];
      if (num(data.voucher_balance) !== null) {
        items.push({ label: '代金券', amount: fmt(data.voucher_balance), currency: 'CNY' });
      }
      if (num(data.cash_balance) !== null) {
        items.push({ label: '现金余额', amount: fmt(data.cash_balance), currency: 'CNY' });
      }
      return { items };
    },
  },
  {
    key: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    endpoints: (b) => [`${baseOf(b)}/user/info`, `${originOf(b)}/v1/user/info`],
    parse: (json) => {
      const data = asRecord(asRecord(json).data);
      const total = num(data.totalBalance);
      const charge = num(data.chargeBalance);
      if (total === null && charge === null) return null;
      const items: BalanceItem[] = [];
      if (total !== null) items.push({ label: '总余额', amount: fmt(total), currency: 'CNY' });
      if (charge !== null) items.push({ label: '充值余额', amount: fmt(charge), currency: 'CNY' });
      return { items };
    },
  },
  {
    key: 'openai',
    name: 'OpenAI',
    endpoints: (b) => [`${originOf(b)}/v1/dashboard/billing/credit_grants`],
    parse: (json) => {
      const j = asRecord(json);
      const avail = num(j.total_available);
      if (avail === null) return null;
      return {
        items: [
          { label: '可用额度', amount: fmt(avail), currency: 'USD' },
          { label: '已用', amount: fmt(j.total_used), currency: 'USD' },
          { label: '总额度', amount: fmt(j.total_granted), currency: 'USD' },
        ],
        note: 'OpenAI 该接口已废弃，仅对部分老账户可用；官方现推荐在 platform.openai.com 查看用量。',
      };
    },
  },
];

function detectProvider(baseUrl: string): ProviderSpec | null {
  const url = (baseUrl || '').toLowerCase();
  if (!url) return null;
  if (url.includes('deepseek')) return PROVIDERS[0];
  if (url.includes('openrouter')) return PROVIDERS[1];
  if (url.includes('moonshot') || url.includes('kimi')) return PROVIDERS[2];
  if (url.includes('siliconflow')) return PROVIDERS[3];
  if (url.includes('api.openai.com')) return PROVIDERS[4];
  return null;
}

/** 未知厂商时试探的常见余额路径 */
function genericEndpoints(baseUrl: string): string[] {
  const b = baseOf(baseUrl);
  const o = originOf(baseUrl);
  return [
    `${b}/user/balance`,
    `${b}/credits`,
    `${b}/users/me/balance`,
    `${b}/user/info`,
    `${o}/user/balance`,
    `${o}/v1/credits`,
  ];
}

const INTERESTING_KEY = /(balance|credit|remain|available|quota|amount|grant|used|total)/i;

/** 通用提取：在任意 JSON 里找像余额的数值字段 */
function extractNumericFields(
  value: unknown,
  path = '',
  out: { path: string; amount: number }[] = [],
  depth = 0
): { path: string; amount: number }[] {
  if (out.length >= 8 || depth > 4) return out;
  if (Array.isArray(value)) {
    value.slice(0, 3).forEach((v, i) => extractNumericFields(v, `${path}[${i}]`, out, depth + 1));
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const nextPath = path ? `${path}.${k}` : k;
      const n = num(v);
      if (n !== null && INTERESTING_KEY.test(k)) {
        out.push({ path: nextPath, amount: n });
      } else {
        extractNumericFields(v, nextPath, out, depth + 1);
      }
      if (out.length >= 8) break;
    }
  }
  return out;
}

function genericParse(json: unknown): { items: BalanceItem[]; note?: string } | null {
  const found = extractNumericFields(json);
  if (found.length === 0) return null;
  return {
    items: found.map((f) => ({ label: f.path, amount: fmt(f.amount) })),
    note: '通用解析：字段名直接来自接口返回，仅供参考。',
  };
}

async function requestJson(url: string, apiKey: string, signal?: AbortSignal): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey.trim()) headers['Authorization'] = `Bearer ${apiKey.trim()}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);

  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try {
        const j = JSON.parse(text);
        detail = j?.error?.message || j?.message || detail;
      } catch {
        // keep raw text
      }
      if (res.status === 401 || res.status === 403) {
        throw new BalanceQueryError(
          `鉴权失败（${res.status}）：${detail}`,
          '检查 API Key 是否正确、是否有该接口的权限。部分服务需要单独的账户密钥而非推理密钥。'
        );
      }
      if (res.status === 404) {
        throw new BalanceQueryError(`接口不存在（404）：${url}`, '该服务可能不提供余额查询接口。');
      }
      throw new BalanceQueryError(`查询失败（${res.status}）：${detail}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new BalanceQueryError('接口返回的不是 JSON，无法解析余额');
    }
  } catch (err) {
    if (err instanceof BalanceQueryError) throw err;
    if ((err as Error)?.name === 'AbortError') {
      throw new BalanceQueryError('查询超时（15 秒）', '检查网络或接口地址是否可达。');
    }
    throw new BalanceQueryError(
      '请求被拦截或网络不通',
      '常见原因：浏览器跨域（CORS）被服务端拒绝，或本地网络无法访问该接口。'
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function fetchBalance(params: {
  apiConfig: ApiConfig;
  signal?: AbortSignal;
}): Promise<BalanceResult> {
  const { apiConfig, signal } = params;
  const baseUrl = (apiConfig.baseUrl || '').trim();
  if (!baseUrl) {
    throw new BalanceQueryError('还没填 API Base URL');
  }
  if (!apiConfig.apiKey.trim()) {
    throw new BalanceQueryError('还没填 API Key', '余额接口需要密钥鉴权。');
  }

  const custom = (apiConfig.balanceUrl || '').trim();
  const spec = detectProvider(baseUrl);
  const candidates = custom ? [custom] : spec ? spec.endpoints(baseUrl) : genericEndpoints(baseUrl);

  let lastError: BalanceQueryError | null = null;
  for (const url of candidates) {
    try {
      const json = await requestJson(url, apiConfig.apiKey, signal);
      const parsed = (spec?.parse ?? genericParse)(json);
      if (!parsed || parsed.items.length === 0) {
        lastError = new BalanceQueryError(
          '接口有响应，但没找到余额字段',
          '可以在下方填写自定义余额接口，或直接到服务商控制台查看。'
        );
        continue;
      }
      return {
        provider: custom ? '自定义接口' : (spec?.name ?? '未知服务'),
        endpoint: url,
        items: parsed.items,
        note: parsed.note,
        raw: JSON.stringify(json).slice(0, 1200),
        checkedAt: Date.now(),
        baseUrl,
      };
    } catch (err) {
      lastError = err instanceof BalanceQueryError ? err : new BalanceQueryError(String(err));
      // 鉴权失败没必要再试其他路径
      if (/鉴权失败/.test(lastError.message)) break;
    }
  }

  throw (
    lastError ??
    new BalanceQueryError(
      '没找到可用的余额接口',
      '这家服务可能不开放余额查询。可以到服务商控制台查看，或在下方填写自定义接口地址。'
    )
  );
}

/** 全部候选地址都是 404 时，给出更直白的结论 */
export function normalizeBalanceError(err: unknown): BalanceQueryError {
  if (err instanceof BalanceQueryError) {
    if (/接口不存在|404/.test(err.message)) {
      return new BalanceQueryError(
        '这家服务没有公开的余额查询接口',
        '可以到服务商控制台查看余额，或展开「自定义余额接口」填写正确的地址。'
      );
    }
    return err;
  }
  return new BalanceQueryError(err instanceof Error ? err.message : '查询余额失败');
}

export function currencySymbol(currency?: string): string {
  if (!currency) return '';
  const c = currency.toUpperCase();
  if (c === 'CNY' || c === 'RMB') return '¥';
  if (c === 'USD') return '$';
  return `${currency} `;
}

export function formatBalanceTime(ts: number): string {
  const d = new Date(ts);
  const now = Date.now();
  const diff = now - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  return d.toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
