/**
 * sessionMemory 拆分后的共享叶子工具。
 *
 * 这里只放无状态、无外部依赖的纯文本函数（段落定位、裁剪、相似度等），
 * 目的是让 budget / dedupe / summarize / worldMemory 之间保持单向依赖，
 * 不产生循环引用。行为与原 sessionMemory.ts 完全一致。
 */

/** 摘要五段式的规范顺序 */
export const SECTIONS = ['角色与人设锚点', '关系现状', '关键事件', '未解决悬念', '世界变化'] as const;
export type SummarySection = (typeof SECTIONS)[number];

export function partTitle(part: string): string {
  return part.match(/^【([^】]+)】/)?.[1] ?? '';
}

export function partBody(part: string): string {
  const at = part.indexOf('\n');
  return (at >= 0 ? part.slice(at + 1) : '').trim();
}

/** 把一段正文裁到 cap 以内，尽量切在换行或句号上，绝不劈开半句话 */
export function clipSentence(text: string, cap: number): string {
  const body = text.trim();
  if (body.length <= cap) return body;
  const head = body.slice(0, Math.max(0, cap - 1));
  const floor = cap * 0.4;
  const newlineCut = Math.max(head.lastIndexOf('\n\n'), head.lastIndexOf('\n'));
  const sentenceCut = Math.max(
    head.lastIndexOf('。'),
    head.lastIndexOf('！'),
    head.lastIndexOf('？')
  );
  let kept = head;
  if (newlineCut > floor) kept = head.slice(0, newlineCut);
  else if (sentenceCut > floor) kept = head.slice(0, sentenceCut + 1);
  const out = kept.trimEnd() || head.trimEnd();
  return `${out}…`;
}

export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function normalizeFactLine(line: string): string {
  return line.replace(/[\s，。；：、！？「」『』（）()【】[\]-]+/g, '').toLowerCase();
}

/** 抽取摘要里某个【段落】的正文（到下一个【…】标题或文末为止） */
export function extractSectionBody(content: string, title: string): string {
  const re = new RegExp(`【${title}】\\s*([\\s\\S]*?)(?=\\n【|$)`);
  const m = re.exec(content);
  return m?.[1]?.trim() || '';
}

/** 字符二元组 Dice 相似度：模型换词改写后仍能认出「同一件事」 */
export function sentenceSimilarity(rawA: string, rawB: string): number {
  const a = rawA.trim();
  const b = rawB.trim();
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = (s: string) => {
    const set = new Set<string>();
    for (let i = 0; i + 1 < s.length; i += 1) set.add(s.slice(i, i + 2));
    return set;
  };
  const ga = grams(a);
  const gb = grams(b);
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit += 1;
  return (2 * hit) / (ga.size + gb.size);
}

/** 段内去重：模型偶尔把同一个意思换词写两遍，保留先出现的那句 */
export function dedupeSectionLines(body: string): string {
  const kept: string[] = [];
  const keptNorm: string[] = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const norm = normalizeFactLine(line);
    if (norm && keptNorm.some((k) => sentenceSimilarity(k, norm) >= 0.85)) continue;
    kept.push(line);
    if (norm) keptNorm.push(norm);
  }
  return kept.join('\n');
}
