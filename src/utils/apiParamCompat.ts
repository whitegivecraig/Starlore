import type { ApiConfig, LlmProtocol } from '../types/index.ts';
import { clipApiErrorDetail } from './apiRequestGuard.ts';

/**
 * 跨模型 API 请求参数兼容层。
 *
 * 主流模型及中转站自定义别名（Kimi K2.5/K3、OpenAI o1/o3/o4/gpt-5、Claude 4.x/5.x、
 * Gemini 2.5/3 Pro、DeepSeek R1/V4、GLM-5.x、Qwen3/QwQ、MiniMax M2 等）常在 HTTP 400 中拒绝特定字段：
 * 1. `temperature` 仅允许固定值（如 Kimi `k3`：`only 1 is allowed`）或完全不支持
 * 2. `max_tokens` 被拒，要求改用 `max_completion_tokens`（OpenAI o1/o3/o4/gpt-5）
 * 3. `temperature` 与 `top_p` 互斥（Anthropic Claude 新模型）
 * 4. 思考控制字段被拒（`reasoning_effort: 'none'`、`thinking.type=disabled`、`enable_thinking`、
 *    `chat_template_kwargs`、`thinkingConfig.thinkingBudget=0`、`reasoning`、`think`）
 * 5. 可选采样/惩罚字段被拒（`top_p`、`top_k`、`min_p`、`presence_penalty`、`frequency_penalty`、
 *    `repeat_penalty`、`repetition_penalty`、`repeat_last_n`、`dry_*`）
 *
 * 因中转站常自定义模型别名，单靠模型名前缀无法穷举。这里统一采用：
 * 「报错精确解析 + 有限原地重试（最多 4 次）+ 会话级规则缓存」，
 * 首次遇 400 自动修正到通，后续同接口/同模型首包即带兼容参数，零额外 400 往返。
 */
export type ApiParamCompatRule =
  | { kind: 'fixed_temperature'; value: number }
  | { kind: 'omit_field'; field: string }
  | { kind: 'rename_max_tokens' }
  | { kind: 'no_assistant_prefill' };

const MAX_CACHE_ENTRIES = 128;
const MAX_COMPAT_RETRIES = 4;
const ruleCache = new Map<string, ApiParamCompatRule[]>();

const FIXED_TEMP_PATTERNS: RegExp[] = [
  /only\s+(?:the\s+)?(?:default\s*)?\(\s*(\d+(?:\.\d+)?)\s*\)\s*(?:value\s+)?is\s+(?:supported|allowed)/i,
  /only\s+(?:temperature\s*(?:=|of|value)?\s*)?(\d+(?:\.\d+)?)\s+(?:is|are)\s+(?:allowed|supported|accepted|permitted)/i,
  /only\s+(?:supports?|allows?|accepts?)\s+temperature\s*(?:=|of|:|to be)?\s*(\d+(?:\.\d+)?)/i,
  /temperature\s+(?:must|should|can\s+only)\s+(?:be|equal|be\s+set\s+to)\s*(?:=|:)?\s*(\d+(?:\.\d+)?)(?!\s*(?:and|to|or|-|<=|>=|<|>))/i,
  /temperature\s+(?:is\s+fixed\s+(?:at|to)|only\s+(?:supports?|allows?|accepts?))\s*(?:=|:)?\s*(\d+(?:\.\d+)?)/i,
  /\b(?:supported|allowed|valid)\s+value\s*(?:for\s+['"`]?temperature['"`]?\s*)?(?:is|:|=)\s*(\d+(?:\.\d+)?)/i,
  /\bexpected\s+(?:temperature\s+(?:to\s+be|=|:)\s*)?(\d+(?:\.\d+)?)/i,
  /(?:仅|只)(?:支持|允许)(?:将|把)?\s*temperature\s*(?:设为|设置为|为|=|:)?\s*(\d+(?:\.\d+)?)/i,
  /temperature\s*(?:参数)?(?:仅|只)(?:支持|允许|接受)(?:设为|设置为|为|=|:)?\s*(\d+(?:\.\d+)?)/i,
  /温度(?:参数)?(?:仅|只)(?:支持|允许|接受)(?:设为|设置为|为|=|:)?\s*(\d+(?:\.\d+)?)/i,
];

const RANGE_GUARD_RE =
  /\b(?:between|range|from|at\s+least|at\s+most|less\s+than|greater\s+than|below|above)\b|\[\s*\d+\s*,\s*\d+\s*\]/i;

/** 允许通过 400 报错自动移除的非核心可选参数白名单（绝不含 model/messages/max_tokens） */
const REMOVABLE_OPTIONAL_FIELDS = [
  'temperature',
  'top_p',
  'topP',
  'top_k',
  'topK',
  'min_p',
  'presence_penalty',
  'frequency_penalty',
  'repeat_penalty',
  'repetition_penalty',
  'repeat_last_n',
  'dry_multiplier',
  'dry_base',
  'dry_allowed_length',
  'dry_penalty_last_n',
  'reasoning_effort',
  'chat_template_kwargs',
  'enable_thinking',
  'thinkingConfig',
  'thinking',
  'reasoning',
  'think',
] as const;

const GEMINI_CONFIG_FIELDS = new Set(['temperature', 'topP', 'topK', 'thinkingConfig']);

function isValidTemperatureNumber(n: number): boolean {
  return Number.isFinite(n) && n >= 0 && n <= 2;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fieldRejectionRegex(field: string): RegExp[] {
  const f = escapeRegExp(field);
  return [
    new RegExp(`unsupported\\s+(?:request\\s+)?(?:param(?:eter)?|field|argument)[^.\\n]{0,36}\\b${f}\\b`, 'i'),
    new RegExp(`unrecognized\\s+(?:request\\s+)?(?:param(?:eter)?|field|argument)(?:\\s+supplied)?[^.\\n]{0,36}\\b${f}\\b`, 'i'),
    new RegExp(`\\b${f}\\b[^.\\n]{0,48}\\b(?:is\\s+not\\s+supported|not\\s+supported|unsupported|cannot\\s+be\\s+disabled|is\\s+not\\s+allowed|not\\s+allowed|not\\s+permitted|forbidden|is\\s+deprecated|extra\\s+inputs?\\s+are\\s+not\\s+permitted)\\b`, 'i'),
    new RegExp(`\\b(?:does\\s+not|doesn't|do\\s+not)\\s+support\\s+(?:the\\s+)?(?:param(?:eter)?|field)?\\s*['"\`]?${f}['"\`]?`, 'i'),
    new RegExp(`\\b(?:unexpected|unknown|unrecognized|extra|invalid|disallowed)\\s+(?:request\\s+)?(?:param(?:eter)?|field|argument|input|property|keyword)\\b[^.\\n]{0,40}\\b${f}\\b`, 'i'),
    new RegExp(`['"\`]${f}['"\`]\\s*(?:is\\s+)?(?:invalid|unsupported|not\\s+supported|unknown|unexpected|unrecognized|forbidden)`, 'i'),
    // 中文报错（国内 One-API / New-API / 魔改中转站）
    new RegExp(`不支持(?:的)?(?:参数|字段)?[：:\\s'"\`]{0,4}${f}\\b`, 'i'),
    new RegExp(`未知(?:的)?(?:参数|字段)[：:\\s'"\`]{0,4}${f}\\b`, 'i'),
    new RegExp(`\\b${f}\\b[^\\n。；;]{0,16}(?:不支持|不被支持|无法关闭|不能关闭|不可用|未受支持)`, 'i'),
  ];
}

function mentionsInvalidNoneReasoning(text: string): boolean {
  return (
    /invalid\s+value\s*:\s*['"`]?none['"`]?/i.test(text) &&
    /(?:reasoning|effort|'low'|"low"|minimal|medium|high)/i.test(text)
  );
}

/** 解开中转站嵌套 JSON 字符串里的转义引号（如 LiteLLM / New-API 套壳报错） */
function normalizeErrorDetailForMatch(detail: string): string {
  return (detail || '')
    .trim()
    .replace(/\\+"/g, '"')
    .replace(/\\+'/g, "'");
}

/**
 * 解析 HTTP 400 / 422 的参数兼容性报错；无法明确判定则返回 null。
 * 注意：可传入当前 payload 辅助消歧（例如 `Invalid value: 'none'` 仅在请求确实携带了 `reasoning_effort` 时生效）。
 */
export function parseApiParamCompatError(
  status: number,
  detail: string,
  payload?: Record<string, unknown>
): ApiParamCompatRule | null {
  if (status !== 400 && status !== 422) return null;
  const text = normalizeErrorDetailForMatch(detail);
  if (!text) return null;

  // 1) max_tokens -> max_completion_tokens（OpenAI o1/o3/o4/gpt-5 及严格中转）
  if (
    /max_completion_tokens/i.test(text) &&
    /max_tokens/i.test(text) &&
    /(?:use|instead|unsupported|not\s+supported|deprecated|in\s+favor\s+of|请使用|改用|不支持)/i.test(text)
  ) {
    return { kind: 'rename_max_tokens' };
  }

  // 2) temperature 与 top_p 互斥（Anthropic Claude 4.x/5.x 及兼容层）
  if (
    /temperature/i.test(text) &&
    /top_?p/i.test(text) &&
    /(?:cannot\s+both|both\s+be\s+specified|mutually\s+exclusive|only\s+one\s+of|not\s+both|conflict|不能同时|互斥|只能(?:填|传|设置)一个)/i.test(text)
  ) {
    const field = /topP/.test(text) ? 'topP' : 'top_p';
    return { kind: 'omit_field', field };
  }

  // 3) temperature 固定值（必须在通用的「不支持」规则之前判断）
  if (/temperature|温度/i.test(text)) {
    for (const re of FIXED_TEMP_PATTERNS) {
      const m = re.exec(text);
      if (!m) continue;
      const snippet = text.slice(Math.max(0, m.index - 24), m.index + m[0].length + 24);
      if (RANGE_GUARD_RE.test(snippet)) continue;
      const val = Number(m[1]);
      if (isValidTemperatureNumber(val)) {
        return { kind: 'fixed_temperature', value: val };
      }
    }
  }

  // 4) Gemini thinkingBudget / thinking mode 不可关闭报错
  if (
    /thinking\s*budget|thinking\s*config|thinking\s*mode|budget\s*(?:of\s*)?0/i.test(text) &&
    /(?:not\s+supported|unsupported|invalid|cannot\s+be\s+disabled|must\s+be\s+(?:positive|greater|>=)|at\s+least|only\s+works|requires)/i.test(text)
  ) {
    return { kind: 'omit_field', field: 'thinkingConfig' };
  }

  // 5) OpenAI 推理模型拒绝 reasoning_effort: 'none'（仅在 payload 含 reasoning_effort 时消歧）
  if (
    mentionsInvalidNoneReasoning(text) &&
    (!payload || ('reasoning_effort' in payload && payload.reasoning_effort === 'none'))
  ) {
    return { kind: 'omit_field', field: 'reasoning_effort' };
  }

  // 6) 白名单可选字段被明确拒绝
  for (const field of REMOVABLE_OPTIONAL_FIELDS) {
    if (!new RegExp(`\\b${escapeRegExp(field)}\\b`, 'i').test(text)) continue;
    // 跳过 "does not support 0.75" 这种未提取出固定值的 temperature 数值报错
    if (field === 'temperature' && /does\s+not\s+support\s+\d/i.test(text)) continue;
    if (fieldRejectionRegex(field).some((re) => re.test(text))) {
      return { kind: 'omit_field', field };
    }
  }

  // 7) 末尾 assistant/model 预填（Prefill）被严格接口拒绝（Claude 4.6+ / 严格 OpenAI / Gemini 中转）
  if (
    /(?:assistant\s+(?:message\s+)?prefill|prefill\s+(?:is\s+)?not\s+supported|must\s+end\s+with\s+a?\s*user|last\s+message\s+must\s+be\s+(?:from\s+)?(?:a\s+)?user|end\s+with\s+a?\s*user\s+role|ending\s+with\s+(?:an?\s+)?assistant\s+message|不支持.{0,12}(?:预填|prefill|assistant\s*结尾)|最后一条消息必须.{0,8}user)/i.test(
      text
    )
  ) {
    return { kind: 'no_assistant_prefill' };
  }

  // 8) 兜底：部分厂商只说 "thinking cannot be turned off / disabled"（不直接写字段名）
  if (/thinking\s+(?:cannot|can't|is\s+always|mode\s+cannot)\s+/i.test(text)) {
    if (payload && 'thinkingConfig' in ((payload.generationConfig ?? {}) as Record<string, unknown>)) {
      return { kind: 'omit_field', field: 'thinkingConfig' };
    }
    if (!payload || 'thinking' in payload) {
      return { kind: 'omit_field', field: 'thinking' };
    }
  }

  return null;
}

function getCacheKey(
  apiConfig: Pick<ApiConfig, 'baseUrl' | 'model'>,
  protocol: LlmProtocol
): string {
  const base = (apiConfig.baseUrl || '').trim().replace(/\/+$/, '').toLowerCase();
  const model = (apiConfig.model || '').trim().toLowerCase();
  return `${protocol}|${base}|${model}`;
}

function isSameRule(a: ApiParamCompatRule, b: ApiParamCompatRule): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'fixed_temperature' && b.kind === 'fixed_temperature') return a.value === b.value;
  if (a.kind === 'omit_field' && b.kind === 'omit_field') return a.field === b.field;
  return true;
}

export function getCachedParamRules(
  apiConfig: Pick<ApiConfig, 'baseUrl' | 'model'>,
  protocol: LlmProtocol
): ApiParamCompatRule[] {
  return ruleCache.get(getCacheKey(apiConfig, protocol)) ?? [];
}

export function rememberParamRule(
  apiConfig: Pick<ApiConfig, 'baseUrl' | 'model'>,
  protocol: LlmProtocol,
  rule: ApiParamCompatRule
): void {
  const key = getCacheKey(apiConfig, protocol);
  const existing = ruleCache.get(key) ?? [];
  const next = existing.filter((r) => {
    if (isSameRule(r, rule)) return false;
    // 同字段的 fixed_temperature 被覆盖
    if (r.kind === 'fixed_temperature' && rule.kind === 'fixed_temperature') return false;
    // 一旦 omit_field(temperature)，清掉旧的 fixed_temperature
    if (r.kind === 'fixed_temperature' && rule.kind === 'omit_field' && rule.field === 'temperature') {
      return false;
    }
    return true;
  });
  next.push(rule);
  if (ruleCache.has(key)) ruleCache.delete(key);
  ruleCache.set(key, next);
  if (ruleCache.size > MAX_CACHE_ENTRIES) {
    const oldest = ruleCache.keys().next().value;
    if (oldest !== undefined) ruleCache.delete(oldest);
  }
}

export function clearParamRuleCache(): void {
  ruleCache.clear();
}

/**
 * 将兼容规则应用到请求体（兼容 OpenAI / Anthropic / Gemini）。
 * 返回 true 表示请求体确实发生了变化，可安全触发重试而不会死循环。
 */
export function applyApiParamRule(
  protocol: LlmProtocol,
  payload: Record<string, unknown>,
  rule: ApiParamCompatRule
): boolean {
  if (rule.kind === 'rename_max_tokens') {
    if (protocol !== 'openai') return false;
    if (!('max_tokens' in payload) || payload.max_tokens === undefined) return false;
    payload.max_completion_tokens = payload.max_tokens;
    delete payload.max_tokens;
    return true;
  }

  if (rule.kind === 'fixed_temperature') {
    if (protocol === 'gemini') {
      const cfg = payload.generationConfig as Record<string, unknown> | undefined;
      if (!cfg || typeof cfg !== 'object') return false;
      if (cfg.temperature === rule.value) return false;
      cfg.temperature = rule.value;
      return true;
    }
    if (payload.temperature === rule.value) return false;
    payload.temperature = rule.value;
    return true;
  }

  if (rule.kind === 'no_assistant_prefill') {
    if (protocol === 'gemini') {
      const contents = payload.contents as Array<{ role?: string; parts?: Array<{ text?: string }> }> | undefined;
      if (!Array.isArray(contents) || contents.length === 0) return false;
      const last = contents[contents.length - 1];
      if (last?.role !== 'model') return false;
      const prefill = (last.parts ?? []).map((p) => p.text ?? '').join('').trim();
      contents.pop();
      const note = prefill ? `\n\n[开篇与口吻引导（请直接从戏内展开，勿复述此行）]\n${prefill}` : '';
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.parts) && prev.parts[0]) {
        prev.parts[0].text = `${prev.parts[0].text ?? ''}${note}`.trim();
      } else {
        contents.push({ role: 'user', parts: [{ text: note.trim() || '请继续。' }] });
      }
      return true;
    }
    const msgs = payload.messages as Array<{ role?: string; content?: string; prefix?: boolean }> | undefined;
    if (!Array.isArray(msgs) || msgs.length === 0) return false;
    const last = msgs[msgs.length - 1];
    if (last?.role !== 'assistant') return false;
    const prefill = typeof last.content === 'string' ? last.content.trim() : '';
    msgs.pop();
    const note = prefill ? `\n\n[开篇与口吻引导（请直接从戏内展开，勿复述此行）]\n${prefill}` : '';
    const prev = msgs[msgs.length - 1];
    if (prev && prev.role === 'user') {
      prev.content = `${prev.content ?? ''}${note}`.trim();
    } else {
      msgs.push({ role: 'user', content: note.trim() || '请继续。' });
    }
    return true;
  }

  // omit_field
  const field = rule.field;
  if (protocol === 'gemini' && GEMINI_CONFIG_FIELDS.has(field)) {
    const cfg = payload.generationConfig as Record<string, unknown> | undefined;
    if (!cfg || typeof cfg !== 'object') return false;
    if (!(field in cfg) || cfg[field] === undefined) return false;
    delete cfg[field];
    return true;
  }
  if (protocol === 'gemini' && field === 'top_p') {
    const cfg = payload.generationConfig as Record<string, unknown> | undefined;
    if (!cfg || typeof cfg !== 'object' || !('topP' in cfg)) return false;
    delete cfg.topP;
    return true;
  }

  if (!(field in payload) || payload[field] === undefined) return false;
  delete payload[field];
  return true;
}

export function describeApiParamRule(rule: ApiParamCompatRule): string {
  if (rule.kind === 'fixed_temperature') {
    return `仅允许 temperature = ${rule.value}`;
  }
  if (rule.kind === 'rename_max_tokens') {
    return '要求使用 max_completion_tokens 而非 max_tokens';
  }
  if (rule.kind === 'no_assistant_prefill') {
    return '不支持末尾 assistant 预填（Prefill），已自动转为普通引导';
  }
  return `不支持参数 ${rule.field}`;
}

export async function readApiErrorDetail(response: Response): Promise<string> {
  // 先取文本再解析：既保住非 JSON 报错（网关纯文本 / HTML），也能统一截断超大响应
  const rawText = await response.text().catch(() => '');
  try {
    const errJson = JSON.parse(rawText) as Record<string, unknown>;
    const errObj = errJson?.error;
    if (errObj && typeof errObj === 'object' && typeof (errObj as Record<string, unknown>).message === 'string') {
      return clipApiErrorDetail((errObj as Record<string, unknown>).message as string);
    }
    if (typeof errObj === 'string' && errObj.trim()) return clipApiErrorDetail(errObj);
    if (typeof errJson?.message === 'string' && errJson.message.trim()) {
      return clipApiErrorDetail(errJson.message);
    }
    if (typeof errJson?.msg === 'string' && errJson.msg.trim()) return clipApiErrorDetail(errJson.msg);
    if (typeof errJson?.detail === 'string' && errJson.detail.trim()) {
      return clipApiErrorDetail(errJson.detail);
    }
    return clipApiErrorDetail(JSON.stringify(errJson));
  } catch {
    return clipApiErrorDetail(rawText);
  }
}

/**
 * 发起聊天请求并在遇 400 参数兼容报错时自动修正重试（最多 MAX_COMPAT_RETRIES 次），
 * 并按 protocol + baseUrl + model 缓存修正规则，避免后续请求重复吃 400。
 */
export async function postChatWithParamCompat(params: {
  url: string;
  headers: Record<string, string>;
  payload: Record<string, unknown>;
  protocol: LlmProtocol;
  apiConfig: ApiConfig;
  signal?: AbortSignal;
  stream?: boolean;
  timeoutMs?: number;
  fetcher: (
    url: string,
    init: RequestInit & { stream?: boolean; timeoutMs?: number }
  ) => Promise<Response>;
}): Promise<Response> {
  const { url, headers, payload, protocol, apiConfig, signal, stream, timeoutMs, fetcher } = params;
  for (const cached of getCachedParamRules(apiConfig, protocol)) {
    applyApiParamRule(protocol, payload, cached);
  }

  const send = () =>
    fetcher(url, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify(payload),
      ...(stream ? { stream: true } : { timeoutMs }),
    });

  let response = await send();
  if (response.ok) return response;

  for (let attempt = 0; attempt < MAX_COMPAT_RETRIES; attempt++) {
    const errDetail = await readApiErrorDetail(response);
    const rule = parseApiParamCompatError(response.status, errDetail, payload);
    if (!rule || !applyApiParamRule(protocol, payload, rule)) {
      throw new Error(`API 请求失败 (${response.status}): ${errDetail || response.statusText}`);
    }
    rememberParamRule(apiConfig, protocol, rule);
    response = await send();
    if (response.ok) return response;
  }

  const finalDetail = await readApiErrorDetail(response);
  throw new Error(`API 请求失败 (${response.status}): ${finalDetail || response.statusText}`);
}
