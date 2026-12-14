import type { LlmProtocol } from '../types/index.ts';
import { resolveProtocol } from './llmProtocols.ts';
import { nativeFetch } from './nativeHttp.ts';

/**
 * 中转站模型列表拉取的公共逻辑（纯函数 + 一个可注入 fetch 的执行器）。
 *
 * 解决四类老大难问题：
 * 1. 用户把根域名填成 Base URL，或误把 `/v1/chat/completions` 整段粘进来；
 * 2. 国内中转站不认 OpenAI 的 `Authorization: Bearer`，Anthropic / Gemini 各有各的头；
 * 3. 返回体格式五花八门（data/models、顶层数组、name/id）；
 * 4. 非 2xx 直接吞掉服务端 error.message，或把 HTML 控制台页当 JSON 解析。
 *
 * 本文件不依赖 React，也不依赖 llmClient（代理转发由调用方通过 resolveRequest 注入）。
 */

/** 误粘在 Base URL 后面的端点后缀，统一剥掉（保留用户自定义前缀如 /openai/v1） */
const ENDPOINT_SUFFIX_RE = /\/(?:chat\/completions|completions|messages|models)$/i;

/** 错误详情最大长度，避免把整页 HTML 塞进 toast */
const MAX_ERROR_DETAIL = 200;

/** HTML 控制台页的统一提示：十有八九是缺 /v1 */
export const HTML_NOT_API_HINT = '返回了网页 HTML 而非 API JSON，可能缺少 /v1 路径';

/**
 * 规范化中转站 Base URL：
 * - 去首尾空格、去末尾 `/`；
 * - 忽略查询参数后，剥掉误粘的 `/chat/completions`、`/completions`、`/messages`、`/models`；
 * - 不动用户自定义前缀（`/openai/v1`、`/api/v1` 原样保留）。
 */
export function normalizeRelayBaseUrl(rawUrl: string): string {
  const raw = (rawUrl || '').trim();
  if (!raw) return '';
  // 查询参数/锚点先整体丢掉，只对路径做后缀匹配
  let url = raw.replace(/[?#][\s\S]*$/, '');
  // 可能叠了多层后缀（如 /v1/messages/models），循环剥到稳定
  let prev = '';
  while (prev !== url) {
    prev = url;
    url = url.replace(ENDPOINT_SUFFIX_RE, '').replace(/\/+$/, '');
  }
  return url;
}

/** 取 URL 的路径部分（不含协议与 host:port），解析失败时回退到整串 */
function urlPathOf(url: string): string {
  const withoutScheme = (url || '').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const slash = withoutScheme.indexOf('/');
  if (slash === -1) return '';
  return withoutScheme.slice(slash).replace(/\/+$/, '');
}

/**
 * 是否需要「自动补 /v1」兜底：
 * - 只有 openai / anthropic 兼容接口存在裸根域名缺版本段的普遍问题；
 * - gemini 原生路径自带 v1beta，不参与。
 */
export function shouldTryV1Fallback(cleanBaseUrl: string, protocol: LlmProtocol): boolean {
  if (protocol !== 'openai' && protocol !== 'anthropic') return false;
  const path = urlPathOf(cleanBaseUrl);
  if (!path) return true;
  return !/\/v\d+(?:\/|$)/i.test(path);
}

export interface ModelListRequest {
  /** 相对 Base URL 的路径，固定 /models */
  path: string;
  /** 直连场景下的完整 URL（走代理时由调用方覆盖） */
  url: string;
  headers: Record<string, string>;
}

/** 按协议构造 /models 请求头。apiKey 为空时不写鉴权头（本地推理服务常见） */
export function buildModelListRequest(
  baseUrl: string,
  apiKey: string,
  protocol: LlmProtocol
): ModelListRequest {
  const key = (apiKey || '').trim();
  const headers: Record<string, string> = {};
  if (protocol === 'anthropic') {
    if (key) headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else if (protocol === 'gemini') {
    if (key) headers['x-goog-api-key'] = key;
  } else if (key) {
    headers['Authorization'] = `Bearer ${key}`;
  }
  const cleanBase = normalizeRelayBaseUrl(baseUrl);
  return { path: '/models', url: `${cleanBase}/models`, headers };
}

/** 从一段文本开头判断是不是 HTML 页面（而不是 API JSON） */
function sniffHtml(text: string): boolean {
  const head = (text || '').slice(0, 512).trimStart().toLowerCase();
  return /^(?:<!doctype\s+html|<\?xml|<html[\s>]|<head[\s>]|<body[\s>]|<script[\s>]|<div[\s>])/.test(
    head
  );
}

/** content-type 或正文任一指向 HTML，即认为是控制台页 */
function looksLikeHtml(contentType: string, text: string): boolean {
  return /text\/html/i.test(contentType || '') || sniffHtml(text);
}

function truncateDetail(text: string): string {
  return text.length > MAX_ERROR_DETAIL ? text.slice(0, MAX_ERROR_DETAIL) : text;
}

/**
 * 把错误体翻译成一行可读文案：
 * 优先 JSON 的 error.message / message / msg，其次纯文本；HTML 页给出专属提示。
 */
function parseErrorBody(text: string): string {
  const trimmed = (text || '').trim();
  if (!trimmed) return '';
  if (sniffHtml(trimmed)) return HTML_NOT_API_HINT;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const err = obj.error;
      const candidates: unknown[] = [
        err && typeof err === 'object' ? (err as Record<string, unknown>).message : '',
        obj.message,
        obj.msg,
      ];
      for (const c of candidates) {
        if (typeof c === 'string' && c.trim()) return truncateDetail(c.trim());
      }
      return truncateDetail(JSON.stringify(parsed));
    }
  } catch {
    // 不是 JSON，按纯文本处理
  }
  return truncateDetail(trimmed);
}

/** 安全读取 Response 错误体（兼容 JSON 字段与纯文本，截断至 200 字符） */
export async function readHttpErrorDetail(res: Response): Promise<string> {
  let text = '';
  try {
    text = await res.text();
  } catch {
    return '';
  }
  return parseErrorBody(text);
}

/** 兼容 data.data[] / models[] / 顶层数组 / 字符串数组，并做清洗 */
export function parseModelListPayload(data: unknown): string[] {
  const collect = (list: unknown[]): string[] => {
    const out: string[] = [];
    for (const item of list) {
      if (typeof item === 'string') {
        out.push(item);
        continue;
      }
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (typeof obj.id === 'string') out.push(obj.id);
        else if (typeof obj.name === 'string') out.push(obj.name);
      }
    }
    return out;
  };

  let raw: string[] = [];
  if (Array.isArray(data)) {
    raw = collect(data);
  } else if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    const container = Array.isArray(obj.data) ? obj.data : Array.isArray(obj.models) ? obj.models : null;
    if (container) raw = collect(container);
  }

  const seen = new Set<string>();
  const models: string[] = [];
  for (const item of raw) {
    const id = (item || '').trim().replace(/^models\//i, '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push(id);
  }
  return models.sort();
}

/** 按 Base URL 推断协议；显式传入的 protocol 优先 */
function inferProtocol(baseUrl: string, protocol: LlmProtocol | undefined): LlmProtocol {
  if (protocol) return protocol;
  return resolveProtocol({ protocol: undefined, baseUrl });
}

/** 未显式传 signal 时的默认首包超时，沿用旧 fetchAvailableModels 的 15 秒策略 */
function defaultTimeoutSignal(): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
    ? AbortSignal.timeout(15_000)
    : undefined;
}

export interface FetchAvailableModelsOptions {
  protocol?: LlmProtocol;
  signal?: AbortSignal;
  /** 单测注入用；生产走全局 fetch */
  fetchFn?: typeof fetch;
  /**
   * 把 (baseUrl, path, headers) 解析成实际请求地址。
   * 需要 CORS 代理时由调用方传入 resolveProxiedRequest 的包装；默认直连。
   */
  resolveRequest?: (
    baseUrl: string,
    path: string,
    headers: Record<string, string>
  ) => { url: string; headers: Record<string, string> };
}

export interface AvailableModelsResult {
  models: string[];
  /** 实际生效的 Base URL（自动补全 /v1 后会变） */
  resolvedBaseUrl: string;
  usedV1Fallback: boolean;
}

interface AttemptResult {
  ok: boolean;
  status: number;
  contentType: string;
  text: string;
}

async function attemptModelList(
  baseUrl: string,
  apiKey: string,
  protocol: LlmProtocol,
  options: FetchAvailableModelsOptions,
  fetchFn: typeof fetch,
  signal: AbortSignal | undefined
): Promise<AttemptResult> {
  const built = buildModelListRequest(baseUrl, apiKey, protocol);
  const target = options.resolveRequest
    ? options.resolveRequest(baseUrl, built.path, built.headers)
    : { url: built.url, headers: built.headers };
  const res = await fetchFn(target.url, { headers: target.headers, signal });
  const text = await res.text().catch(() => '');
  const contentType = typeof res.headers?.get === 'function' ? res.headers.get('content-type') || '' : '';
  return { ok: res.ok, status: res.status, contentType, text };
}

/**
 * 拉取模型列表：
 * - 404 或返回 HTML 控制台页时，若还满足 shouldTryV1Fallback，自动改用 `${base}/v1` 重试一次；
 * - 401/403 等鉴权问题不盲目重试（换了路径也是同样的 Key）；
 * - 成功后返回清洗排序去重后的模型名，并告知实际生效的 Base URL。
 */
export async function fetchAvailableModelsDetailed(
  baseUrl: string,
  apiKey: string,
  options: FetchAvailableModelsOptions = {}
): Promise<AvailableModelsResult> {
  const cleanBase = normalizeRelayBaseUrl(baseUrl || 'https://api.openai.com/v1');
  const protocol = inferProtocol(cleanBase, options.protocol);
  const fetchFn = options.fetchFn ?? ((input, init) => nativeFetch(String(input), init));
  const signal = options.signal ?? defaultTimeoutSignal();

  let effectiveBase = cleanBase;
  let usedV1Fallback = false;
  let result = await attemptModelList(cleanBase, apiKey, protocol, options, fetchFn, signal);

  const needsFallback =
    shouldTryV1Fallback(cleanBase, protocol) &&
    (result.status === 404 || looksLikeHtml(result.contentType, result.text));

  if (needsFallback) {
    effectiveBase = `${cleanBase}/v1`;
    usedV1Fallback = true;
    result = await attemptModelList(effectiveBase, apiKey, protocol, options, fetchFn, signal);
  }

  if (!result.ok) {
    const detail = parseErrorBody(result.text);
    throw new Error(`获取模型列表失败 (${result.status}): ${detail || '无错误详情'}`);
  }
  if (looksLikeHtml(result.contentType, result.text)) {
    throw new Error(`获取模型列表失败 (${result.status}): ${HTML_NOT_API_HINT}`);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(result.text);
  } catch {
    throw new Error(`获取模型列表失败 (${result.status}): 返回内容不是合法 JSON`);
  }
  return {
    models: parseModelListPayload(payload),
    resolvedBaseUrl: effectiveBase,
    usedV1Fallback,
  };
}
