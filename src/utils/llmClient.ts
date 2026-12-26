import type { ApiConfig, OpenAIMessage } from '../types/index.ts';
import {
  buildAnthropicPayload,
  buildGeminiPayload,
  extractNonStreamText,
  parseStreamChunkByProtocol,
  resolveProtocol,
} from './llmProtocols.ts';
import { applyDisableThinkingParams } from './thinkingControl.ts';
import { buildSamplingFields } from './samplingProfile.ts';
import {
  describeApiParamRule,
  parseApiParamCompatError,
  postChatWithParamCompat,
} from './apiParamCompat.ts';
import { nativeFetch } from './nativeHttp.ts';
import { assertSafeApiBaseUrl, assertSafeProxyUrl, clipApiErrorDetail, guardSseLineBuffer, sanitizeHeaderValue, sanitizeRequestHeaders } from './apiRequestGuard.ts';
import { fetchAvailableModelsDetailed, normalizeRelayBaseUrl } from './llmModels.ts';
import type { FetchAvailableModelsOptions } from './llmModels.ts';

export { applyDisableThinkingParams, isDeepSeekV4Model } from './thinkingControl.ts';
export {
  BACKEND_CAPS,
  buildSamplingFields,
  describeSamplingFields,
  resolveSamplerBackend,
} from './samplingProfile.ts';

export interface StreamOptions {
  apiConfig: ApiConfig;
  messages: OpenAIMessage[];
  signal?: AbortSignal;
  onToken: (fullText: string) => void;
  /** 思考型模型（gemma-4 / deepseek-r1 等）的 reasoning 流，单独回调，不混进正文 */
  onReasoning?: (fullText: string) => void;
  /** 结束原因：length 表示被 max_tokens 截断，可用于「继续生成」 */
  onFinishReason?: (reason: string) => void;
}

/** 首字等待上限默认值（秒）：本地模型冷启动 + 长提示词预填充，45 秒远远不够 */
export const DEFAULT_FIRST_TOKEN_TIMEOUT_SEC = 120;
/** 字间空闲上限默认值（秒） */
export const DEFAULT_IDLE_TIMEOUT_SEC = 45;
/** 允许的最小值：小于这个数基本等于不可用 */
export const MIN_STREAM_TIMEOUT_SEC = 5;
/**
 * 非流式后台任务总超时默认值（毫秒）。
 * 与 Rust 侧 net_proxy 的 MAX_TIMEOUT_MS 对齐：本地大模型总结/建卡经常要跑 1~3 分钟，
 * 旧默认 30s 会在中途把请求掐断（表现为「总结被截断」）。调用方可显式覆盖。
 */
export const DEFAULT_CHAT_TIMEOUT_MS = 300_000;

/** 秒数收敛：未设置/脏数据回默认；0 表示不限；其余夹到 [MIN, max] */
export function normalizeStreamTimeoutSec(
  value: unknown,
  fallback: number,
  max: number
): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  if (n === 0) return 0;
  return Math.min(Math.max(Math.round(n), MIN_STREAM_TIMEOUT_SEC), max);
}

export interface StreamTimeouts {
  /** 首个分片到达前的最长等待，毫秒；0 表示不限 */
  firstTokenMs: number;
  /** 已开始产出后，两次分片之间允许的最长间隔，毫秒；0 表示不限 */
  idleMs: number;
}

/**
 * 把「首字等待」与「字间空闲」拆成两个上限：
 * 集显跑本地模型时，预填充阶段可能几分钟不吐字，但一旦开始吐字，分片间隔通常很短。
 * 用一个固定值会两头都不对——要么过早截停慢模型，要么对卡死的云端接口等太久。
 */
export function resolveStreamTimeouts(
  apiConfig: Pick<ApiConfig, 'firstTokenTimeoutSec' | 'idleTimeoutSec'>
): StreamTimeouts {
  return {
    firstTokenMs:
      normalizeStreamTimeoutSec(
        apiConfig.firstTokenTimeoutSec,
        DEFAULT_FIRST_TOKEN_TIMEOUT_SEC,
        3600
      ) * 1000,
    idleMs:
      normalizeStreamTimeoutSec(apiConfig.idleTimeoutSec, DEFAULT_IDLE_TIMEOUT_SEC, 1800) * 1000,
  };
}

/**
 * 若用户配置了 CORS 跨域代理（proxyUrl），则把非本地接口的请求转发到代理，
 * 并通过 X-Target-Base 告知真实上游地址；本地 127.0.0.1 / 局域网地址始终直连。
 */
export function resolveProxiedRequest(
  baseUrl: string,
  path: string,
  headers: Record<string, string>,
  proxyUrl?: string,
  proxyToken?: string
): { url: string; headers: Record<string, string> } {
  const cleanBase = assertSafeApiBaseUrl(normalizeRelayBaseUrl(baseUrl || 'https://api.openai.com/v1'));
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const cleanProxy = assertSafeProxyUrl(proxyUrl || '');
  const cleanProxyToken = sanitizeHeaderValue(proxyToken || '');
  const safeHeaders = sanitizeRequestHeaders(headers);
  const direct = !cleanProxy || isLocalBaseUrl(cleanBase);
  if (direct) {
    const directHeaders =
      !isLocalBaseUrl(cleanBase) && cleanProxyToken
        ? { ...safeHeaders, 'X-Proxy-Token': cleanProxyToken }
        : safeHeaders;
    return { url: `${cleanBase}${cleanPath}`, headers: directHeaders };
  }
  return {
    url: `${cleanProxy}${cleanPath}`,
    headers: {
      ...safeHeaders,
      'X-Target-Base': cleanBase,
      ...(cleanProxyToken ? { 'X-Proxy-Token': cleanProxyToken } : {}),
    },
  };
}

/**
 * 抗抽风采样参数：
 * - top_p 是标准 OpenAI 字段，所有兼容接口都接受，负责截断低概率长尾
 * - 其余字段（重复惩罚 / top_k / min_p / DRY）各家命名与支持范围都不一样，
 *   交给 samplingProfile 按后端分派，免得发错名字被静默忽略、或者发给云端直接 400
 */
function applySamplingParams(
  payload: Record<string, unknown>,
  apiConfig: ApiConfig
): void {
  if (apiConfig.topP !== undefined && apiConfig.topP > 0) {
    payload.top_p = apiConfig.topP;
  }
  Object.assign(payload, buildSamplingFields(apiConfig));
}

export async function streamChatCompletion({
  apiConfig,
  messages,
  signal,
  onToken,
  onReasoning,
  onFinishReason,
}: StreamOptions): Promise<string> {
  const protocol = resolveProtocol(apiConfig);
  let path = '/chat/completions';
  let rawHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  let payload: Record<string, unknown>;

  if (protocol === 'anthropic') {
    const built = buildAnthropicPayload(apiConfig, messages, true);
    path = built.path;
    rawHeaders = built.headers;
    payload = built.body;
  } else if (protocol === 'gemini') {
    const built = buildGeminiPayload(apiConfig, messages, true);
    path = built.path;
    rawHeaders = built.headers;
    payload = built.body;
  } else {
    if (apiConfig.apiKey.trim()) {
      rawHeaders['Authorization'] = `Bearer ${apiConfig.apiKey.trim()}`;
    }
    payload = {
      model: apiConfig.model || 'gpt-4o-mini',
      messages,
      temperature: apiConfig.temperature ?? 0.75,
      max_tokens: apiConfig.maxTokens ?? 1024,
      stream: true,
    };
    applySamplingParams(payload, apiConfig);
  }
  applyDisableThinkingParams(payload, apiConfig);

  const { url, headers } = resolveProxiedRequest(
    apiConfig.baseUrl,
    path,
    rawHeaders,
    apiConfig.proxyUrl,
    apiConfig.proxyToken
  );

  const response = await postChatWithParamCompat({
    url,
    headers,
    payload,
    protocol,
    apiConfig,
    signal,
    stream: true,
    fetcher: nativeFetch,
  });

  const contentType = response.headers.get('content-type') || '';
  if (!response.body || (contentType.includes('application/json') && !contentType.includes('event-stream'))) {
    const data = (await response.json()) as Record<string, unknown>;
    const { text, finishReason } = extractNonStreamText(protocol, data);
    if (finishReason) onFinishReason?.(finishReason);
    onToken(text);
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  const { firstTokenMs, idleMs } = resolveStreamTimeouts(apiConfig);
  let buffer = '';
  let accumulated = '';
  let reasoningAcc = '';
  let finishReason = '';
  /** 是否已经收到过正文或 reasoning 分片：决定用「首字等待」还是「字间空闲」 */
  let sawOutput = false;

  const readChunkWithTimeout = async () => {
    const limitMs = sawOutput ? idleMs : firstTokenMs;
    if (limitMs <= 0) return reader.read();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const sec = Math.round(limitMs / 1000);
            reject(
              new Error(
                sawOutput
                  ? `生成中断超时：超过 ${sec} 秒没有收到新分片`
                  : `等待首字超时：超过 ${sec} 秒没有收到任何数据`
              )
            );
          }, limitMs);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  try {
    while (true) {
      const { done, value } = await readChunkWithTimeout();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = guardSseLineBuffer(lines.pop() ?? '');

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (dataStr === '[DONE]') {
          if (finishReason) onFinishReason?.(finishReason);
          return accumulated;
        }
        try {
          const parsed = JSON.parse(dataStr) as Record<string, unknown>;
          const { text, reasoning, finishReason: chunkReason } = parseStreamChunkByProtocol(
            protocol,
            parsed
          );
          if (reasoning) {
            reasoningAcc += reasoning;
            sawOutput = true;
            onReasoning?.(reasoningAcc);
          }
          if (text) {
            accumulated += text;
            sawOutput = true;
            onToken(accumulated);
          }
          if (chunkReason) {
            finishReason = chunkReason;
          }
        } catch {
          // Ignore partial/malformed SSE lines
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  if (finishReason) onFinishReason?.(finishReason);
  return accumulated;
}

/** 一次性（非流式）请求，用于「AI 补全角色卡」这类后台任务 */
export async function requestChatCompletion(params: {
  apiConfig: ApiConfig;
  messages: OpenAIMessage[];
  signal?: AbortSignal;
  maxTokens?: number;
  temperature?: number;
  /** 结束原因回调：length 表示被 max_tokens 截断，后台任务可据此重试或标记 */
  onFinishReason?: (reason: string) => void;
  /** 总超时（毫秒）；缺省 300s（本地慢模型也够用），快速探测类调用可显式缩短 */
  timeoutMs?: number;
}): Promise<string> {
  const { apiConfig, messages, signal } = params;
  const protocol = resolveProtocol(apiConfig);
  let path = '/chat/completions';
  let rawHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  let payload: Record<string, unknown>;

  if (protocol === 'anthropic') {
    const built = buildAnthropicPayload(apiConfig, messages, false, {
      maxTokens: params.maxTokens,
      temperature: params.temperature,
    });
    path = built.path;
    rawHeaders = built.headers;
    payload = built.body;
  } else if (protocol === 'gemini') {
    const built = buildGeminiPayload(apiConfig, messages, false, {
      maxTokens: params.maxTokens,
      temperature: params.temperature,
    });
    path = built.path;
    rawHeaders = built.headers;
    payload = built.body;
  } else {
    if (apiConfig.apiKey.trim()) {
      rawHeaders['Authorization'] = `Bearer ${apiConfig.apiKey.trim()}`;
    }
    payload = {
      model: apiConfig.model || 'gpt-4o-mini',
      messages,
      temperature: params.temperature ?? 0.7,
      max_tokens: params.maxTokens ?? 700,
      stream: false,
    };
    applySamplingParams(payload, apiConfig);
  }
  applyDisableThinkingParams(payload, apiConfig);
  const { url, headers } = resolveProxiedRequest(
    apiConfig.baseUrl,
    path,
    rawHeaders,
    apiConfig.proxyUrl,
    apiConfig.proxyToken
  );
  const res = await postChatWithParamCompat({
    url,
    headers,
    payload,
    protocol,
    apiConfig,
    signal,
    timeoutMs: params.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS,
    fetcher: nativeFetch,
  });
  const data = (await res.json()) as Record<string, unknown>;
  const { text, finishReason } = extractNonStreamText(protocol, data);
  if (finishReason) params.onFinishReason?.(finishReason);
  return text;
}

/**
 * 拉取模型列表。保留旧的 4 参数签名，第 5 参可选（协议 / 信号 / 注入 fetch）。
 * 根域名缺 /v1、误粘端点后缀、HTML 控制台页等由 llmModels 统一兜底。
 */
export async function fetchAvailableModels(
  baseUrl: string,
  apiKey: string,
  proxyUrl?: string,
  proxyToken?: string,
  options?: FetchAvailableModelsOptions
): Promise<string[]> {
  const result = await fetchAvailableModelsDetailed(baseUrl, apiKey, {
    protocol: options?.protocol,
    signal: options?.signal,
    fetchFn: options?.fetchFn,
    resolveRequest: (base, path, headers) =>
      resolveProxiedRequest(base, path, headers, proxyUrl, proxyToken),
  });
  return result.models;
}

/** 透出详细结果（含 resolvedBaseUrl / usedV1Fallback），供 UI 提示「已自动补全 /v1」 */
export { fetchAvailableModelsDetailed };

/** 是否指向本机/局域网上的推理服务（LM Studio、Ollama、vLLM 等） */
export function isLocalBaseUrl(baseUrl: string): boolean {
  const url = (baseUrl || '').trim().toLowerCase();
  if (!url) return false;
  return /(^|\/\/)(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)(:|\/|$)/.test(
    url
  ) || /\/\/(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(url);
}

/**
 * 本地服务常见情况：模型 id 是 qwen/qwen3.5-9b 这种带斜杠的路径，
 * 用户很难手抄对。这里拉一次列表，优先挑 qwen 系，其次取第一个。
 */
export async function resolveLocalModel(
  baseUrl: string,
  apiKey: string,
  currentModel?: string
): Promise<string | null> {
  const list = await fetchAvailableModels(baseUrl, apiKey);
  if (list.length === 0) return null;
  if (currentModel && list.includes(currentModel)) return currentModel;
  const qwen = list.find((id) => /qwen/i.test(id));
  return qwen ?? list[0];
}

export async function streamDemoReply(params: {  charName: string;
  userName: string;
  userInput: string;
  matchedEntries: string[];
  signal?: AbortSignal;
  onToken: (fullText: string) => void;
}): Promise<string> {
  const { charName, userName, userInput, matchedEntries, signal, onToken } = params;
  const loreNote =
    matchedEntries.length > 0
      ? `\n\n（💡 演示模式提示：本次对话已触发世界书条目：${matchedEntries.join('、')}）`
      : '';

  const demoText = `*${charName} 认真地听完 ${userName} 的话，微微颔首，眼神里带着思索的光芒。*\n\n“你提到的「${userInput.slice(0, 24)}${userInput.length > 24 ? '...' : ''}」，确实很有意思。不过现在还是本地演示模式哦——点击右上角「设置」填入你的 OpenAI 兼容 API Key（支持 DeepSeek、OpenAI、Ollama 等），我就能真正开启自由推演与沉浸式对话啦。”${loreNote}`;

  let current = '';
  for (const ch of demoText) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    current += ch;
    onToken(current);
    await new Promise((r) => setTimeout(r, 18));
  }
  return current;
}

/**
 * 把接口错误翻译成「发生了什么 + 下一步怎么办」。
 * 直接抛原始报错对用户没有意义（尤其是 CORS，浏览器只会说 Failed to fetch）。
 */
export function formatApiError(
  err: unknown,
  apiConfig: ApiConfig
): { title: string; hint: string } {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const status = /\((\d{3})\)/.exec(raw)?.[1];
  const local = isLocalBaseUrl(apiConfig.baseUrl);
  const model = apiConfig.model || '（未填）';

  if (/Failed to fetch|NetworkError|ERR_NETWORK|Load failed|Network request failed/i.test(raw)) {
    const hasProxy = Boolean(apiConfig.proxyUrl?.trim());
    return {
      title: local ? '连不上本地服务' : '连不上接口（可能被跨域拦截）',
      hint: local
        ? '本地服务没有响应：确认 LM Studio / Ollama 已启动 Local Server，并在设置里允许跨域（LM Studio → Developer → Enable CORS；Ollama 需 OLLAMA_ORIGINS=*）。'
        : hasProxy
          ? '已配置代理但仍无法连接：请确认代理服务（/__llm_proxy、sync-relay 或 Cloudflare Worker）正在运行且可访问上游。'
          : '第三方接口未开放 CORS 或网络不可达：可在「设置 → 模型与引擎 → 接口与模型 → 接口连接」把「CORS 跨域代理」填入 /__llm_proxy（本地开发/预览）或你的 Worker / sync-relay 代理地址。',
    };
  }
  if (status === '401' || status === '403') {
    return {
      title: `鉴权失败（${status}）`,
      hint: 'API Key 无效或已过期，去设置里重新填一次。本地推理服务一般不需要 Key，留空即可。',
    };
  }
  if (status === '404') {
    return {
      title: '找不到接口或模型（404）',
      hint: `确认 Base URL 以 /v1 结尾，且模型「${model}」在该服务里存在（可点「拉取模型列表」重新选）。`,
    };
  }
  if (status === '429') {
    return {
      title: '触发限流（429）',
      hint: '请求太频繁或额度用尽，等一会儿再试，或换一个 Key。',
    };
  }
  if (status === '400' || status === '422') {
    const paramRule = parseApiParamCompatError(Number(status), raw);
    if (paramRule) {
      return {
        title: `请求参数不被该模型接受（${status}）`,
        hint: `模型「${model}」${describeApiParamRule(paramRule)}。请调整对应设置或换用兼容模型后重试。`,
      };
    }
    return {
      title: `请求被拒绝（${status}）`,
      hint: `多半是模型名或参数不被支持（当前模型：${model}）。可以试试关掉「关闭思考」或调小 max_tokens。`,
    };
  }
  if (/timeout|timed out|超时/i.test(raw)) {
    const firstSec = normalizeStreamTimeoutSec(
      apiConfig.firstTokenTimeoutSec,
      DEFAULT_FIRST_TOKEN_TIMEOUT_SEC,
      3600
    );
    const idleSec = normalizeStreamTimeoutSec(
      apiConfig.idleTimeoutSec,
      DEFAULT_IDLE_TIMEOUT_SEC,
      1800
    );
    const waitedForFirst = raw.includes('等待首字');
    const firstLabel = firstSec > 0 ? `${firstSec} 秒` : '不限（一直等，只靠手动停止）';
    const idleLabel = idleSec > 0 ? `${idleSec} 秒` : '不限（一直等，只靠手动停止）';
    return {
      title: waitedForFirst ? '等首字太久，已停下' : '生成中途卡住，已停下',
      hint: waitedForFirst
        ? `「首字等待上限」当前是 ${firstLabel}。集显/低配跑本地模型时，加载模型加长提示词预填充经常超过一分钟，可以到「设置 → 模型与引擎 → 接口与模型 → 常用生成与上下文预算」的「流式等待上限」把它调到 300 秒，或填 0 表示一直等。云端接口出现这个提示，多半是中转站或网络卡住了。`
        : `「字间空闲上限」当前是 ${idleLabel}。已经写出来的内容会留在气泡里，不会丢；如果模型只是慢，把这个值调大或者填 0 再重试即可。`,
    };
  }
  if (status && Number(status) >= 500) {
    return {
      title: `服务端错误（${status}）`,
      hint: '接口侧的问题，稍后重试；如果用的是中转站，去控制台看下服务状态。',
    };
  }
  return { title: '生成失败', hint: clipApiErrorDetail(raw) || '未知错误' };
}
