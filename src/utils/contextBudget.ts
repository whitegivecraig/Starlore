import type { Character, ChatMessage, OpenAIMessage, Worldbook, WorldbookEntry } from '../types/index.ts';

export const DEFAULT_MAX_PROMPT_CHARS = 24_000;
export const DEFAULT_MAX_PROMPT_TOKENS = 8_192;
export const WORLDBOOK_CHAR_BUDGET = 3600;
export const WORLDBOOK_TOKEN_BUDGET = 1800;
export const MAX_ACTIVE_CAST = 5;

export interface ActiveCastResponder {
  kind: 'main' | 'persona' | 'cast' | 'auto';
  id: string;
}

export interface ActiveCastHints {
  /** 世界账本中当前在场的角色 id 列表 */
  presentCharacterIds?: readonly string[];
  /** 离队待返程任务关联的角色 id 列表 */
  pendingTaskCharacterIds?: readonly string[];
  /** 离队待返程任务关联的角色名列表（兼容未匹配到 id 的情况） */
  pendingTaskCharacterNames?: readonly string[];
  /** 长期记忆提示文本（如最新摘要的【未解决悬念】与【关系现状】） */
  memoryHintText?: string;
}

/**
 * 轻量中英文混合 Token 估算器（零外部 Tokenizer 依赖）：
 * - 中文/日文/韩文等 CJK 字符按 ~1.5 token 估算（部分模型 1~2 token）
 * - ASCII 词/数字按 ~4 字符 = 1 token 估算
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjkCount += 1;
    }
  }
  const nonCjkCount = text.length - cjkCount;
  return Math.ceil(cjkCount * 1.5 + nonCjkCount / 4);
}

/**
 * 从登场配角中挑选注入提示词的活跃角色（硬上限 MAX_ACTIVE_CAST）。
 *
 * 打分可叠加（基础分仍为登场序号 idx）：
 * - 本轮指定发言人 +10_000
 * - 位于 hints.presentCharacterIds（世界账本在场）+3_000
 * - 名字出现在最近 12 条消息 +1_000
 * - 位于 hints.pendingTaskCharacterIds / pendingTaskCharacterNames（离队待返程，提前唤醒防 OOC）+600
 * - 名字（长度 >= 2）出现在 hints.memoryHintText（摘要悬念/关系提及）+300
 *
 * 纯函数：不修改任何入参；缺省 hints 时结果与原实现等价。
 */
export function pickActiveCast(
  cast: Character[],
  recentMessages: ChatMessage[],
  responder: ActiveCastResponder,
  hints?: ActiveCastHints
): Character[] {
  if (cast.length <= MAX_ACTIVE_CAST) return cast;
  const recentText = recentMessages
    .slice(-12)
    .map((m) => `${m.speakerName || ''}\n${m.content}`)
    .join('\n');
  const presentIds = hints?.presentCharacterIds;
  const pendingIds = hints?.pendingTaskCharacterIds;
  const pendingNames = hints?.pendingTaskCharacterNames;
  const memoryHintText = hints?.memoryHintText;
  const scored = cast.map((c, idx) => {
    let score = idx; // 越晚登场的配角基础分越高
    if (responder.kind === 'cast' && responder.id === c.id) score += 10_000;
    if (presentIds?.includes(c.id)) score += 3_000;
    if (c.name && recentText.includes(c.name)) score += 1_000;
    if (pendingIds?.includes(c.id)) score += 600;
    else if (c.name && pendingNames?.includes(c.name)) score += 600;
    if (memoryHintText && c.name && c.name.length >= 2 && memoryHintText.includes(c.name)) {
      score += 300;
    }
    return { c, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, MAX_ACTIVE_CAST).map((x) => x.c);
}

export function resolveWorldbookBudget(worldbookBudget?: number): number {
  return worldbookBudget === 0
    ? Number.POSITIVE_INFINITY
    : Math.max(600, worldbookBudget ?? WORLDBOOK_CHAR_BUDGET);
}

export function applyWorldbookGlobalLoreBudget(
  worldbook: Worldbook,
  rawLore: string,
  wbBudget: number
): { section: string; used: number } {
  let loreText = rawLore.trim();
  if (!loreText) return { section: '', used: 0 };
  if (Number.isFinite(wbBudget)) {
    // 总纲最多占用世界书预算的 60%（至少 800 字），留出空间给按需触发条目
    const loreCap = Math.max(800, Math.floor(wbBudget * 0.6));
    if (loreText.length > loreCap) {
      loreText = `${loreText.slice(0, loreCap)}…（世界观总纲已按世界书预算截断）`;
    }
  }
  const section = `【世界观总纲：${worldbook.name}】\n${loreText}`;
  return { section, used: section.length };
}

export interface BudgetedEntries {
  /** 真正注入提示词的条目 */
  kept: WorldbookEntry[];
  /** 因预算被裁掉的条目：上下文透视器要把它们明确列出来，而不是静默消失 */
  dropped: WorldbookEntry[];
}

export function selectBudgetedWorldbookEntries(
  activeEntries: WorldbookEntry[],
  wbBudget: number,
  initialUsed: number,
  hasLoreSection: boolean,
  renderText: (s: string) => string
): BudgetedEntries {
  let wbUsed = initialUsed;
  const kept: WorldbookEntry[] = [];
  const dropped: WorldbookEntry[] = [];
  for (const e of activeEntries) {
    const contentLen = renderText(e.content.trim()).length + e.title.length + 12;
    const hasAny = kept.length > 0 || hasLoreSection;
    if (hasAny && Number.isFinite(wbBudget) && wbUsed + contentLen > wbBudget) {
      dropped.push(e);
      continue;
    }
    kept.push(e);
    wbUsed += contentLen;
  }
  return { kept, dropped };
}

export function trimHistoryByCharBudget(params: {
  trimmedHistory: OpenAIMessage[];
  omittedHistory: OpenAIMessage[];
  maxPromptChars?: number;
  nonHistoryChars: number;
}): { trimmedHistory: OpenAIMessage[]; omittedHistory: OpenAIMessage[] } {
  const { nonHistoryChars } = params;
  let { trimmedHistory, omittedHistory } = params;

  const maxPromptChars =
    params.maxPromptChars === 0
      ? Number.POSITIVE_INFINITY
      : Math.max(6000, params.maxPromptChars ?? DEFAULT_MAX_PROMPT_CHARS);

  if (Number.isFinite(maxPromptChars) && trimmedHistory.length > 2) {
    const historyBudget = Math.max(3600, maxPromptChars - nonHistoryChars);
    let keptChars = 0;
    let cutIdx = trimmedHistory.length;
    for (let i = trimmedHistory.length - 1; i >= 0; i -= 1) {
      const len = trimmedHistory[i].content.length;
      if (trimmedHistory.length - i > 2 && keptChars + len > historyBudget) {
        break;
      }
      keptChars += len;
      cutIdx = i;
    }
    if (cutIdx > 0) {
      omittedHistory = [...omittedHistory, ...trimmedHistory.slice(0, cutIdx)];
      trimmedHistory = trimmedHistory.slice(cutIdx);
    }
  }

  return { trimmedHistory, omittedHistory };
}

/**
 * [实验性] 解析世界书 Token 预算（0 表示不限制，否则至少 300 tokens）。
 */
export function resolveWorldbookTokenBudget(worldbookTokenBudget?: number): number {
  return worldbookTokenBudget === 0
    ? Number.POSITIVE_INFINITY
    : Math.max(300, worldbookTokenBudget ?? WORLDBOOK_TOKEN_BUDGET);
}

/**
 * [实验性] 解析单次请求的输入 Token 上限（0 表示不限制，否则至少 1024 tokens）。
 */
export function resolvePromptInputTokenBudget(maxPromptTokens?: number): number {
  return maxPromptTokens === 0
    ? Number.POSITIVE_INFINITY
    : Math.max(1024, maxPromptTokens ?? DEFAULT_MAX_PROMPT_TOKENS);
}

function truncateTextToTokenBudget(text: string, maxTokens: number): string {
  if (estimateTokens(text) <= maxTokens) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokens(text.slice(0, mid)) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, lo);
}

/**
 * [实验性] 按 Token 预算裁剪世界观总纲（最多占用世界书 Token 预算的 60%，至少 400 tokens）。
 */
export function applyWorldbookGlobalLoreTokenBudget(
  worldbook: Worldbook,
  rawLore: string,
  wbTokenBudget: number
): { section: string; usedTokens: number } {
  let loreText = rawLore.trim();
  if (!loreText) return { section: '', usedTokens: 0 };
  if (Number.isFinite(wbTokenBudget)) {
    const loreCap = Math.max(400, Math.floor(wbTokenBudget * 0.6));
    if (estimateTokens(loreText) > loreCap) {
      loreText = `${truncateTextToTokenBudget(loreText, Math.max(360, loreCap - 24))}…（世界观总纲已按 Token 预算截断）`;
    }
  }
  const section = `【世界观总纲：${worldbook.name}】\n${loreText}`;
  return { section, usedTokens: estimateTokens(section) };
}

/**
 * [实验性] 基于优先级与信息密度（priority / tokenCost）的竞价截断：
 * - alwaysActive 与 @D 条目拥有置顶权重
 * - 普通条目按 (2000 - order) / tokenCost 竞价，优先保留高优先级且精炼的条目
 * - 最终返回仍保持原始注入顺序
 */
export function selectBudgetedWorldbookEntriesByTokens(
  activeEntries: WorldbookEntry[],
  wbTokenBudget: number,
  initialUsedTokens: number,
  hasLoreSection: boolean,
  renderText: (s: string) => string
): BudgetedEntries {
  if (!Number.isFinite(wbTokenBudget)) {
    return { kept: activeEntries, dropped: [] };
  }

  const candidates = activeEntries.map((entry, idx) => {
    const rendered = renderText(entry.content.trim());
    const cost = Math.max(1, estimateTokens(rendered) + estimateTokens(entry.title) + 6);
    const order = entry.order ?? 100;
    const isPinned = entry.alwaysActive || entry.position === 'at_depth';
    const score = (isPinned ? 100_000 : 0) + Math.max(10, 2000 - order) / Math.max(20, cost);
    return { entry, idx, cost, score };
  });

  candidates.sort((a, b) => b.score - a.score || a.idx - b.idx);

  let used = initialUsedTokens;
  const pickedIndices = new Set<number>();
  const droppedIndices = new Set<number>();
  for (const item of candidates) {
    const hasAny = pickedIndices.size > 0 || hasLoreSection;
    if (hasAny && used + item.cost > wbTokenBudget) {
      droppedIndices.add(item.idx);
      continue;
    }
    pickedIndices.add(item.idx);
    used += item.cost;
  }

  return {
    kept: activeEntries.filter((_, idx) => pickedIndices.has(idx)),
    dropped: activeEntries.filter((_, idx) => droppedIndices.has(idx)),
  };
}

/**
 * [实验性] 按 Token 预算从早到晚裁剪对话历史，至少保留最近 2 条消息。
 */
export function trimHistoryByTokenBudget(params: {
  trimmedHistory: OpenAIMessage[];
  omittedHistory: OpenAIMessage[];
  maxInputTokens: number;
  nonHistoryTokens: number;
}): { trimmedHistory: OpenAIMessage[]; omittedHistory: OpenAIMessage[] } {
  const { maxInputTokens, nonHistoryTokens } = params;
  let { trimmedHistory, omittedHistory } = params;

  if (Number.isFinite(maxInputTokens) && trimmedHistory.length > 2) {
    const historyBudget = Math.max(800, maxInputTokens - nonHistoryTokens);
    let keptTokens = 0;
    let cutIdx = trimmedHistory.length;
    for (let i = trimmedHistory.length - 1; i >= 0; i -= 1) {
      const msgTokens = estimateTokens(trimmedHistory[i].content) + 6;
      if (trimmedHistory.length - i > 2 && keptTokens + msgTokens > historyBudget) {
        break;
      }
      keptTokens += msgTokens;
      cutIdx = i;
    }
    if (cutIdx > 0) {
      omittedHistory = [...omittedHistory, ...trimmedHistory.slice(0, cutIdx)];
      trimmedHistory = trimmedHistory.slice(cutIdx);
    }
  }

  return { trimmedHistory, omittedHistory };
}
