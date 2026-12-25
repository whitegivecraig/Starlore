/**
 * 增量检索倒排索引（v0.7.0 M1 记忆引擎 3.0）
 *
 * 目标：消除千轮 / 万轮下每次 buildPromptMessages 对全量幕志与事实账本的线性扫描。
 * - 纯内存、零 React / IO 依赖，可被 Node 单测、Worker 与前端共用；
 * - 使用 CJK bigram + ASCII 词项，与 Tauri SQLite FTS5 的分词口径保持一致；
 * - 支持增量 upsert / remove / queryCandidates，按 docId 精确回收旧词项，避免脏 posting。
 */

import type { SessionFact } from '../../types/index.ts';

export interface IndexedDoc {
  id: string;
  text: string;
  msgIndex?: number;
}

export interface RecallCandidate {
  id: string;
  score: number;
}

/** 将文本切分为用于倒排索引的去重词项（CJK bigram + 小写 ASCII 词） */
export function tokenizeForRecallIndex(text: string): string[] {
  const normalized = (text ?? '').toLowerCase();
  if (!normalized.trim()) return [];
  const terms = new Set<string>();

  // ASCII 字母数字词（长度 ≥ 2）
  for (const m of normalized.matchAll(/[a-z0-9_]{2,}/g)) {
    terms.add(m[0]);
  }

  // CJK 连续段生成 bigram（单字段保留单字，避免「刀」「钥」等失配）
  for (const m of normalized.matchAll(/[\u4e00-\u9fff]+/g)) {
    const seg = m[0];
    if (seg.length === 1) {
      terms.add(seg);
      continue;
    }
    for (let i = 0; i < seg.length - 1; i += 1) {
      terms.add(seg.slice(i, i + 2));
    }
  }

  return Array.from(terms);
}

/** 轻量按会话隔离的增量倒排索引 */
export class RecallIndex {
  /** term -> docId set */
  private postings = new Map<string, Set<string>>();
  /** docId -> terms (便于精准更新/删除) */
  private docTerms = new Map<string, string[]>();
  /** docId -> 消息序号（用于分支/时间窗过滤） */
  private docMsgIndex = new Map<string, number>();

  get size(): number {
    return this.docTerms.size;
  }

  /** 增量插入或覆盖一条文档 */
  upsert(doc: IndexedDoc): void {
    if (!doc.id) return;
    if (this.docTerms.has(doc.id)) {
      this.remove(doc.id);
    }
    const terms = tokenizeForRecallIndex(doc.text);
    this.docTerms.set(doc.id, terms);
    if (typeof doc.msgIndex === 'number' && Number.isFinite(doc.msgIndex)) {
      this.docMsgIndex.set(doc.id, doc.msgIndex);
    }
    for (const term of terms) {
      let bucket = this.postings.get(term);
      if (!bucket) {
        bucket = new Set<string>();
        this.postings.set(term, bucket);
      }
      bucket.add(doc.id);
    }
  }

  /** 删除单条文档并清理空 posting 桶 */
  remove(id: string): boolean {
    const prevTerms = this.docTerms.get(id);
    if (!prevTerms) return false;
    for (const term of prevTerms) {
      const bucket = this.postings.get(term);
      if (!bucket) continue;
      bucket.delete(id);
      if (bucket.size === 0) this.postings.delete(term);
    }
    this.docTerms.delete(id);
    this.docMsgIndex.delete(id);
    return true;
  }

  /** 查询命中的候选文档 ID（按词项重合度降序，支持 maxMsgIndex 截断） */
  queryCandidates(
    query: string,
    opts: { limit?: number; maxMsgIndex?: number } = {}
  ): RecallCandidate[] {
    const terms = tokenizeForRecallIndex(query);
    if (terms.length === 0 || this.docTerms.size === 0) return [];
    const scores = new Map<string, number>();
    for (const term of terms) {
      const bucket = this.postings.get(term);
      if (!bucket) continue;
      // 罕见词权重略高（近似 IDF，无需遍历全库）
      const weight = 1 / Math.log2(bucket.size + 2);
      for (const docId of bucket) {
        if (opts.maxMsgIndex !== undefined) {
          const idx = this.docMsgIndex.get(docId);
          if (idx !== undefined && idx > opts.maxMsgIndex) continue;
        }
        scores.set(docId, (scores.get(docId) ?? 0) + weight);
      }
    }
    const ranked = Array.from(scores.entries())
      .map(([id, score]) => ({ id, score }))
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return opts.limit && opts.limit > 0 ? ranked.slice(0, opts.limit) : ranked;
  }

  clear(): void {
    this.postings.clear();
    this.docTerms.clear();
    this.docMsgIndex.clear();
  }
}

/** 从事实账本快速构建索引（subject + aliases + statement），避免每轮线性扫描 */
export function buildFactRecallIndex(facts: readonly SessionFact[]): RecallIndex {
  const index = new RecallIndex();
  for (const fact of facts) {
    if (!fact || !fact.id) continue;
    const text = [fact.subject, ...(fact.aliases ?? []), fact.statement].filter(Boolean).join(' ');
    index.upsert({ id: fact.id, text, msgIndex: fact.lastMsgIndex });
  }
  return index;
}

/** 基于倒排索引召回与问句最相关的事实 ID（用于替代全表遍历） */
export function matchFactsWithIndex(
  index: RecallIndex,
  query: string,
  limit = 6,
  maxMsgIndex?: number
): RecallCandidate[] {
  return index.queryCandidates(query, { limit, maxMsgIndex });
}
