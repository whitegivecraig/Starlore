/**
 * 长剧情的长期记忆（barrel 入口）。
 *
 * 实现已按职责拆分到 ./sessionMemory/ 子模块：
 * - shared.ts      无状态叶子工具（段落定位 / 裁剪 / 相似度）
 * - budget.ts      预算计算、字符裁剪、章节拟合
 * - dedupe.ts      相似度包含判定、去重吸收、旧摘要折叠、往期幕纲要
 * - summarize.ts   摘要归一化、pending 统计、提示词构造与 LLM 摘要生成 / 解析
 * - worldMemory.ts 跨存档共享记忆、inspectWorldMemory / worldMemoryText、时间线关系
 *
 * 本文件原样重导出上述全部公开类型、常量与函数，既有 import 路径与调用方无需改动。
 */

export * from './sessionMemory/shared.ts';
export * from './sessionMemory/budget.ts';
export * from './sessionMemory/dedupe.ts';
export * from './sessionMemory/summarize.ts';
export * from './sessionMemory/refine.ts';
export * from './sessionMemory/worldMemory.ts';

import type { ApiConfig, SessionSummary } from '../types/index.ts';
import type { requestChatCompletion } from './llmClient.ts';
import { refineSummaryContent, type RefineSummaryResult } from './sessionMemory/refine.ts';
import { parseSummaryParts } from './sessionMemory/summarize.ts';

/** 对单条已有摘要执行 AI 语义提炼压缩（自动复用五段式解析与字数上限收敛） */
export function refineSummary(params: {
  apiConfig: ApiConfig;
  summary: SessionSummary;
  targetCharLimit?: number;
  signal?: AbortSignal;
  requester?: typeof requestChatCompletion;
}): Promise<RefineSummaryResult> {
  return refineSummaryContent({
    ...params,
    parseSections: (raw) => parseSummaryParts(raw, false),
  });
}
