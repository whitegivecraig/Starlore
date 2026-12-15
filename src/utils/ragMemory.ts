import type { OpenAIMessage, SessionSummary } from '../types/index.ts';
import { buildWeightedQueryTokens, scoreBm25, tokenize } from './bm25.ts';

/**
 * 纯前端轻量 RAG 历史记忆检索（BM25 + 中英文双字/词组 N-gram + 轻量同义词扩展）。
 * 分词与打分实现已抽到 `bm25.ts`，与内置手册检索共用同一套算法。
 *
 * P4 可选第 4 参 opts：extraQueryTerms 是事实账本别名扩展出的额外检索词；
 * archivedSummaries 是更早封存、不在常驻区的往期幕志，一并参与 BM25 打分，
 * 命中后以「【往期幕志】」前缀返回（index 负数占位，单条放宽到 280 字）。
 */

export interface RagSnippet {
  index: number;
  role: string;
  content: string;
  score: number;
  /** true 表示往期幕志条目（index 为负数占位，content 已带【往期幕志】前缀） */
  archived?: boolean;
}

export interface RetrieveRelevantHistoryOptions {
  extraQueryTerms?: string;
  archivedSummaries?: readonly SessionSummary[];
}

interface RagDoc {
  index: number;
  role: string;
  content: string;
  tokens: string[];
  archived: boolean;
}

export function retrieveRelevantHistory(
  omittedMessages: OpenAIMessage[],
  queryMessages: OpenAIMessage[],
  topK = 3,
  opts: RetrieveRelevantHistoryOptions = {}
): RagSnippet[] {
  const archived = opts.archivedSummaries ?? [];
  if (queryMessages.length === 0 || topK <= 0) return [];
  if (omittedMessages.length === 0 && archived.length === 0) return [];

  const queryText = `${queryMessages.slice(-3).map((m) => m.content).join('\n')}\n${opts.extraQueryTerms ?? ''}`;
  const queryWeights = buildWeightedQueryTokens(queryText);
  if (queryWeights.size === 0) return [];

  // 太短的寒暄或 system 提示不进文档集；往期幕志作为独立文档参与同一轮 BM25 打分
  const docs: RagDoc[] = omittedMessages
    .map((m, index) => ({
      index,
      role: m.role,
      content: m.content,
      tokens: tokenize(m.content),
      archived: false,
    }))
    .filter((d) => d.tokens.length >= 4 && d.role !== 'system');

  archived.forEach((summary, i) => {
    const tokens = tokenize(summary.content);
    if (tokens.length >= 4) {
      docs.push({ index: -1 - i, role: 'assistant', content: summary.content, tokens, archived: true });
    }
  });
  if (docs.length === 0) return [];

  const scores = scoreBm25(docs, queryWeights);
  const scored: RagSnippet[] = [];
  docs.forEach((doc, i) => {
    const score = scores[i];
    if (score > 0.35) {
      const limit = doc.archived ? 280 : 260;
      const body = doc.content.length > limit ? `${doc.content.slice(0, limit)}…` : doc.content;
      scored.push({
        index: doc.index,
        role: doc.role,
        content: doc.archived ? `【往期幕志】${body}` : body,
        score,
        ...(doc.archived ? { archived: true } : {}),
      });
    }
  });

  scored.sort((a, bScore) => bScore.score - a.score);
  // 按原始时间顺序输出 Top-K，模型读起来更连贯
  return scored.slice(0, topK).sort((a, bIdx) => a.index - bIdx.index);
}
