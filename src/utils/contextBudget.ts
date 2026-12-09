import type { Character, ChatMessage, OpenAIMessage, Worldbook, WorldbookEntry } from '../types';

export const DEFAULT_MAX_PROMPT_CHARS = 24_000;
export const WORLDBOOK_CHAR_BUDGET = 3600;
export const MAX_ACTIVE_CAST = 5;

export interface ActiveCastResponder {
  kind: 'main' | 'persona' | 'cast' | 'auto';
  id: string;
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

export function pickActiveCast(
  cast: Character[],
  recentMessages: ChatMessage[],
  responder: ActiveCastResponder
): Character[] {
  if (cast.length <= MAX_ACTIVE_CAST) return cast;
  const recentText = recentMessages
    .slice(-12)
    .map((m) => `${m.speakerName || ''}\n${m.content}`)
    .join('\n');
  const scored = cast.map((c, idx) => {
    let score = idx; // 越晚登场的配角基础分越高
    if (responder.kind === 'cast' && responder.id === c.id) score += 10_000;
    else if (c.name && recentText.includes(c.name)) score += 1_000;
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

export function selectBudgetedWorldbookEntries(
  activeEntries: WorldbookEntry[],
  wbBudget: number,
  initialUsed: number,
  hasLoreSection: boolean,
  renderText: (s: string) => string
): WorldbookEntry[] {
  let wbUsed = initialUsed;
  const budgetedEntries: WorldbookEntry[] = [];
  for (const e of activeEntries) {
    const contentLen = renderText(e.content.trim()).length + e.title.length + 12;
    const hasAny = budgetedEntries.length > 0 || hasLoreSection;
    if (hasAny && Number.isFinite(wbBudget) && wbUsed + contentLen > wbBudget) {
      continue;
    }
    budgetedEntries.push(e);
    wbUsed += contentLen;
  }
  return budgetedEntries;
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
