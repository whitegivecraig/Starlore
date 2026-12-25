/**
 * 零依赖中文 BM25 基础件：分词、查询词加权、文档打分。
 *
 * 从 `ragMemory.ts` 抽出，供两处共用：
 * - 历史记忆检索（`ragMemory.ts`）：对被裁剪掉的旧消息打分
 * - 内置使用手册检索（`data/manualKnowledge.ts`）：对知识切片打分
 *
 * 纯函数、无 DOM 依赖，可在 `node --test` 里直接跑。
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

/** BM25 经典参数：k1 控制词频饱和，b 控制文档长度归一化强度 */
export const BM25_K1 = 1.2;
export const BM25_B = 0.75;

/**
 * 中英文混合分词：
 * - 拉丁字母/数字整词保留（长度 ≥ 2）
 * - CJK 等非拉丁文字按「相邻双字」切 bigram，单字成词时保留单字
 */
export function tokenize(text: string): string[] {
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
export function buildWeightedQueryTokens(queryText: string): Map<string, number> {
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

/**
 * 对一组已分词的文档做 BM25 打分。
 * 返回的数组与 `docs` 下标一一对应；调用方自行决定阈值与排序。
 */
export function scoreBm25(
  docs: Array<{ tokens: string[] }>,
  queryWeights: Map<string, number>
): number[] {
  const N = docs.length;
  const Q = queryWeights.size;
  if (N === 0 || Q === 0) return docs.map(() => 0);

  // 只为查询词建立索引与计数，跳过绝大部分非查询词，避免每篇文档分配 Set/Map
  const termIndex = new Map<string, number>();
  const qWeights = new Float64Array(Q);
  let qIdx = 0;
  for (const [term, weight] of queryWeights) {
    termIndex.set(term, qIdx);
    qWeights[qIdx] = weight;
    qIdx += 1;
  }

  const df = new Int32Array(Q);
  const tfBuf = new Int32Array(Q);
  const touched: number[] = [];
  const postDoc: number[] = [];
  const postTerm: number[] = [];
  const postTf: number[] = [];
  let totalLen = 0;

  for (let d = 0; d < N; d += 1) {
    const tokens = docs[d].tokens;
    const len = tokens.length;
    totalLen += len;
    for (let i = 0; i < len; i += 1) {
      const qi = termIndex.get(tokens[i]);
      if (qi === undefined) continue;
      if (tfBuf[qi] === 0) {
        touched.push(qi);
        df[qi] += 1;
      }
      tfBuf[qi] += 1;
    }
    for (let j = 0; j < touched.length; j += 1) {
      const qi = touched[j];
      postDoc.push(d);
      postTerm.push(qi);
      postTf.push(tfBuf[qi]);
      tfBuf[qi] = 0;
    }
    touched.length = 0;
  }

  const avgLen = totalLen / N || 1;
  const k1Plus1 = BM25_K1 + 1;
  const k1Base = BM25_K1 * (1 - BM25_B);
  const k1BOverAvg = (BM25_K1 * BM25_B) / avgLen;

  const weightedIdf = new Float64Array(Q);
  for (let qi = 0; qi < Q; qi += 1) {
    const docFreq = df[qi];
    if (docFreq === 0) continue;
    weightedIdf[qi] = qWeights[qi] * Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
  }

  const scores = new Array<number>(N).fill(0);
  for (let p = 0; p < postDoc.length; p += 1) {
    const d = postDoc[p];
    const qi = postTerm[p];
    const tf = postTf[p];
    const denom = tf + k1Base + k1BOverAvg * docs[d].tokens.length;
    scores[d] += weightedIdf[qi] * ((tf * k1Plus1) / denom);
  }
  return scores;
}
