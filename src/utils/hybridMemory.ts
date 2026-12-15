import type { ApiConfig, ChatMessage, OpenAIMessage, SessionSummary } from '../types/index.ts';
import {
  getWebSessionEmbeddings,
  makeEmbeddingKey,
  putWebSessionEmbeddings,
} from './embeddingCache.ts';
import type { RagSnippet } from './ragMemory.ts';
import { normalizeRelayBaseUrl } from './llmModels.ts';
import { nativeFetch } from './nativeHttp.ts';
import { retrieveRelevantHistoryAsync } from './workerBridge.ts';

interface TauriInternals {
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface MemorySearchHit {
  msgIndex: number;
  msgId: string;
  role: string;
  content: string;
  score: number;
  /** 'message' | 'summary'，Schema v2 起返回；旧库/旧版本可能缺省 */
  docType?: 'message' | 'summary';
}

interface MemoryEmbeddingRow {
  msgIndex: number;
  msgId: string;
  role: string;
  content: string;
  embedding: number[];
}

export interface MemoryDbStats {
  indexedCount: number;
  embeddedCount: number;
  dbSizeBytes: number;
}

const indexedSessionCache = new Map<string, { len: number; anchorId: string; lastId: string; lastLen: number }>();
const webEmbeddingCache = new Map<string, number[]>();
/** 摘要索引签名：内容或条数变化才重新写索引，避免每轮清表 */
const summaryIndexCache = new Map<string, string>();

function getTauriInvoke(): TauriInternals['invoke'] | null {
  if (typeof window === 'undefined') return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals })
    .__TAURI_INTERNALS__;
  return typeof internals?.invoke === 'function' ? internals.invoke : null;
}

export function isNativeMemoryDbAvailable(): boolean {
  return getTauriInvoke() !== null;
}

export async function getMemoryDbStats(sessionId: string): Promise<MemoryDbStats | null> {
  const invoke = getTauriInvoke();
  if (!invoke || !sessionId) return null;
  try {
    return await invoke<MemoryDbStats>('memory_stats', { sessionId });
  } catch {
    return null;
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export async function fetchEmbeddings(params: {
  baseUrl: string;
  apiKey?: string;
  model: string;
  inputs: string[];
}): Promise<number[][] | null> {
  const base = normalizeRelayBaseUrl(params.baseUrl);
  const model = params.model.trim();
  if (!base || !model || params.inputs.length === 0) return null;

  const endpoint = base.endsWith('/embeddings') ? base : `${base}/embeddings`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 8000);
  try {
    const res = await nativeFetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, input: params.inputs }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      data?: Array<{ index?: number; embedding?: number[] }>;
    };
    if (!Array.isArray(data.data)) return null;
    const sorted = [...data.data].sort((x, y) => (x.index ?? 0) - (y.index ?? 0));
    const vecs = sorted.map((d) => (Array.isArray(d.embedding) ? d.embedding : []));
    return vecs.length === params.inputs.length ? vecs : null;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function snippetPreview(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= 220 ? clean : `${clean.slice(0, 220)}…`;
}

/**
 * 混合历史记忆召回：
 * 1. Tauri 端：增量写入 SQLite FTS5（memory.db）并用中文双字倒排索引毫秒级检索；
 * 2. Web 端：沿用纯前端 BM25 检索；
 * 3. 若用户配置了可选 Embedding 模型，则对候选与近期历史做向量语义重排/补充召回。
 */
export async function retrieveHybridHistory(params: {
  sessionId: string;
  allMessages: ChatMessage[];
  omittedCount: number;
  queryMessages: OpenAIMessage[];
  apiConfig: ApiConfig;
  topK?: number;
  /** 本存档的长期摘要：Schema v2 起一并进 FTS5 索引，折叠归档后的内容也能被召回 */
  summaries?: SessionSummary[];
}): Promise<RagSnippet[]> {
  const { sessionId, allMessages, omittedCount, queryMessages, apiConfig } = params;
  const topK = params.topK ?? apiConfig.ragTopK ?? 3;
  if (omittedCount <= 0 || topK <= 0 || apiConfig.enableRag === false) return [];

  const queryText = queryMessages
    .slice(-3)
    .map((m) => m.content)
    .join('\n')
    .trim();
  if (!queryText) return [];

  const invoke = getTauriInvoke();
  let candidates: Array<{ msgIndex: number; role: 'user' | 'assistant'; content: string; score: number }> = [];
  const summarySnippets: RagSnippet[] = [];

  if (invoke && sessionId) {
    try {
      const prev = indexedSessionCache.get(sessionId);
      const lastMsg = allMessages[allMessages.length - 1];
      const currLastId = lastMsg?.id ?? '';
      const currLastLen = lastMsg?.content.length ?? 0;
      const canAppendDelta =
        !!prev &&
        prev.len > 0 &&
        allMessages.length > prev.len &&
        allMessages[prev.len - 1]?.id === prev.anchorId &&
        allMessages[prev.len - 1]?.content.length === prev.lastLen;
      const unchanged =
        !!prev &&
        prev.len === allMessages.length &&
        prev.anchorId === currLastId &&
        prev.lastLen === currLastLen;
      if (!unchanged) {
        const start = canAppendDelta ? prev.len : 0;
        const delta = allMessages.slice(start).map((m, idx) => ({
          msgIndex: start + idx,
          msgId: m.id,
          role: m.role,
          content: m.content,
        }));
        await invoke<number>('memory_index_session', {
          sessionId,
          messages: delta,
        });
        indexedSessionCache.set(sessionId, {
          len: allMessages.length,
          anchorId: currLastId,
          lastId: currLastId,
          lastLen: currLastLen,
        });
      }

      // 摘要索引：按「摘要集合签名」判断是否需要重写，避免每轮都清表重建
      const scoped = (params.summaries ?? [])
        .filter((s) => s.sessionId === sessionId)
        .slice(-20);
      const signature = scoped.map((s) => `${s.id}:${s.content.length}`).join('|');
      if (summaryIndexCache.get(sessionId) !== signature && (scoped.length > 0 || summaryIndexCache.has(sessionId))) {
        await invoke<number>('memory_index_summaries', {
          sessionId,
          summaries: scoped.map((s) => ({
            summaryId: s.id,
            content: s.content,
            createdAt: s.createdAt,
          })),
        });
        summaryIndexCache.set(sessionId, signature);
      }

      const hits = await invoke<MemorySearchHit[]>('memory_search_fts', {
        sessionId,
        query: queryText,
        maxMsgIndex: omittedCount,
        limit: topK * 4,
        // 摘要与消息同表同索引，只差 doc_type；是否召回摘要由调用参数决定
        includeSummaries: (params.summaries ?? []).length > 0,
      });

      // 摘要命中单独收集：它们没有消息下标，不能参与 msgIndex 映射与向量重排
      for (const h of hits) {
        if (h.docType === 'summary') {
          summarySnippets.push({
            index: -1,
            role: 'assistant',
            content: `【长期摘要】${snippetPreview(h.content)}`,
            score: h.score,
          });
        }
      }

      candidates = hits
        .filter((h) => h.docType !== 'summary')
        .map((h) => ({
          msgIndex: h.msgIndex,
          role: h.role === 'user' ? ('user' as const) : ('assistant' as const),
          content: h.content,
          score: h.score,
        }));
    } catch {
      candidates = [];
    }
  }

  if (candidates.length === 0) {
    const omittedOpenAI: OpenAIMessage[] = allMessages
      .slice(0, omittedCount)
      .map((m) => ({ role: m.role, content: m.content }));
    // BM25 重计算移到独立 Web Worker，避免超长存档在主线程卡顿（Node/受限环境自动回退同步）
    const bm25Hits = await retrieveRelevantHistoryAsync(omittedOpenAI, queryMessages, topK * 3);
    candidates = bm25Hits.map((h) => ({
      msgIndex: h.index,
      role: h.role === 'user' ? ('user' as const) : ('assistant' as const),
      content: allMessages[h.index]?.content ?? h.content,
      score: h.score,
    }));
  }

  // 可选 Embedding 语义重排 + 跨同义词召回
  const embModel = apiConfig.embeddingModel?.trim();
  const embBase = (apiConfig.embeddingBaseUrl?.trim() || apiConfig.baseUrl || '').trim();
  if (embModel && embBase) {
    const embKey = apiConfig.embeddingApiKey?.trim() || apiConfig.apiKey;
    const queryVecs = await fetchEmbeddings({
      baseUrl: embBase,
      apiKey: embKey,
      model: embModel,
      inputs: [queryText.slice(0, 1200)],
    });
    const queryVec = queryVecs?.[0];
    if (queryVec && queryVec.length > 0) {
      const vecMap = new Map<number, number[]>();

      if (invoke && sessionId) {
        try {
          const cached = await invoke<MemoryEmbeddingRow[]>('memory_get_embeddings', {
            sessionId,
            maxMsgIndex: omittedCount,
            limit: 120,
          });
          for (const row of cached) {
            vecMap.set(row.msgIndex, row.embedding);
            if (!candidates.some((c) => c.msgIndex === row.msgIndex)) {
              candidates.push({
                msgIndex: row.msgIndex,
                role: row.role === 'user' ? 'user' : 'assistant',
                content: row.content,
                score: 0,
              });
            }
          }
        } catch {
          /* ignore */
        }
      } else if (sessionId) {
        try {
          const cached = await getWebSessionEmbeddings(sessionId, embModel, omittedCount, 160);
          for (const row of cached) {
            vecMap.set(row.msgIndex, row.embedding);
            webEmbeddingCache.set(makeEmbeddingKey(sessionId, embModel, row.msgIndex), row.embedding);
            if (!candidates.some((c) => c.msgIndex === row.msgIndex)) {
              const msg = allMessages[row.msgIndex];
              if (msg) {
                candidates.push({
                  msgIndex: row.msgIndex,
                  role: msg.role === 'user' ? 'user' : 'assistant',
                  content: msg.content,
                  score: 0,
                });
              }
            }
          }
        } catch {
          /* ignore */
        }
      }

      // 为尚未缓存向量的候选/最新被裁剪消息补算向量（单次最多 12 条，防止卡顿）
      const recentOmittedStart = Math.max(0, omittedCount - 8);
      for (let idx = recentOmittedStart; idx < omittedCount; idx += 1) {
        if (!candidates.some((c) => c.msgIndex === idx)) {
          const msg = allMessages[idx];
          if (msg && msg.content.trim().length > 8) {
            candidates.push({
              msgIndex: idx,
              role: msg.role === 'user' ? ('user' as const) : ('assistant' as const),
              content: msg.content,
              score: 0,
            });
          }
        }
      }

      const missing = candidates
        .filter((c) => {
          if (vecMap.has(c.msgIndex)) return false;
          const webKey = makeEmbeddingKey(sessionId, embModel, c.msgIndex);
          const cached = webEmbeddingCache.get(webKey);
          if (cached) {
            vecMap.set(c.msgIndex, cached);
            return false;
          }
          return c.content.trim().length > 0;
        })
        .slice(0, 12);

      if (missing.length > 0) {
        const vecs = await fetchEmbeddings({
          baseUrl: embBase,
          apiKey: embKey,
          model: embModel,
          inputs: missing.map((m) => m.content.slice(0, 800)),
        });
        if (vecs) {
          const toPut: Array<{ msgIndex: number; embedding: number[] }> = [];
          missing.forEach((m, i) => {
            const v = vecs[i];
            if (v && v.length > 0) {
              vecMap.set(m.msgIndex, v);
              webEmbeddingCache.set(makeEmbeddingKey(sessionId, embModel, m.msgIndex), v);
              toPut.push({ msgIndex: m.msgIndex, embedding: v });
            }
          });
          if (invoke && sessionId && toPut.length > 0) {
            void invoke('memory_put_embeddings', { sessionId, items: toPut });
          } else if (sessionId && toPut.length > 0) {
            void putWebSessionEmbeddings(sessionId, embModel, toPut);
          }
        }
      }

      // 归一化并融合词法得分 + 语义余弦相似度
      const maxLex = Math.max(1e-6, ...candidates.map((c) => c.score));
      candidates = candidates.map((c) => {
        const vec = vecMap.get(c.msgIndex);
        const sem = vec ? Math.max(0, cosineSimilarity(queryVec, vec)) : 0;
        const lexNorm = c.score > 0 ? c.score / maxLex : 0;
        return {
          ...c,
          score: lexNorm * 0.35 + sem * 0.65,
        };
      });
    }
  }

  const messageSnippets: RagSnippet[] = candidates
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .sort((a, b) => a.msgIndex - b.msgIndex)
    .map((c) => ({
      index: c.msgIndex,
      role: c.role,
      content: snippetPreview(c.content),
      score: c.score,
    }));

  // 摘要条目统一置顶（index=-1），并在提示词里以「长期摘要」标记区分
  const seenSummary = new Set<string>();
  const uniqueSummaries = summarySnippets.filter((s) => {
    if (seenSummary.has(s.content)) return false;
    seenSummary.add(s.content);
    return true;
  });

  return [...uniqueSummaries, ...messageSnippets];
}
