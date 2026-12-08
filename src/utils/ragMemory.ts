import type { OpenAIMessage } from '../types';

/**
 * 纯前端轻量 RAG 历史记忆检索（BM25 + 中英文双字/词组 N-gram）
 *
 * 无需外部 Embedding 接口或向量库，零延迟在本地运行：
 * 当对话长度超过上下文窗口时，从被裁剪掉的早期消息中按语义相似度捞回最相关的 Top-K 片段，
 * 避免“很久以前提过的细节/物品/约定”被长期摘要漏掉。
 */

function tokenize(text: string): string[] {
  const clean = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!clean) return [];

  const tokens: string[] = [];
  const parts = clean.split(/\s+/);
  for (const part of parts) {
    if (!part) continue;
    // 英文/数字词直接保留
    if (/^[a-z0-9]+$/.test(part)) {
      if (part.length >= 2) tokens.push(part);
      continue;
    }
    // 中文或混合片段：拆单字与双字 bigram（bigram 对中文专有名词/动作匹配极准）
    const chars = Array.from(part);
    for (let i = 0; i < chars.length; i += 1) {
      if (i + 1 < chars.length) {
        tokens.push(chars[i] + chars[i + 1]);
      } else if (chars.length === 1) {
        tokens.push(chars[0]);
      }
    }
  }
  return tokens;
}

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
  const queryTokens = Array.from(new Set(tokenize(queryText)));
  if (queryTokens.length === 0) return [];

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

  const N = docs.length;
  const avgLen = docs.reduce((sum, d) => sum + d.tokens.length, 0) / N || 1;
  const df = new Map<string, number>();
  for (const doc of docs) {
    const uniq = new Set(doc.tokens);
    for (const t of uniq) {
      df.set(t, (df.get(t) ?? 0) + 1);
    }
  }

  const k1 = 1.2;
  const b = 0.75;
  const scored: RagSnippet[] = [];

  for (const doc of docs) {
    const tfMap = new Map<string, number>();
    for (const t of doc.tokens) {
      tfMap.set(t, (tfMap.get(t) ?? 0) + 1);
    }

    let score = 0;
    for (const qt of queryTokens) {
      const tf = tfMap.get(qt) ?? 0;
      if (tf === 0) continue;
      const docFreq = df.get(qt) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const denom = tf + k1 * (1 - b + (b * doc.tokens.length) / avgLen);
      score += idf * ((tf * (k1 + 1)) / denom);
    }

    if (score > 0.4) {
      const snippet =
        doc.content.length > 260 ? `${doc.content.slice(0, 260)}…` : doc.content;
      scored.push({
        index: doc.index,
        role: doc.role,
        content: snippet,
        score,
      });
    }
  }

  scored.sort((a, bScore) => bScore.score - a.score);
  // 按原始时间顺序输出 Top-K，模型读起来更连贯
  return scored.slice(0, topK).sort((a, bIdx) => a.index - bIdx.index);
}
