/**
 * 常见错别字、口语近义词归一化，提升手册与离线指令的模糊召回率。
 */
const QUERY_SYNONYM_MAP: Array<[RegExp, string]> = [
  [/傍路/g, '旁路'],
  [/莫型/g, '模型'],
  [/设制/g, '设置'],
  [/好感渡/g, '好感度'],
  [/旁百/g, '旁白'],
  [/人物卡/g, '角色卡'],
  [/世界观/g, '世界书'],
  [/白底|白天模式|日间模式|亮色/g, '浅色'],
  [/黑底|夜间模式|暗黑模式|暗色/g, '深色'],
  [/语音播报|念出来|读出来|自动读/g, '朗读'],
  [/省钱|省流|降本|账单|少花钱|花钱太快/g, '旁路模型 省流'],
];

export function normalizeFuzzyQuery(raw: string): string {
  let out = raw;
  for (const [re, target] of QUERY_SYNONYM_MAP) {
    out = out.replace(re, target);
  }
  return out;
}

/**
 * 轻量字符级模糊兜底（用于 BM25 零命中时的错字/漏字容错）：
 * 计算查询有效字在目标文本中的命中率与顺序贴合度。
 */
export function fuzzyCharScore(query: string, target: string): number {
  const qChars = Array.from(query.toLowerCase().replace(/[\s，。,.!！?？:：;；"'""'']/g, ''));
  if (qChars.length < 2) return 0;
  const tLower = target.toLowerCase();
  let matched = 0;
  let lastPos = -1;
  let orderedBonus = 0;
  for (const ch of qChars) {
    const pos = tLower.indexOf(ch);
    if (pos !== -1) {
      matched += 1;
      if (pos > lastPos) {
        orderedBonus += 0.25;
        lastPos = pos;
      }
    }
  }
  const coverage = matched / qChars.length;
  if (coverage < 0.5) return 0;
  return coverage * 2 + orderedBonus / qChars.length;
}
