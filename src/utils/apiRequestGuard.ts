/**
 * API 出站请求护栏（纯逻辑、零依赖、可单测）。
 *
 * 覆盖三类容易把「用户配置的小失误」放大成请求失败或安全隐患的边界：
 * 1. 请求头值净化：API Key / 代理令牌带换行或控制字符时直接拒绝或被截断式清洗，
 *    避免请求头注入（CRLF）或 fetch 抛出难懂的 TypeError；
 * 2. 上游地址校验：只允许 http/https，拒绝内嵌用户名密码（凭据会进 URL / 日志）；
 * 3. 错误详情与 SSE 单行缓冲上限：异常上游返回超大错误页或永不换行的数据时，
 *    不让整段内容塞进内存和提示文案。
 */

/** 错误详情最大字符数（超出截断并附省略号） */
export const MAX_API_ERROR_DETAIL_CHARS = 4000;
/** 单条 SSE 行 / 未换行缓冲上限：超出视为异常上游垃圾数据直接丢弃 */
export const MAX_SSE_LINE_CHARS = 1024 * 1024;

const HEADER_CONTROL_MAX = 0x20;

/** 逐字符替换 CR / LF / 控制字符为空格（不用正则字面量，避免 lint 的 no-control-regex 告警） */
function stripHeaderControls(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    out += code < HEADER_CONTROL_MAX || code === 0x7f ? ' ' : ch;
  }
  return out;
}

/** 是否包含空白或控制字符（URL 校验用） */
function hasWhitespaceOrControl(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= HEADER_CONTROL_MAX || code === 0x7f || /\s/.test(text[i])) return true;
  }
  return false;
}

/** 清除 HTTP 头值里的 CR / LF / 控制字符：返回可安全放进请求头的单行文本 */
export function sanitizeHeaderValue(raw: unknown): string {
  return stripHeaderControls(String(raw ?? '')).trim();
}

/** 对整组出站请求头做值净化；空头名直接丢弃 */
export function sanitizeRequestHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const name = key.trim();
    if (!name) continue;
    out[name] = sanitizeHeaderValue(value);
  }
  return out;
}

/**
 * 校验接口 Base URL：仅允许 http/https，拒绝内嵌 username/password、空主机名与空白控制字符。
 * 失败时抛出带中文指引的错误，交给上层错误卡片展示。
 */
export function assertSafeApiBaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) throw new Error('接口地址为空：请填写以 http:// 或 https:// 开头的 Base URL');
  if (hasWhitespaceOrControl(trimmed)) {
    throw new Error('接口地址包含空白或控制字符，请检查后重新填写');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('接口地址格式无效：需以 http:// 或 https:// 开头（例如 https://api.openai.com/v1）');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('接口地址仅支持 http:// 或 https://');
  }
  if (!parsed.hostname) {
    throw new Error('接口地址缺少主机名');
  }
  if (parsed.username || parsed.password) {
    throw new Error('接口地址不能内嵌用户名或密码，请把凭据填到 API Key 字段');
  }
  return trimmed;
}

/**
 * 校验跨域代理地址：允许同源相对路径（如 `/__llm_proxy`）或 http/https 绝对地址；
 * 拒绝内嵌凭据、协议相对地址（`//evil`）与其它协议。
 */
export function assertSafeProxyUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (hasWhitespaceOrControl(trimmed)) {
    throw new Error('代理地址包含空白或控制字符，请检查后重新填写');
  }
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) throw new Error('代理地址不能以 // 开头');
    return trimmed;
  }
  return assertSafeApiBaseUrl(trimmed).replace(/\/+$/, '');
}

/** 截断超长错误详情，避免整页 HTML / 超大 JSON 进入提示与日志 */
export function clipApiErrorDetail(text: string, max = MAX_API_ERROR_DETAIL_CHARS): string {
  const raw = typeof text === 'string' ? text : '';
  if (raw.length <= max) return raw;
  return `${raw.slice(0, max)}…（已截断，共 ${raw.length} 字符）`;
}

/**
 * SSE 未换行缓冲超限时返回空串（丢弃异常超长单行），否则原样返回；
 * 防止异常上游一直不吐换行符，把整段内存吃满。
 */
export function guardSseLineBuffer(buffer: string, max = MAX_SSE_LINE_CHARS): string {
  if (buffer.length <= max) return buffer;
  if (buffer.includes('\n')) return buffer;
  return '';
}

/** 生成超时中止信号：优先用 AbortSignal.timeout，缺失时回退到手动 AbortController */
export function createTimeoutSignal(ms: number): AbortSignal | undefined {
  const clamped = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 30_000;
  if (typeof AbortSignal === 'undefined') return undefined;
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(clamped);
  if (typeof AbortController === 'undefined') return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), clamped) as unknown as {
    unref?: () => void;
  };
  timer?.unref?.();
  return controller.signal;
}