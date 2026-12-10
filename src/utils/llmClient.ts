import type { ApiConfig, OpenAIMessage } from '../types/index.ts';
import {
  buildAnthropicPayload,
  buildGeminiPayload,
  extractNonStreamText,
  parseStreamChunkByProtocol,
  resolveProtocol,
} from './llmProtocols.ts';
import { applyDisableThinkingParams } from './thinkingControl.ts';

export { applyDisableThinkingParams, isDeepSeekV4Model } from './thinkingControl.ts';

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

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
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
  const cleanBase = normalizeBaseUrl(baseUrl || 'https://api.openai.com/v1');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const cleanProxy = (proxyUrl || '').trim().replace(/\/+$/, '');
  const cleanProxyToken = (proxyToken || '').trim();
  const direct = !cleanProxy || isLocalBaseUrl(cleanBase);
  const directHeaders =
    direct && !isLocalBaseUrl(cleanBase) && cleanProxyToken
      ? { ...headers, 'X-Proxy-Token': cleanProxyToken }
      : headers;
  if (direct) {
    return { url: `${cleanBase}${cleanPath}`, headers: directHeaders };
  }
  return {
    url: `${cleanProxy}${cleanPath}`,
    headers: {
      ...headers,
      'X-Target-Base': cleanBase,
      ...(cleanProxyToken ? { 'X-Proxy-Token': cleanProxyToken } : {}),
    },
  };
}

/**
 * 抗抽风采样参数：
 * - top_p 是标准 OpenAI 字段，所有兼容接口都接受，负责截断低概率长尾
 * - min_p / repetition_penalty 属于 llama.cpp 生态，只对本地服务发送，
 *   免得 DeepSeek / OpenAI 这类云端接口收到不认识的字段直接 400
 */
function applySamplingParams(
  payload: Record<string, unknown>,
  apiConfig: ApiConfig
): void {
  if (apiConfig.topP !== undefined && apiConfig.topP > 0) {
    payload.top_p = apiConfig.topP;
  }
  if (isLocalBaseUrl(apiConfig.baseUrl)) {
    if (apiConfig.minP !== undefined && apiConfig.minP > 0) {
      payload.min_p = apiConfig.minP;
    }
    if (apiConfig.repetitionPenalty !== undefined && apiConfig.repetitionPenalty > 1) {
      payload.repetition_penalty = apiConfig.repetitionPenalty;
    }
  }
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

  const response = await fetch(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    let errDetail = '';
    try {
      const errJson = await response.json();
      errDetail = errJson?.error?.message || JSON.stringify(errJson);
    } catch {
      errDetail = await response.text().catch(() => '');
    }
    throw new Error(`API 请求失败 (${response.status}): ${errDetail || response.statusText}`);
  }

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
  const STREAM_IDLE_TIMEOUT_MS = 45_000;
  let buffer = '';
  let accumulated = '';
  let reasoningAcc = '';
  let finishReason = '';

  const readChunkWithTimeout = async () => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('模型流式响应超时（超过 45 秒未收到新数据）'));
          }, STREAM_IDLE_TIMEOUT_MS);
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
      buffer = lines.pop() ?? '';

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
            onReasoning?.(reasoningAcc);
          }
          if (text) {
            accumulated += text;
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
  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = '';
    try {
      const errJson = await res.json();
      detail = errJson?.error?.message || JSON.stringify(errJson);
    } catch {
      detail = await res.text().catch(() => '');
    }
    throw new Error(`API 请求失败 (${res.status}): ${detail || res.statusText}`);
  }
  const data = (await res.json()) as Record<string, unknown>;
  const { text, finishReason } = extractNonStreamText(protocol, data);
  if (finishReason) params.onFinishReason?.(finishReason);
  return text;
}

export async function fetchAvailableModels(
  baseUrl: string,
  apiKey: string,
  proxyUrl?: string,
  proxyToken?: string
): Promise<string[]> {
  const rawHeaders: Record<string, string> = {};
  if (apiKey.trim()) {
    rawHeaders['Authorization'] = `Bearer ${apiKey.trim()}`;
  }
  const { url, headers } = resolveProxiedRequest(baseUrl, '/models', rawHeaders, proxyUrl, proxyToken);
  const res = await fetch(url, {
    headers,
    signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(15_000) : undefined,
  });
  if (!res.ok) {
    throw new Error(`获取模型列表失败 (${res.status})`);
  }
  const data = await res.json();
  if (Array.isArray(data?.data)) {
    return data.data
      .map((item: { id?: string }) => item.id)
      .filter((id: unknown): id is string => typeof id === 'string')
      .sort();
  }
  return [];
}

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
          : '第三方接口未开放 CORS 或网络不可达：可在「设置 → 模型与数据 → CORS 跨域代理」填入 /__llm_proxy（本地开发/预览）或你的 Worker / sync-relay 代理地址。',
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
  if (status === '400') {
    return {
      title: '请求被拒绝（400）',
      hint: `多半是模型名或参数不被支持（当前模型：${model}）。可以试试关掉「关闭思考」或调小 max_tokens。`,
    };
  }
  if (/timeout|timed out/i.test(raw)) {
    return {
      title: '请求超时',
      hint: '模型可能还在加载，或上下文太长；稍后重试，或在设置里调小上下文窗口。',
    };
  }
  if (status && Number(status) >= 500) {
    return {
      title: `服务端错误（${status}）`,
      hint: '接口侧的问题，稍后重试；如果用的是中转站，去控制台看下服务状态。',
    };
  }
  return { title: '生成失败', hint: raw || '未知错误' };
}
