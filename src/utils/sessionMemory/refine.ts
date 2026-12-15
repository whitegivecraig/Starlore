/**
 * 独立分段摘要（episode）与单条摘要 AI 提炼压缩。
 *
 * 解决滚动合并摘要在超字数上限时按比例硬切小标题尾部导致新剧情丢失的问题：
 * - 每轮总结只针对本段新剧情生成独立摘要卡片（kind: 'episode'），旧摘要仅作只读参考防重复；
 * - 注入上下文时按预算组合最近多张独立摘要 + 往期幕纲要，数量多时可一键折叠早期摘要；
 * - 提供单条摘要「AI 提炼压缩」，把冗长摘要语义浓缩到目标字数内，而非暴力硬切。
 */

import type { ApiConfig, OpenAIMessage, SessionSummary } from '../../types/index.ts';
import type { requestChatCompletion } from '../llmClient.ts';
import { requestTaskChatCompletion } from '../sidecarClient.ts';
import {
  fitSummarySections,
  resolveSummaryCharLimit,
  SUMMARY_CHAR_LIMIT_MIN,
  SUMMARY_MAX_TOKENS,
  summaryTokenBudget,
} from './budget.ts';
import { buildArcHistoryDigest } from './dedupe.ts';
import { clipSentence, extractSectionBody } from './shared.ts';

/** 独立分段生成时，附带的前情只读参考上限（避免把整张旧摘要塞进输入浪费 Token） */
export const EPISODE_PREV_REF_MAX_CHARS = 450;
/** 独立分段多卡拼入每轮聊天提示词的总预算（字），控制每轮常驻输入开销 */
export const EPISODE_LOCAL_MEMORY_BUDGET = 2200;

/** 把上一张摘要压缩成紧凑的只读前情提示（优先保留关键事件、未解决悬念与关系现状） */
export function compactPreviousSummaryRef(
  content: string,
  maxChars = EPISODE_PREV_REF_MAX_CHARS
): string {
  const trimmed = content.trim();
  if (!trimmed || trimmed.length <= maxChars) return trimmed;
  const picks: string[] = [];
  const sections: Array<[string, number]> = [
    ['关键事件', Math.round(maxChars * 0.45)],
    ['未解决悬念', Math.round(maxChars * 0.3)],
    ['关系现状', Math.round(maxChars * 0.25)],
  ];
  for (const [name, quota] of sections) {
    const body = extractSectionBody(trimmed, name).trim();
    if (!body || /^(无|无重要变化|无新变化|暂无)[。.]?$/.test(body)) continue;
    picks.push(`【${name}】${clipSentence(body.replace(/\s*\n+\s*/g, '；'), quota)}`);
  }
  if (picks.length === 0) return clipSentence(trimmed, maxChars);
  return clipSentence(picks.join('\n'), maxChars);
}

/** 独立分段模式的系统提示词：单卡目标精炼到 420–850 字，杜绝凑字数与复述旧剧情 */
export function buildEpisodeSystemPrompt(charLimit: number): string {
  const target = Math.max(420, Math.min(850, Math.round(charLimit * 0.35)));
  return `你是长篇角色扮演的「分段剧情记录员」。请只总结【本段待总结的新剧情】，不要复述【前情参考】里已经发生过的旧事件。
【输出格式】只用中文，严格按下面五个标题分段输出，不输出解释、代码块或多余标题：
【角色与人设锚点】
【关系现状】
【关键事件】
【未解决悬念】
【世界变化】
【精炼要求】
- 全文严格控制在 ${target} 字以内，尽量短小精准、信息密度高，绝不水字数。
- 每段用简洁短句列出本段真正的新进展、新线索、新约定或状态变化，不写流水账、不逐句复述台词、不做修辞铺垫。
- 本段没有新变化的标题直接写「无新变化」（不要为了填满五个标题硬凑旧设定或废话）。
- 【关键事件】按时间顺序记会改变后续走向的事实与获得/失去的物品；【未解决悬念】只记尚未解决的新谜团与约定。
- 不要写「后来」「之后」这类旁白，不要替用户决定内心感受。`;
}

/** 独立分段模式的用户侧提示词：旧摘要压成极简只读前情，要求只总结本段新剧情 */
export function buildEpisodeUserPrompt(params: {
  sessionTitle: string;
  named: string;
  previousSummary?: SessionSummary | null;
  dialogue: string;
}): string {
  const { sessionTitle, named, previousSummary, dialogue } = params;
  const prevRef = previousSummary?.content
    ? compactPreviousSummaryRef(previousSummary.content)
    : '';
  return [
    `存档名称：${sessionTitle}`,
    named ? `已知人物：${named}` : '',
    '',
    prevRef
      ? `【前情参考（只读背景，请勿重复抄写旧事件；本份摘要只记录下方新剧情的新进展、变化与新悬念）】\n${prevRef}`
      : '（这是本存档第一段摘要，没有前情参考。）',
    '',
    `【本段待总结的新剧情】\n${dialogue}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 组合多张独立摘要（episode）用于注入提示词：
 * 保留最近若干张独立卡片（从新到旧装入预算，按时间正序输出），更早的卡片交给往期幕纲要打捞。
 */
export function composeEpisodeLocalMemoryText(
  allSummaries: SessionSummary[],
  sessionId: string,
  totalBudget = EPISODE_LOCAL_MEMORY_BUDGET
): string | null {
  const own = allSummaries
    .filter((s) => s.sessionId === sessionId && s.content.trim())
    .sort((a, b) => a.toIndex - b.toIndex || a.createdAt - b.createdAt);
  if (own.length < 2) return null;
  const hasEpisode = own.some((s) => s.kind === 'episode');
  if (!hasEpisode) return null;

  const picked: SessionSummary[] = [];
  let used = 0;
  // 从最新卡片倒着挑，至少纳入最新 1 张，最多纳入最近 3 张且总字数不超出预算
  for (let i = own.length - 1; i >= 0 && picked.length < 3; i -= 1) {
    const item = own[i];
    const cost = item.content.length + 32;
    if (picked.length > 0 && used + cost > totalBudget) break;
    picked.unshift(item);
    used += cost;
  }

  const latestTo = picked[picked.length - 1].toIndex;
  const blocks = picked.map(
    (s) => `--- 第 ${s.fromIndex}–${s.toIndex} 条剧情摘要 ---\n${s.content.trim()}`
  );
  const head =
    `【本存档长期记忆（共 ${own.length} 段独立摘要，已总结至第 ${latestTo} 条消息）｜` +
    `这是已经发生的事实，不要推翻、也不要重新演一遍】\n${blocks.join('\n\n')}`;

  const earliestPickedId = picked[0].id;
  const earlierCount = own.findIndex((s) => s.id === earliestPickedId);
  if (earlierCount <= 0) return head;

  // 仅对未被完整纳入的更早卡片做往期幕纲要打捞，避免与上方重复
  const earlierAndAnchor = [...own.slice(0, earlierCount), picked[picked.length - 1]];
  const arcDigest = buildArcHistoryDigest(earlierAndAnchor, sessionId);
  if (!arcDigest) return head;
  return `${head}\n\n【更早期幕纲要（更早阶段的关键节点，防止长剧情失忆）】\n${arcDigest}`;
}

export interface RefineSummaryParams {
  apiConfig: ApiConfig;
  summary: SessionSummary;
  /** 目标压缩上限（字）；默认取当前配置上限与「原长 65%」中的较小值，确保真能压瘦 */
  targetCharLimit?: number;
  signal?: AbortSignal;
  requester?: typeof requestChatCompletion;
  /** 解析器注入（由 summarize.ts 提供，避免重复实现解析逻辑） */
  parseSections: (raw: string) => string[];
}

export interface RefineSummaryResult {
  content: string;
  beforeChars: number;
  afterChars: number;
}

/** 用 AI 对单条摘要做语义提炼压缩，保留全部关键事实并压入目标字数内 */
export async function refineSummaryContent({
  apiConfig,
  summary,
  targetCharLimit,
  signal,
  requester,
  parseSections,
}: RefineSummaryParams): Promise<RefineSummaryResult> {
  const before = summary.content.trim();
  if (!before) {
    throw new Error('这条摘要没有可提炼的内容');
  }
  const configured = resolveSummaryCharLimit(apiConfig.summaryCharLimit);
  // 若原文比设定上限还短，默认压到原文 60%（不低于 400 字），确保提炼后显著瘦身
  const autoTarget = Math.min(configured, Math.max(400, Math.round(before.length * 0.6)));
  const limit = Math.max(
    400,
    Math.min(configured, Math.round(targetCharLimit ?? autoTarget))
  );

  const systemPrompt = [
    '你是互动文字角色扮演游戏的剧情记忆编辑。',
    `请把用户提供的单份五段式摘要进一步提炼压缩，总字数严格控制在 ${limit} 字以内。`,
    '严格使用以下五个【】标题分段：',
    '【角色与人设锚点】【关系现状】【关键事件】【未解决悬念】【世界变化】',
    '规则：',
    '1. 合并重复或相近的事实，删去铺垫、修辞与琐碎过程，只留关键事件结果、物品线索、关系转折与未解悬念。',
    '2. 绝不编造原摘要里没有的新剧情或新设定。',
    '3. 每段用简洁短句，只输出这五段内容，不要额外解释或代码块。',
  ].join('\n');

  const raw = await requestTaskChatCompletion({
    apiConfig,
    task: 'summary',
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `【原摘要（当前 ${before.length} 字，请提炼至 ${limit} 字以内）】\n${before}`,
      },
    ] as OpenAIMessage[],
    signal,
    maxTokens: Math.min(SUMMARY_MAX_TOKENS, summaryTokenBudget(before, Math.max(limit, SUMMARY_CHAR_LIMIT_MIN))),
    temperature: 0.25,
    requester,
  });

  const parts = parseSections(raw);
  if (parts.length < 3) {
    const preview = raw.replace(/\s+/g, ' ').trim().slice(0, 240) || '（空输出）';
    throw new Error(`模型未按五段式格式返回提炼结果，原摘要未改动。原始输出：${preview}`);
  }
  // fitSummarySections 最低 1200 字兜底，若用户要求压得更短则按目标字数再温和收尾
  const fitted = fitSummarySections(parts, Math.max(limit, SUMMARY_CHAR_LIMIT_MIN));
  return {
    content: fitted,
    beforeChars: before.length,
    afterChars: fitted.length,
  };
}

/** 本存档摘要 → 提示词段落（独立分段多卡按预算拼接，老摘要自动附带往期幕纲要） */
export function localMemoryText(
  summary: SessionSummary | null,
  allSummaries?: SessionSummary[]
): string {
  if (!summary?.content) return '';
  if (allSummaries && allSummaries.length >= 2) {
    const episodeText = composeEpisodeLocalMemoryText(allSummaries, summary.sessionId);
    if (episodeText) return episodeText;
  }
  const base =
    `【本存档长期记忆（已总结前 ${summary.toIndex} 条消息）｜这是已经发生的事实，` +
    `不要推翻、也不要重新演一遍】\n${summary.content}`;
  if (!allSummaries || allSummaries.length < 2) return base;
  const arcDigest = buildArcHistoryDigest(allSummaries, summary.sessionId);
  if (!arcDigest) return base;
  return `${base}\n\n【往期幕纲要（更早阶段的关键节点，防止长剧情失忆）】\n${arcDigest}`;
}
