/**
 * 推理后端与模型族方言判定层（samplingProfile 与 thinkingControl 共享）。
 *
 * 集中维护本地/局域网地址判定、端口提取、端口→后端映射与模型族检测，
 * 避免多个策略模块各自拷贝一份正则并产生语义漂移。
 */

export type InferenceBackend = 'llamacpp' | 'lmstudio' | 'ollama' | 'vllm' | 'generic';

export type ModelFamily = 'qwen3' | 'deepseek-v4' | 'glm' | 'kimi' | 'minimax' | 'other';

/** 本地/局域网常用端口到推理后端的映射表 */
export const PORT_BACKEND_MAP: Readonly<Record<number, Exclude<InferenceBackend, 'generic'>>> = {
  11434: 'ollama',
  1234: 'lmstudio',
  8080: 'llamacpp',
  8081: 'llamacpp',
  9931: 'llamacpp',
  8000: 'vllm',
  8001: 'vllm',
  5000: 'vllm',
};

/**
 * 是否指向本机/局域网推理服务（LM Studio、Ollama、llama.cpp、vLLM 等）。
 * 与 llmClient.ts 的 isLocalBaseUrl 保持同一套判定规则。
 */
export function isLocalishBaseUrl(baseUrl: string): boolean {
  const url = (baseUrl || '').trim().toLowerCase();
  if (!url) return false;
  return (
    /(^|\/\/)(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)(:|\/|$)/.test(url) ||
    /\/\/(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(url)
  );
}

/** 提取 Base URL 中的显式端口号；无端口或非法则返回 null */
export function portOfBaseUrl(baseUrl: string): number | null {
  const m = /^[a-z]+:\/\/[^/]*?:(\d+)/i.exec((baseUrl || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/** 是否命中 Ollama 网关特征（端口 11434 或 URL 含 ollama/11434） */
export function isOllamaBaseUrl(baseUrl: string): boolean {
  const lower = (baseUrl || '').toLowerCase();
  return portOfBaseUrl(lower) === 11434 || lower.includes('ollama') || lower.includes('11434');
}

/** 是否命中 OpenRouter 网关 */
export function isOpenRouterBaseUrl(baseUrl: string): boolean {
  return (baseUrl || '').toLowerCase().includes('openrouter');
}

/** 是否命中阿里云百炼 / DashScope 网关 */
export function isDashScopeBaseUrl(baseUrl: string): boolean {
  return /dashscope|aliyun|bailian/.test((baseUrl || '').toLowerCase());
}

/**
 * 按 Base URL 推断推理后端。
 * 云端地址一律返回 generic；本地/局域网优先按端口表，其次按关键词，最后回落 vllm。
 */
export function inferBackendFromBaseUrl(baseUrl: string): InferenceBackend {
  const base = (baseUrl || '').toLowerCase();
  if (!isLocalishBaseUrl(base)) return 'generic';

  const port = portOfBaseUrl(base);
  if (port !== null && port in PORT_BACKEND_MAP) {
    return PORT_BACKEND_MAP[port];
  }
  if (base.includes('ollama')) return 'ollama';
  if (base.includes('llama')) return 'llamacpp';
  // 局域网里跑推理服务，多半是 vLLM / TGI；它认 repetition_penalty
  return 'vllm';
}

/** DeepSeek V4 系列（V4 / Flash / 1017 等） */
export function isDeepSeekV4Model(model: string | undefined): boolean {
  const m = (model || '').toLowerCase();
  if (!m.includes('deepseek')) return false;
  return /v4|flash|1017/.test(m);
}

/**
 * 检测模型族（优先级与既有 thinkingControl 规则一致：qwen3 优先于其他族）。
 */
export function detectModelFamily(model: string | undefined): ModelFamily {
  const m = (model || '').toLowerCase();
  if (/qwen3/.test(m)) return 'qwen3';
  if (isDeepSeekV4Model(m)) return 'deepseek-v4';
  if (/glm|zhipu|bigmodel/.test(m)) return 'glm';
  if (/kimi|moonshot/.test(m)) return 'kimi';
  if (/minimax/.test(m)) return 'minimax';
  return 'other';
}

/**
 * 强制思考 / 无法关闭思考的型号。
 * 对这些模型注入 disabled 会被上游以 400 拒绝，因此一律跳过。
 */
export function isForcedThinkingModel(model: string | undefined): boolean {
  const m = (model || '').toLowerCase().replace(/[\s_]/g, '-');
  // Kimi K3 与 k2.7-code 官方标注「始终思考」，传 thinking.disabled 会 400
  if (/(?:^|[/[\]\s])k3(?:[-._\s]|$)|kimi-k3|k2\.7/.test(m)) return true;
  // 智谱 GLM-5.3/5.4（含 FLASH / FLASHX）官方明确 disabled 会报错
  if (/glm-?5\.(?:3|4)/.test(m)) return true;
  // Claude Opus/Sonnet/Fable/Mythos 5.x 部分型号拒绝 disabled
  if (/(?:opus|sonnet|fable|mythos)[-_.]?5[-_.]?[0-9]/.test(m)) return true;
  // MiniMax M2.x 交错思考无法关闭
  if (/minimax-?m2/.test(m)) return true;
  // DeepSeek R1 / reasoner 无法关闭思考
  if (/deepseek-(?:r1|reasoner)/.test(m)) return true;
  // OpenAI o1 / o3 / o4 系列推理模型不接受 reasoning_effort: 'none'
  if (/(?:^|[/[\]\s])o(?:1|3|4)(?:[-._\s]|$)/.test(m)) return true;
  // 通义千问 QwQ 推理模型默认始终思考
  if (/(?:^|[/[\]\s])qwq(?:[-._\s]|$)/.test(m)) return true;
  return false;
}
