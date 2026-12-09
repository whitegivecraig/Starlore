import type { OpenAIMessage } from '../types';

/**
 * 纯前端轻量 RAG 历史记忆检索（BM25 + 中英文双字/词组 N-gram + 轻量同义词扩展）
 *
 * 无需外部 Embedding 接口或向量库，零延迟在本地运行：
 * 当对话长度超过上下文窗口时，从被裁剪掉的早期消息中按语义相似度捞回最相关的 Top-K 片段，
 * 避免“很久以前提过的细节/物品/约定”被长期摘要漏掉。
 */

/** 剧场高频概念同义词群（轻量零依赖，扩展词权重低于原词） */
const SYNONYM_GROUPS: string[][] = [
  ['钥匙', '开锁', '门禁', '通行证', '凭证'],
  ['约定', '承诺', '誓言', '拉钩', '保证', '约好'],
  ['秘密', '真相', '隐情', '线索', '内幕', '暗号'],
  ['钱', '金币', '银币', '报酬', '赏金', '薪水', '盘缠'],
  ['武器', '长剑', '短刀', '匕首', '手枪', '佩剑'],
  ['受伤', '流血', '伤口', '疼痛', '淤青', '包扎'],
  ['喜欢', '心动', '倾心', '爱慕', '好感', '在意'],
  ['生气', '愤怒', '发火', '恼火', '冷笑', '翻脸'],
  ['害怕', '恐惧', '紧张', '发抖', '担心', '慌张'],
  ['酒馆', '客栈', '酒吧', '茶馆', '旅店'],
  ['书信', '信件', '纸条', '密信', '日记', '留言'],
  ['礼物', '信物', '纪念品', '戒指', '项链', '手环'],
  ['背叛', '欺骗', '谎言', '出卖', '隐瞒'],
  ['逃跑', '撤退', '离开', '躲藏', '潜逃'],
];

const SYNONYM_INDEX: Map<string, string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const group of SYNONYM_GROUPS) {
    for (const word of group) {
      const others = group.filter((w) => w !== word);
      const existing = map.get(word);
      map.set(word, existing ? Array.from(new Set([...existing, ...others])) : others);
    }
  }
  return map;
})();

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
    if (/^[a-z0-9]+$/.test(part)) {
      if (part.length >= 2) tokens.push(part);
      continue;
    }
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

/** 为查询词补充轻量同义词 token（权重 0.45，保证精确命中始终排在前面） */
function buildWeightedQueryTokens(queryText: string): Map<string, number> {
  const weights = new Map<string, number>();
  for (const t of tokenize(queryText)) {
    weights.set(t, 1.0);
  }
  const lower = queryText.toLowerCase();
  for (const [word, synonyms] of SYNONYM_INDEX) {
    if (lower.includes(word)) {
      for (const syn of synonyms) {
        for (const st of tokenize(syn)) {
          if (!weights.has(st)) {
            weights.set(st, 0.45);
          }
        }
      }
    }
  }
  return weights;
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
    for (const [qt, weight] of queryWeights) {
      const tf = tfMap.get(qt) ?? 0;
      if (tf === 0) continue;
      const docFreq = df.get(qt) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const denom = tf + k1 * (1 - b + (b * doc.tokens.length) / avgLen);
      score += weight * idf * ((tf * (k1 + 1)) / denom);
    }

    if (score > 0.35) {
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
