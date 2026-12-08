/**
 * 续写去重：模型在被要求「接着写」时，经常把已经写过的 prefix 复述一遍，
 * 导致最终正文出现「……动作还是听到你的安抚，小男孩……动作还是带着点笨拙」这种重复。
 *
 * 这里做保守兜底：只有当生成内容与 prefix 有明显的大段重叠时才剥掉重复部分，
 * 重叠不足就原样返回，避免误伤正常的连贯续写。
 */

/** 判定为「复述」的最小重合字数：太短会误伤（比如都以「林夏」开头） */
const MIN_OVERLAP = 12;

export function dedupeContinuation(prefix: string, generated: string): string {
  if (!prefix || !generated) return generated;
  const p = prefix.trimEnd();
  const g = generated.trimStart();
  if (!p || !g) return generated;

  // 情况1：模型从 prefix 开头复述（最常见）——公共前缀足够长就剥掉
  let common = 0;
  const max = Math.min(p.length, g.length);
  while (common < max && p[common] === g[common]) common++;
  if (common >= MIN_OVERLAP && common >= Math.min(p.length, 40)) {
    return g.slice(common).trimStart();
  }

  // 情况2：模型复述了 prefix 的尾部若干句（断点附近的复述）。
  // 从 prefix 尾部回退，找最长的一段 s 使 generated 以 s 开头。
  // 例如 prefix 结尾「……她转过身，对旅人轻声开口」，generated 以「她转过身，对旅人轻声开口」开头。
  const scanLen = Math.min(40, p.length);
  for (let len = scanLen; len >= MIN_OVERLAP; len--) {
    const tail = p.slice(p.length - len);
    if (g.startsWith(tail)) {
      return g.slice(len).trimStart();
    }
  }

  return generated;
}
