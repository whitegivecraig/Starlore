import type { ApiConfig, LlmProtocol } from '../types/index.ts';
import { resolveProtocol } from './llmProtocols.ts';
import {
  detectModelFamily,
  isDashScopeBaseUrl,
  isDeepSeekV4Model,
  isForcedThinkingModel,
  isOllamaBaseUrl,
  isOpenRouterBaseUrl,
} from './modelDialects.ts';

export { isDeepSeekV4Model };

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
  if (isOpenRouterBaseUrl(base)) {
    return patch({ reasoning: { effort: 'none' } }, 'openrouter');
  }
  if (isOllamaBaseUrl(base)) {
    return patch({ think: false }, 'ollama');
  }

  // 强制思考型号：跳过，避免 400
  if (isForcedThinkingModel(model)) return patch({}, 'forced-skip');

  const family = detectModelFamily(model);

  // Qwen3 系列：OpenAI 兼容走 chat_template_kwargs，百炼走顶层 enable_thinking
  if (family === 'qwen3') {
    if (isDashScopeBaseUrl(base)) {
      return patch({ enable_thinking: false }, 'qwen3-dashscope');
    }
    return patch({ chat_template_kwargs: { enable_thinking: false } }, 'qwen3-template');
  }

  // thinking.type=disabled 方言
  if (family === 'deepseek-v4') return patch({ thinking: { type: 'disabled' } }, 'deepseek-v4');
  if (family === 'glm') return patch({ thinking: { type: 'disabled' } }, 'glm');
  if (family === 'kimi') return patch({ thinking: { type: 'disabled' } }, 'kimi');
  if (family === 'minimax') return patch({ thinking: { type: 'disabled' } }, 'minimax');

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
