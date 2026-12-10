import type { OpenAIMessage } from '../types/index.ts';
import { buildWeightedQueryTokens, scoreBm25, tokenize } from './bm25.ts';

/**
 * 纯前端轻量 RAG 历史记忆检索（BM25 + 中英文双字/词组 N-gram + 轻量同义词扩展）
 *
 * 无需外部 Embedding 接口或向量库，零延迟在本地运行：
 * 当对话长度超过上下文窗口时，从被裁剪掉的早期消息中按语义相似度捞回最相关的 Top-K 片段，
 * 避免“很久以前提过的细节/物品/约定”被长期摘要漏掉。
 *
 * 分词与打分实现已抽到 `bm25.ts`，与内置手册检索共用同一套算法。
 */

export interface RagSnippet {
  index: number;
  role: string;
  content: string;
  score: number;
}

export function retrieveRelevantHistory(
  omittedMessages: OpenAIMessage[],
  queryMessages: OpenAIMessage[],
  topK = 3
): RagSnippet[] {
  if (omittedMessages.length === 0 || queryMessages.length === 0 || topK <= 0) {
    return [];
  }

  const queryText = queryMessages
    .slice(-3)
    .map((m) => m.content)
    .join('\n');
  const queryWeights = buildWeightedQueryTokens(queryText);
  if (queryWeights.size === 0) return [];

  // 过滤掉太短的寒暄或 system 提示
  const docs = omittedMessages
    .map((m, index) => ({
      index,
      role: m.role,
      content: m.content,
      tokens: tokenize(m.content),
    }))
    .filter((d) => d.tokens.length >= 4 && d.role !== 'system');

  if (docs.length === 0) return [];

  const scores = scoreBm25(docs, queryWeights);
  const scored: RagSnippet[] = [];
  docs.forEach((doc, i) => {
    const score = scores[i];
    if (score > 0.35) {
      scored.push({
        index: doc.index,
        role: doc.role,
        content: doc.content.length > 260 ? `${doc.content.slice(0, 260)}…` : doc.content,
        score,
      });
    }
  });

  scored.sort((a, bScore) => bScore.score - a.score);
  // 按原始时间顺序输出 Top-K，模型读起来更连贯
  return scored.slice(0, topK).sort((a, bIdx) => a.index - bIdx.index);
}
