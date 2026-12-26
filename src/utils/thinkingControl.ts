import type { ApiConfig, LlmProtocol } from '../types/index.ts';
import { resolveProtocol } from './llmProtocols.ts';

/**
 * 「关闭思考」参数方言表。
 *
 * 各厂商的 OpenAI 兼容接口用的是完全不同的字段：
 * - DeepSeek V4 / Flash / 1017、智谱 GLM、Kimi K2.5/2.6、MiniMax M3：thinking.type=disabled
 * - Qwen3 系列：chat_template_kwargs.enable_thinking=false（百炼则顶层 enable_thinking=false）
 * - OpenRouter：reasoning.effort=none
 * - Ollama：think=false
 * - 通用 llama.cpp / LM Studio：reasoning_effort=none
 * - Gemini 原生：generationConfig.thinkingConfig.thinkingBudget=0
 * - Anthropic 原生：不传 thinking 即默认关闭，无需补丁
 *
 * 注意：强制思考模型（GLM-5.3/5.4、Kimi K3、Claude Opus 5.5 等）收到 disabled 会 400，
 * 必须跳过，否则原本能用的总结会直接变成接口报错。
 */

export interface ThinkingPatch {
  /** 注入到 OpenAI 兼容 / Anthropic 顶层 payload */
  root: Record<string, unknown>;
  /** 注入到 Gemini generationConfig */
  gemini: Record<string, unknown>;
  /** 采用的策略名，便于测试与日志定位 */
  strategy: string;
}

/** 入参允许只给 model / disableThinking，便于单测与旁路复用 */
type ThinkingConfig = Pick<ApiConfig, 'model' | 'disableThinking'> &
  Partial<Pick<ApiConfig, 'baseUrl' | 'protocol'>>;

const EMPTY_PATCH: ThinkingPatch = { root: {}, gemini: {}, strategy: 'none' };

function patch(root: Record<string, unknown>, strategy: string, gemini: Record<string, unknown> = {}): ThinkingPatch {
  return { root, gemini, strategy };
}

/** DeepSeek V4 系列（V4 / Flash / 1017 等） */
export function isDeepSeekV4Model(model: string | undefined): boolean {
  const m = (model || '').toLowerCase();
  if (!m.includes('deepseek')) return false;
  return /v4|flash|1017/.test(m);
}

/**
 * 强制思考 / 无法关闭思考的型号。
 * 对这些模型注入 disabled 会被上游以 400 拒绝，因此一律跳过。
 */
function isForcedThinkingModel(model: string): boolean {
  const m = model.toLowerCase().replace(/[\s_]/g, '-');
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

/**
 * 解析关闭思考应注入的参数补丁。纯函数，流式与非流式共用。
 */
export function resolveDisableThinking(apiConfig: ThinkingConfig): ThinkingPatch {
  if (apiConfig.disableThinking === false) return { ...EMPTY_PATCH, strategy: 'preserved' };

  const protocol: LlmProtocol = resolveProtocol({
    protocol: apiConfig.protocol,
    baseUrl: apiConfig.baseUrl ?? '',
  });
  const model = (apiConfig.model || '').toLowerCase();
  const base = (apiConfig.baseUrl || '').toLowerCase();

  // Anthropic 原生：不传 thinking 即为关闭
  if (protocol === 'anthropic') return patch({}, 'anthropic-default-off');

  // Gemini 原生：thinkingBudget=0 可关 Flash；Pro 系列无法关闭
  if (protocol === 'gemini') {
    if (/pro/.test(model)) return patch({}, 'gemini-pro-forced');
    return patch({}, 'gemini-budget-zero', { thinkingConfig: { thinkingBudget: 0 } });
  }

  // 网关类优先于模型族判断：它们有统一的 reasoning 字段
  if (base.includes('openrouter')) {
    return patch({ reasoning: { effort: 'none' } }, 'openrouter');
  }
  if (base.includes('11434') || base.includes('ollama')) {
    return patch({ think: false }, 'ollama');
  }

  // 强制思考型号：跳过，避免 400
  if (isForcedThinkingModel(model)) return patch({}, 'forced-skip');

  // Qwen3 系列：OpenAI 兼容走 chat_template_kwargs，百炼走顶层 enable_thinking
  if (/qwen3/.test(model)) {
    if (/dashscope|aliyun|bailian/.test(base)) {
      return patch({ enable_thinking: false }, 'qwen3-dashscope');
    }
    return patch({ chat_template_kwargs: { enable_thinking: false } }, 'qwen3-template');
  }

  // thinking.type=disabled 方言
  if (isDeepSeekV4Model(model)) return patch({ thinking: { type: 'disabled' } }, 'deepseek-v4');
  if (/glm|zhipu|bigmodel/.test(model)) return patch({ thinking: { type: 'disabled' } }, 'glm');
  if (/kimi|moonshot/.test(model)) return patch({ thinking: { type: 'disabled' } }, 'kimi');
  if (/minimax/.test(model)) return patch({ thinking: { type: 'disabled' } }, 'minimax');

  // 通用兜底：本地 llama.cpp / LM Studio 等接受 reasoning_effort=none
  return patch({ reasoning_effort: 'none' }, 'generic');
}

/**
 * 把关闭思考补丁写入请求体：
 * - root 字段合并到顶层（OpenAI 兼容 / Anthropic）
 * - gemini 字段合并到 generationConfig
 */
export function applyDisableThinkingParams(
  payload: Record<string, unknown>,
  apiConfig: ThinkingConfig
): void {
  const resolved = resolveDisableThinking(apiConfig);
  Object.assign(payload, resolved.root);
  if (Object.keys(resolved.gemini).length > 0) {
    const existing = (payload.generationConfig ?? {}) as Record<string, unknown>;
    payload.generationConfig = { ...existing, ...resolved.gemini };
  }
}
