import type { ApiConfig, OpenAIMessage, SidecarTaskType } from '../types/index.ts';
import { requestChatCompletion } from './llmClient.ts';

export const ALL_SIDECAR_TASKS: SidecarTaskType[] = [
  'innerThought',
  'summary',
  'cardRefine',
  'characterGen',
  'mediaDirector',
  'extensionGen',
  'worldEvolve',
  'spotlight',
  'replySuggest',
];

export const SIDECAR_TASK_LABELS: Record<
  SidecarTaskType,
  { label: string; desc: string }
> = {
  innerThought: {
    label: '导演内心独白',
    desc: '发言前先让角色私下梳理动机；建议交给旁路小模型，避免主模型每轮多等一次',
  },
  summary: {
    label: '长剧情摘要',
    desc: '自动/手动五段式剧情总结与跨存档共享记忆摘录',
  },
  cardRefine: {
    label: '角色与面具精修',
    desc: '自动微调角色卡、关系演进、面具档案与新登场配角建卡',
  },
  characterGen: {
    label: 'AI 一句话建卡',
    desc: '根据自然语言描述生成角色卡与玩家面具设定',
  },
  mediaDirector: {
    label: '媒体导演辅助',
    desc: '生图提示词润色、分镜构图推断与角色音色画像分析',
  },
  extensionGen: {
    label: '扩展面板生成',
    desc: '根据角色与世界观一键生成自定义 HTML/JS 状态栏扩展',
  },
  worldEvolve: {
    label: '世界账本演化',
    desc: '每轮回复后增量更新地点、时间、天气、在场人物与关键物品',
  },
  spotlight: {
    label: '聚光灯调度',
    desc: '分角接力前先决定这一轮由哪 1~2 位在场角色开口，避免所有 NPC 挤在同一条回复里抢戏',
  },
  replySuggest: {
    label: '接话选项',
    desc: '卡壳时生成三条玩家视角的候选台词 / 行动；交给旁路小模型更省主模型额度',
  },
};

export interface ResolvedSidecar {
  config: ApiConfig;
  usingSidecar: boolean;
  fallbackToPrimary: boolean;
}

/**
 * 判断某个辅助任务是否启用了独立的旁路小模型：
 * 必须开启 sidecar.enabled，该任务未被关闭，且至少覆写了 model / baseUrl / apiKey 之一。
 */
export function isSidecarTaskEnabled(
  apiConfig: ApiConfig,
  task: SidecarTaskType
): boolean {
  const sc = apiConfig.sidecar;
  if (!sc?.enabled) return false;
  if (sc.tasks && sc.tasks[task] === false) return false;
  return Boolean(
    sc.model?.trim() || sc.baseUrl?.trim() || sc.apiKey?.trim()
  );
}

/**
 * 解析辅助任务实际使用的 ApiConfig（未启用或未覆写时返回主接口配置）。
 */
export function resolveSidecarApiConfig(
  apiConfig: ApiConfig,
  task: SidecarTaskType
): ResolvedSidecar {
  const sc = apiConfig.sidecar;
  if (!isSidecarTaskEnabled(apiConfig, task) || !sc) {
    return {
      config: apiConfig,
      usingSidecar: false,
      fallbackToPrimary: false,
    };
  }

  const baseUrl = sc.baseUrl?.trim() || apiConfig.baseUrl;
  const apiKey = sc.apiKey?.trim() || apiConfig.apiKey;
  const model = sc.model?.trim() || apiConfig.model;
  const protocol = sc.protocol || (sc.baseUrl?.trim() ? undefined : apiConfig.protocol);

  return {
    config: {
      ...apiConfig,
      protocol,
      baseUrl,
      apiKey,
      model,
    },
    usingSidecar: true,
    fallbackToPrimary: sc.fallbackToPrimary !== false,
  };
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

/**
 * 统一的辅助任务非流式请求入口：
 * 优先走 Sidecar 旁路小模型，失败时（非主动取消、且未禁用回退）自动回退到主模型。
 */
export async function requestTaskChatCompletion(params: {
  apiConfig: ApiConfig;
  task: SidecarTaskType;
  messages: OpenAIMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  requester?: typeof requestChatCompletion;
  /**
   * 旁路失败时是否允许回退主模型；默认 true（沿用 sidecar.fallbackToPrimary）。
   * 设为 false 的任务（如内心独白）失败即放弃，绝不让主模型多等一轮。
   */
  allowFallback?: boolean;
  /** 结束原因回调：length 表示被 max_tokens 截断，调用方可据此扩容重试 */
  onFinishReason?: (reason: string) => void;
  /** 总超时（毫秒）；缺省沿用 requestChatCompletion 的 300s，旁路/主模型两次调用一致 */
  timeoutMs?: number;
}): Promise<string> {
  const callLlm = params.requester ?? requestChatCompletion;
  const resolved = resolveSidecarApiConfig(params.apiConfig, params.task);

  try {
    return await callLlm({
      apiConfig: resolved.config,
      messages: params.messages,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      signal: params.signal,
      onFinishReason: params.onFinishReason,
      timeoutMs: params.timeoutMs,
    });
  } catch (err) {
    if (
      !resolved.usingSidecar ||
      params.allowFallback === false ||
      !resolved.fallbackToPrimary ||
      isAbortError(err)
    ) {
      throw err;
    }
    if (params.signal?.aborted) {
      throw err;
    }
    console.warn(
      `[Sidecar] 任务 ${params.task} 旁路调用失败，已自动回退主模型:`,
      err instanceof Error ? err.message : err
    );
    return callLlm({
      apiConfig: params.apiConfig,
      messages: params.messages,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      signal: params.signal,
      onFinishReason: params.onFinishReason,
      timeoutMs: params.timeoutMs,
    });
  }
}
