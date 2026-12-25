/**
 * 五段式摘要解析器（从 summarize.ts 拆出，保持单文件 ≤ 500 行）。
 * 纯逻辑、零副作用：兼容 JSON 对象/数组/包装与【标题】、[标题]、Markdown 标题。
 */

import { SECTIONS, type SummarySection } from './shared.ts';

/** JSON 输出时常见的英文键名别名，统一映射到五段式标题 */
const SECTION_ALIASES: Record<string, SummarySection> = {
  role: '角色与人设锚点',
  persona: '角色与人设锚点',
  character: '角色与人设锚点',
  roleanchor: '角色与人设锚点',
  relationship: '关系现状',
  relations: '关系现状',
  events: '关键事件',
  keyevents: '关键事件',
  unresolved: '未解决悬念',
  pending: '未解决悬念',
  cliffhangers: '未解决悬念',
  world: '世界变化',
  worldchanges: '世界变化',
};

/** 标题归一化：去掉 markdown 记号、书名号、标点与空白，方便宽松匹配 */
function normalizeSummaryHeader(raw: string): string {
  return raw
    .replace(/[【】[]《》"'“”*_`#>-]/g, '')
    .replace(/[\s:：,，。.]/g, '')
    .toLowerCase();
}

function sectionKeyOf(raw: string): SummarySection | undefined {
  const key = normalizeSummaryHeader(raw);
  if (!key) return undefined;
  const direct = SECTIONS.find((s) => normalizeSummaryHeader(s) === key);
  if (direct) return direct;
  return SECTION_ALIASES[key];
}

/** 去掉标题/正文行上的 markdown 装饰（加粗、井号、列表符号等） */
function stripSummaryMarkdown(line: string): string {
  return line
    .replace(/\*\*|__/g, '')
    .replace(/`/g, '')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^>\s*/, '')
    .replace(/^\s*\d+[.)]\s*/, '')
    .replace(/^\s*[-*+]\s+/, '')
    .trim();
}

function jsonValueToText(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val)) return val.map(jsonValueToText).filter(Boolean).join('\n');
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    for (const key of ['content', 'text', 'value', 'body', 'summary', '内容', '正文']) {
      if (typeof obj[key] === 'string') return (obj[key] as string).trim();
    }
  }
  return '';
}

/** 文本五段式解析：兼容【标题】、[标题]、Markdown 加粗/井号标题 */
export function parseTextSections(raw: string, depth: number): string[] {
  if (depth > 2) return [];
  const cleaned = raw
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/```$/, '')
    .replace(/\[([^\]\n]{1,10})\]/g, '【$1】')
    .trim();
  const parts: string[] = [];
  let current: SummarySection | null = null;
  const buf: string[] = [];
  const flush = () => {
    if (!current) return;
    const text = buf.join('\n').trim();
    if (text) parts.push(`【${current}】\n${text}`);
    buf.length = 0;
  };
  for (const line of cleaned.split(/\r?\n/)) {
    const heading = stripSummaryMarkdown(line);
    const m = heading.match(/^\s*【\s*([^】]{1,12})\s*】\s*[:：]?\s*(.*)$/);
    const plain = heading.match(/^\s*([^\s【】]{2,10})\s*[:：]\s*(.*)$/);
    const bare = sectionKeyOf(heading);
    const hit =
      (m ? sectionKeyOf(m[1]) : undefined) ??
      (plain ? sectionKeyOf(plain[1]) : undefined) ??
      (bare && heading.length <= 12 ? bare : undefined);
    if (hit) {
      flush();
      current = hit;
      const inline = m?.[2] ?? plain?.[2] ?? '';
      if (inline.trim()) buf.push(inline.trim());
    } else if (current) {
      buf.push(stripSummaryMarkdown(line));
    }
  }
  flush();
  return parts;
}

/** JSON 五段式解析：兼容顶层对象、数组、{summary:{...}} 包装 */
export function sectionsFromJson(raw: string, depth: number): string[] | null {
  if (depth > 2) return null;
  const trimmed = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/, '')
    .trim();
  if (!/^[{[]/.test(trimmed)) return null;
  let data: unknown;
  try {
    data = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const bucket = new Map<SummarySection, string[]>();
  const fallbackTexts: string[] = [];
  const walk = (node: unknown, level: number): void => {
    if (level > 4 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item) => walk(item, level + 1));
      return;
    }
    const obj = node as Record<string, unknown>;
    const titleValue = obj.title ?? obj.heading ?? obj.section ?? obj.name;
    if (typeof titleValue === 'string') {
      const section = sectionKeyOf(titleValue);
      if (section) {
        for (const key of ['content', 'text', 'body', 'value', '内容']) {
          const text = jsonValueToText(obj[key]);
          if (text) {
            bucket.set(section, [...(bucket.get(section) ?? []), text]);
            break;
          }
        }
        return;
      }
    }
    for (const [key, val] of Object.entries(obj)) {
      const section = sectionKeyOf(key);
      if (section) {
        const text = jsonValueToText(val);
        if (text) bucket.set(section, [...(bucket.get(section) ?? []), text]);
        continue;
      }
      if (/^(summary|result|data|sections|content|摘要)$/i.test(key)) {
        if (typeof val === 'string') fallbackTexts.push(val);
        else walk(val, level + 1);
      }
    }
  };
  walk(data, 0);

  const toParts = () =>
    SECTIONS.filter((s) => bucket.has(s)).map((s) => `【${s}】\n${bucket.get(s)!.join('\n')}`);

  if (bucket.size >= 3) return toParts();
  for (const text of fallbackTexts) {
    const parsed = parseTextSections(text, depth + 1);
    if (parsed.length > bucket.size) return parsed;
  }
  return bucket.size > 0 ? toParts() : null;
}
