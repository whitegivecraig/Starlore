import type {
  ApiConfig,
  ChatMessage,
  ChatSession,
  Character,
  OpenAIMessage,
  SessionSummary,
  Worldbook,
} from '../types/index.ts';
import { requestTaskChatCompletion } from './sidecarClient.ts';
import type { requestChatCompletion } from './llmClient.ts';
import { stripNpcMarkers } from './npcCast.ts';
import { stripPlotProgress } from './plotPlan.ts';
import { stripSpeakerMarker } from './speakerMarker.ts';

/**
 * 长剧情的长期记忆
 *
 * - 本存档摘要：从上次总结水位之后的新剧情生成，注入当前存档避免人设漂移。
 * - 世界观共享记忆：同一本世界书下的其他存档摘要，可选择互相注入。
 */

const DIALOGUE_CHAR_BUDGET = 9000;
/** 单条消息进摘要提示词的字数上限，超出只取开头（避免一条长文吃光整批预算） */
const MESSAGE_CHAR_LIMIT = 500;
const SUMMARY_CHAR_LIMIT = 3000;
/** 用户可调的摘要字数上限：太小记不住细节，太大每次生成都要多带 Token */
export const SUMMARY_CHAR_LIMIT_MIN = 1200;
export const SUMMARY_CHAR_LIMIT_MAX = 6000;

/** 把用户设置的字数上限收敛到合法区间（缺省或脏数据一律回落到 3000） */
export function resolveSummaryCharLimit(value?: number | null): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return SUMMARY_CHAR_LIMIT;
  }
  return Math.min(SUMMARY_CHAR_LIMIT_MAX, Math.max(SUMMARY_CHAR_LIMIT_MIN, Math.round(value)));
}
const SHARED_SUMMARY_LIMIT = 900;
const SHARED_TOTAL_BUDGET = 2600;
const SHARED_MAX_SESSIONS = 4;
/** 摘要请求的输出预算：旧摘要要整段保留，预算必须随它一起长 */
const SUMMARY_MIN_TOKENS = 2600;
/** 多数兼容接口（GLM / Qwen 等）单次输出上限在 4096，超过会直接 400 */
const SUMMARY_MAX_TOKENS = 4096;

/**
 * 计算本次总结的 max_tokens。
 * 固定 1400 时，第二轮起「旧摘要 + 新剧情」必然写不完，输出会被 length 掐断；
 * 这里按摘要字数上限与旧摘要长度给足空间，并留出重试扩容的余量。
 */
export function summaryTokenBudget(
  previousSummary?: string | null,
  charLimit = SUMMARY_CHAR_LIMIT
): number {
  const limit = resolveSummaryCharLimit(charLimit);
  const prevChars = previousSummary?.length ?? 0;
  // 中文在不同分词器下约 1~1.7 字/token，按 1 字 ≈ 1 token 留足，避免写到一半被掐断
  const needed = Math.ceil(limit * 1.1) + Math.ceil(prevChars * 0.25);
  return Math.min(SUMMARY_MAX_TOKENS, Math.max(SUMMARY_MIN_TOKENS, needed));
}

/**
 * 按行边界裁剪摘要，避免 slice 把句子/标题劈成两半。
 * 硬切最常丢掉的正是最后一段【世界变化】，这里至少保证切在完整的一行之后。
 */
export function clipSummaryText(text: string, limit = SUMMARY_CHAR_LIMIT): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  const head = trimmed.slice(0, Math.max(0, limit - 1));
  const floor = limit * 0.5;
  const newlineCut = Math.max(head.lastIndexOf('\n\n'), head.lastIndexOf('\n'));
  const sentenceCut = Math.max(
    head.lastIndexOf('。'),
    head.lastIndexOf('！'),
    head.lastIndexOf('？')
  );
  let kept: string;
  if (newlineCut > floor) kept = head.slice(0, newlineCut);
  // 没有换行可退时退到句号边界，别把一句话劈开
  else if (sentenceCut > floor) kept = head.slice(0, sentenceCut + 1);
  else kept = head;
  const body = kept.trimEnd() || head.trimEnd();
  return `${body}…`;
}

/** 去掉末尾没写完的半句话（模型被 length 截断时最后一行往往只有半截） */
function trimTrailingFragment(text: string): string {
  const trimmed = text.trimEnd();
  if (!trimmed) return '';
  if (/[。！？…”』」）)\n]$/.test(trimmed)) return trimmed;
  const idx = Math.max(
    trimmed.lastIndexOf('。'),
    trimmed.lastIndexOf('！'),
    trimmed.lastIndexOf('？'),
    trimmed.lastIndexOf('…'),
    trimmed.lastIndexOf('\n')
  );
  return idx >= 0 ? trimmed.slice(0, idx + 1) : '';
}

/** 被截断时丢掉残缺的末段，而不是把半句话写进长期记忆 */
function dropIncompleteTail(parts: string[]): string[] {
  if (parts.length === 0) return parts;
  const last = parts[parts.length - 1];
  const newlineAt = last.lastIndexOf('\n');
  const head = newlineAt >= 0 ? last.slice(0, newlineAt + 1) : '';
  const body = trimTrailingFragment(last.slice(newlineAt + 1));
  if (!body.trim()) return parts.slice(0, -1);
  return [...parts.slice(0, -1), `${head}${body}`];
}

function partTitle(part: string): string {
  return part.match(/^【([^】]+)】/)?.[1] ?? '';
}

function partBody(part: string): string {
  const at = part.indexOf('\n');
  return (at >= 0 ? part.slice(at + 1) : '').trim();
}

/** 把一段正文裁到 cap 以内，尽量切在换行或句号上，绝不劈开半句话 */
function clipSentence(text: string, cap: number): string {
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

/**
 * 把解析出的五段装配成最终摘要：超长时**按比例分配每段预算**后各自裁剪，
 * 而不是从头硬切——硬切会整段丢掉【世界变化】，且每次丢多少全看切点落在哪。
 * 这样五段标题永远齐全，长度也稳定在预算附近。
 */
export function fitSummarySections(parts: string[], charLimit = SUMMARY_CHAR_LIMIT): string {
  const limit = resolveSummaryCharLimit(charLimit);
  const ordered = SECTIONS.map((s) => parts.find((p) => partTitle(p) === s)).filter(
    (p): p is string => !!p
  );
  const extras = parts.filter((p) => !(SECTIONS as readonly string[]).includes(partTitle(p)));
  // 先做段内去重：重复句会白占预算，还把「没去重的原文」从短摘要的早退分支里漏过去
  const all = [...ordered, ...extras]
    .map((p) => {
      const body = dedupeSectionLines(partBody(p));
      return body ? `【${partTitle(p)}】\n${body}` : '';
    })
    .filter((p): p is string => !!p);
  if (all.length === 0) return '';
  const joined = all.join('\n\n');
  if (joined.length <= limit) return joined;

  const overhead =
    all.reduce((sum, p) => sum + partTitle(p).length + 2, 0) + 2 * (all.length - 1);
  const budget = Math.max(200, limit - overhead);
  const bodies = all.map(partBody);
  const totalBody = bodies.reduce((sum, b) => sum + b.length, 0) || 1;
  // 按各段实际长度占比分配，短段不浪费、长段不会被整段砍掉
  const caps = bodies.map((b) => Math.floor((b.length / totalBody) * budget));
  // 极短的段给个保底，差额从最长的那段里扣回来，总长仍不超预算
  const MIN_SECTION = 60;
  for (let i = 0; i < caps.length; i += 1) {
    if (bodies[i].length <= caps[i] || caps[i] >= MIN_SECTION) continue;
    const need = Math.min(MIN_SECTION, bodies[i].length) - caps[i];
    const donor = caps.indexOf(Math.max(...caps));
    if (donor !== i && caps[donor] - need >= MIN_SECTION) {
      caps[donor] -= need;
      caps[i] += need;
    }
  }
  return all
    .map((p, i) => `【${partTitle(p)}】\n${clipSentence(bodies[i], caps[i])}`)
    .join('\n\n');
}

/** 合并补写回来的段落：同标题替换，新标题追加，最后按五段顺序排好 */
function mergeSummaryParts(base: string[], extra: string[]): string[] {
  const map = new Map<string, string>();
  for (const part of [...base, ...extra]) {
    const title = partTitle(part);
    if (!title) continue;
    const body = partBody(part);
    if (!body) continue;
    const prev = map.get(title);
    if (!prev) map.set(title, body);
    // 模型偶尔会把已经写好的段再抄一遍，别把正文重复塞进记忆
    else if (!prev.includes(body)) map.set(title, `${prev}\n${body}`);
  }
  const merged = [...map.entries()].map(([title, body]) => `【${title}】\n${body}`);
  return merged.sort((a, b) => {
    const ia = SECTIONS.indexOf(partTitle(a) as SummarySection);
    const ib = SECTIONS.indexOf(partTitle(b) as SummarySection);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
}

/** 宽松解析：截断时丢掉残缺末段，但不因段数不足直接报错（留给补写） */
function parseSummaryParts(raw: string, truncated = false): string[] {
  let parts = sectionsFromJson(raw, 0) ?? parseTextSections(raw, 0);
  if (truncated) parts = dropIncompleteTail(parts);
  return parts;
}

/** 还差哪几段（按五段固定顺序） */
function missingSections(parts: string[]): SummarySection[] {
  const have = new Set(parts.map(partTitle));
  return SECTIONS.filter((s) => !have.has(s));
}

/** 补写请求：把已写好的段落和新剧情一起给它，只让它补缺失的段 */
function buildCompletionPrompt(
  parts: string[],
  dialogue: string,
  missing: SummarySection[]
): string {
  return [
    '【已写好的摘要（不要重复这些段）】',
    parts.length > 0 ? parts.join('\n\n') : '（还没有任何段落）',
    '',
    '【本次新剧情】',
    dialogue,
    '',
    `上一次输出被长度上限截断，现在只补写这些缺失的段：${missing
      .map((m) => `【${m}】`)
      .join('')}`,
    '每段 2–4 条短句，只输出这些段，不要输出其他标题、解释或代码块。',
  ].join('\n');
}

export function normalizeSummary(raw: Partial<SessionSummary> | null | undefined): SessionSummary | null {
  if (!raw || typeof raw.content !== 'string' || !raw.content.trim()) return null;
  // 索引一律收敛为非负整数：负数或小数会让「待总结区间」算错，甚至把消息切反
  const safeIndex = (value: unknown, fallback: number): number =>
    Number.isInteger(value) && (value as number) >= 0 ? (value as number) : fallback;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `sum-${Date.now()}`,
    sessionId: raw.sessionId || '',
    fromIndex: safeIndex(raw.fromIndex, 0),
    toIndex: safeIndex(raw.toIndex, safeIndex(raw.messageCount, 0)),
    messageCount: safeIndex(raw.messageCount, safeIndex(raw.toIndex, 0)),
    content: raw.content.trim(),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    source: raw.source === 'manual' ? 'manual' : 'auto',
    shareable: raw.shareable !== false,
  };
}

/** 当前存档的最新一条摘要 */
export function latestSummaryOf(
  summaries: SessionSummary[],
  sessionId: string
): SessionSummary | null {
  let latest: SessionSummary | null = null;
  for (const s of summaries) {
    if (s.sessionId !== sessionId) continue;
    if (!latest || s.toIndex > latest.toIndex) latest = s;
  }
  return latest;
}

/** 距上次总结攒了多少条新消息 */
export function pendingSummaryStats(session: ChatSession, summaries: SessionSummary[]) {
  const latest = latestSummaryOf(summaries, session.id);
  const fromIndex = Math.min(
    Math.max(latest?.toIndex ?? 1, 1),
    session.messages.length
  );
  const slice = session.messages.slice(fromIndex);
  // 开头的空消息会被过滤掉，记录真正第一条有正文的位置，水位才不会算偏
  const firstOffset = slice.findIndex((m) => m.content.trim());
  const messages = slice.filter((m) => m.content.trim());
  return {
    latest,
    fromIndex,
    firstIndex: fromIndex + (firstOffset >= 0 ? firstOffset : 0),
    toIndex: session.messages.length,
    messages,
    count: messages.length,
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 把要总结的剧情压到预算内：从**最旧**的一条开始按时间顺序喂给模型，
 * 并回传真正覆盖到的条数（consumed）。
 *
 * 旧实现从最新往回取、把整段区间都标记成已总结——批里超预算的早期消息
 * 会永久丢失。现在只推进到喂进去的位置，剩下的留给下一轮增量继续。
 */
function formatMessages(messages: ChatMessage[]): { text: string; consumed: number } {
  // 大量积压待总结时适当放宽输入预算，加快追赶速度，减少连续轮询次数
  const budget = messages.length >= 60 ? 15000 : DIALOGUE_CHAR_BUDGET;
  const lines: string[] = [];
  let used = 0;
  let consumed = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    const clean = oneLine(
      stripPlotProgress(stripNpcMarkers(stripSpeakerMarker(msg.content, true).clean, true))
    );
    // 空消息 / 纯省略号没有信息量，但水位照样推进，免得卡住后面的剧情
    if (!clean || clean === '...') {
      consumed = i + 1;
      continue;
    }
    const who =
      msg.kind === 'directive'
        ? '旁白指令'
        : msg.role === 'user'
          ? `用户·${msg.personaName || '我'}`
          : `剧情·${msg.speakerName || '角色'}`;
    const line = `[${who}] ${clean.slice(0, MESSAGE_CHAR_LIMIT)}`;
    if (lines.length > 0 && used + line.length > budget) break;
    lines.push(line);
    used += line.length + 1;
    consumed = i + 1;
  }
  return { text: lines.join('\n'), consumed };
}

const SECTIONS = ['角色与人设锚点', '关系现状', '关键事件', '未解决悬念', '世界变化'] as const;
type SummarySection = (typeof SECTIONS)[number];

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
function parseTextSections(raw: string, depth: number): string[] {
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
    // 【标题】/ [标题] 形式，或 # 标题 / 裸标题 + 冒号 形式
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
function sectionsFromJson(raw: string, depth: number): string[] | null {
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
    // 数组元素式：{ title: '关键事件', content: '...' }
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
  // 只有部分键命中时，再试 JSON 里内嵌的五段式文本，取解析出更多段的结果
  for (const text of fallbackTexts) {
    const parsed = parseTextSections(text, depth + 1);
    if (parsed.length > bucket.size) return parsed;
  }
  return bucket.size > 0 ? toParts() : null;
}

function buildSummarySystemPrompt(charLimit: number): string {
  const target = Math.max(600, Math.round(charLimit * 0.66));
  return `你是长篇角色扮演的「记忆管理员」。你会收到一份旧摘要和之后的新剧情，请把它们合并成一份能长期保真的摘要。
【输出格式】只用中文，严格按下面五个标题分段输出，不输出解释、代码块或多余标题：
【角色与人设锚点】
【关系现状】
【关键事件】
【未解决悬念】
【世界变化】
【要求】
- 角色与人设锚点：把主角与已登场配角已经确立的性格、说话习惯、在意的事、禁忌写清楚；只写剧情里真实出现过的，绝不新增设定。这一段是防止人设漂移的关键。
- 关系现状：谁和谁现在是什么关系、态度发生了什么变化；不要替用户决定他此刻的心情。
- 关键事件：只保留会改变后续剧情走向的事实，按时间顺序概括，不写流水账、不逐句复述台词。
- 未解决悬念：仍未揭开的谜团、尚未兑现的约定、正在进行的行动。
- 世界变化：世界、势力、地点的状态变化。没有变化就写「无重要变化」。
- 旧摘要里的信息必须保留，除非新剧情明确推翻；但**不要逐字照抄旧摘要**——仍成立的事实用更紧凑的话合并，已被新剧情推进过的旧细节只留结论，把字数优先留给本轮真正的新变化。
- 全文控制在 ${target} 字以内（五段合计）。各段字数配额：角色与人设锚点约 ${Math.round(target * 0.2)} 字、关系现状约 ${Math.round(target * 0.2)} 字、关键事件约 ${Math.round(target * 0.32)} 字、未解决悬念约 ${Math.round(target * 0.18)} 字、世界变化约 ${Math.round(target * 0.1)} 字；任何一段都不能超配额去挤占别的段，五段必须全部写到。
- 人设锚点只保留稳定特征，旧摘要里已有的不必展开，不要把某次具体经过写进人设；具体经过放进【关键事件】。
- 宁可精炼，也不要写到一半被长度上限截断。
- 不要写「后来」「之后」这类旁白，不要写你正在做什么。`;
}

/** 首次输出被 length 截断后的重试补充要求：强制压短，确保五段齐全 */
function buildCompactHint(charLimit: number): string {
  const target = Math.max(400, Math.round(charLimit * 0.4));
  return `

【重要补充】上一次输出还没写完就被模型长度上限截断了。这次请大幅压缩：每段 2–4 条短句、全文 ${target} 字以内，五个标题必须全部出现，尤其不能漏掉【世界变化】。宁可少写细节，也不要再次截断。`;
}

/**
 * 解析模型摘要输出：优先 JSON（含 code fence 包裹），其次宽松五段式文本。
 * 兼容 **【关键事件】** / ## 关键事件 / [关键事件] 等标题变体。
 * 少于 3 段时抛错，并带上原始输出片段便于定位模型到底返回了什么。
 * truncated 为 true 时说明本次输出被 max_tokens 掐断，会丢掉残缺末段再解析。
 */
export function parseSessionSummary(
  raw: string,
  truncated = false,
  charLimit = SUMMARY_CHAR_LIMIT
): string {
  const parts = parseSummaryParts(raw, truncated);
  if (parts.length < 3) {
    const preview = raw.replace(/\s+/g, ' ').trim().slice(0, 300) || '（空输出）';
    throw new Error(
      `模型没有按摘要格式返回，本次总结已跳过（旧记忆未改动）。原始输出：${preview}`
    );
  }
  return fitSummarySections(parts, charLimit);
}

export interface SummarizeParams {
  apiConfig: ApiConfig;
  session: ChatSession;
  character?: Character;
  cast?: Character[];
  previousSummary?: SessionSummary | null;
  messages: ChatMessage[];
  /** messages[0] 在存档 messages 里的绝对下标（默认 0），用于回传本次覆盖到的区间 */
  fromIndex?: number;
  signal?: AbortSignal;
  /** 测试注入用：替换底层非流式请求 */
  requester?: typeof requestChatCompletion;
}

export interface SessionSummaryDraft {
  content: string;
  /** 输出是否在扩容重试后仍被 max_tokens 截断（已丢弃残缺末段） */
  truncated: boolean;
  /** 本次实际覆盖的消息区间（左闭右开），调用方应原样写进摘要的 fromIndex / toIndex */
  fromIndex: number;
  toIndex: number;
  /** 本次覆盖的新消息条数（含无正文的占位消息） */
  covered: number;
}

export async function summarizeSession({
  apiConfig,
  session,
  character,
  cast = [],
  previousSummary,
  messages,
  fromIndex = 0,
  signal,
  requester,
}: SummarizeParams): Promise<SessionSummaryDraft> {
  const named = [character?.name, ...cast.map((c) => c.name)].filter(Boolean).join('、');
  const { text: dialogue, consumed } = formatMessages(messages);
  if (!dialogue.trim()) {
    throw new Error('这段剧情没有可总结的对话内容');
  }
  const charLimit = resolveSummaryCharLimit(apiConfig.summaryCharLimit);
  const systemPrompt = buildSummarySystemPrompt(charLimit);
  const base = Math.max(0, fromIndex);
  const userContent = [
    `存档名称：${session.title}`,
    named ? `已知人物：${named}` : '',
    '',
    previousSummary
      ? `【旧摘要（请合并，不要重复输出一遍旧剧情）】\n${previousSummary.content}`
      : '（这是本存档第一次总结，没有旧摘要。）',
    '',
    `【上次总结之后的新剧情】\n${dialogue}`,
  ]
    .filter(Boolean)
    .join('\n');

  let budget = summaryTokenBudget(previousSummary?.content, charLimit);
  let raw = '';
  let truncated = false;
  // 被 length 截断时最多再试一次：先扩预算，再叠加「必须压短」的要求
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let finishReason = '';
    raw = await requestTaskChatCompletion({
      apiConfig,
      task: 'summary',
      messages: [
        { role: 'system', content: attempt === 0 ? systemPrompt : `${systemPrompt}${buildCompactHint(charLimit)}` },
        { role: 'user', content: userContent },
      ] as OpenAIMessage[],
      signal,
      maxTokens: budget,
      temperature: 0.3,
      requester,
      onFinishReason: (reason) => {
        finishReason = reason;
      },
    });
    // 部分中转不回传 finish_reason：没有结束原因时，用「末尾没收住」判断是否被掐断
    truncated =
      finishReason === 'length' ||
      (!finishReason &&
        raw.trim().length > 0 &&
        !/[。！？…”』」）)]$/.test(raw.trim()) &&
        missingSections(parseSummaryParts(raw, false)).length > 0);
    if (!truncated || signal?.aborted) break;
    budget = Math.min(SUMMARY_MAX_TOKENS, budget + 1200);
  }

  // 输出长度每次都不一样，光靠给足 max_tokens 治不好「这次截得多、下次截得少」：
  // 缺哪段就只补哪段，补回来再合并，保证五段齐全且长度稳定。
  let parts = parseSummaryParts(raw, truncated);
  let missing = missingSections(parts);
  for (let round = 0; round < 2 && missing.length > 0; round += 1) {
    if (signal?.aborted) break;
    let extraFinish = '';
    const extraRaw = await requestTaskChatCompletion({
      apiConfig,
      task: 'summary',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: buildCompletionPrompt(parts, dialogue, missing) },
      ] as OpenAIMessage[],
      signal,
      maxTokens: Math.min(SUMMARY_MAX_TOKENS, 1600),
      temperature: 0.3,
      requester,
      onFinishReason: (reason) => {
        extraFinish = reason;
      },
    });
    parts = mergeSummaryParts(parts, parseSummaryParts(extraRaw, extraFinish === 'length'));
    const nextMissing = missingSections(parts);
    // 补写没带来任何新段落就别再烧钱了
    if (nextMissing.length >= missing.length) break;
    missing = nextMissing;
  }

  if (parts.length < 3) {
    const preview = raw.replace(/\s+/g, ' ').trim().slice(0, 300) || '（空输出）';
    throw new Error(
      `模型没有按摘要格式返回，本次总结已跳过（旧记忆未改动）。原始输出：${preview}`
    );
  }

  // 补写后仍缺的段：沿用旧摘要里的同名段，宁可略旧也不让记忆缺段（缺段会让悬念/世界状态凭空消失）
  const stillMissing = missingSections(parts);
  if (stillMissing.length > 0 && previousSummary?.content) {
    const oldParts = parseTextSections(previousSummary.content, 0).filter((p) =>
      stillMissing.includes(partTitle(p) as SummarySection)
    );
    parts = mergeSummaryParts(parts, oldParts);
    missing = missingSections(parts);
  }

  return {
    content: fitSummarySections(parts, charLimit),
    // 只有补写后仍缺段才算「不完整」；缺段已补齐时对调用方就是完整摘要
    truncated: missing.length > 0,
    fromIndex: base,
    toIndex: base + consumed,
    covered: consumed,
  };
}

/** 抽取摘要里某个【段落】的正文（到下一个【…】标题或文末为止） */
export function extractSectionBody(content: string, title: string): string {
  const re = new RegExp(`【${title}】\\s*([\\s\\S]*?)(?=\\n【|$)`);
  const m = re.exec(content);
  return m?.[1]?.trim() || '';
}

function normalizeFactLine(line: string): string {
  return line.replace(/[\s，。；：、！？「」『』（）()【】[\]-]+/g, '').toLowerCase();
}

/** 把摘要正文拆成可比较的短句：先按行、再按句末标点，太短的噪声不参与比对 */
function summarySentences(content: string): string[] {
  const out: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const parts = line.match(/[^。！？；]+[。！？；]?/g) ?? [];
    for (const part of parts) {
      const norm = normalizeFactLine(part);
      if (norm.length >= 6) out.push(norm);
    }
  }
  return out;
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

/**
 * 旧摘要被新摘要「覆盖」的比例：旧摘要里有多少句能在新摘要里找到同义句。
 * 用来判断新摘要是不是只是把旧摘要又抄了一遍。
 */
export function summaryContainment(previous: string, next: string): number {
  const prevSents = summarySentences(previous);
  if (prevSents.length === 0) return 0;
  const nextSents = summarySentences(next);
  let matched = 0;
  for (const p of prevSents) {
    if (nextSents.some((n) => sentenceSimilarity(p, n) >= 0.8)) matched += 1;
  }
  return matched / prevSents.length;
}

/** 段内去重：模型偶尔把同一个意思换词写两遍，保留先出现的那句 */
function dedupeSectionLines(body: string): string {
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

/**
 * 相邻两份快照高度重复时，把旧的那份「吸收」进新的：
 * 新摘要本就要求完整保留旧信息，只要旧摘要的句子基本都能在新摘要里找到，
 * 旧卡片就是纯重复——删掉它、把新旧区间并起来，记忆一行不少。
 */
export function absorbDuplicateSummary(
  previous: SessionSummary,
  next: SessionSummary
): SessionSummary | null {
  if (previous.sessionId !== next.sessionId || previous.id === next.id) return null;
  // 水位不许回退：新摘要覆盖到的位置必须不早于旧摘要
  if (next.toIndex < previous.toIndex) return null;
  if (summaryContainment(previous.content, next.content) < 0.7) return null;
  return {
    ...next,
    fromIndex: Math.min(previous.fromIndex, next.fromIndex),
    toIndex: Math.max(previous.toIndex, next.toIndex),
    messageCount: Math.max(previous.messageCount, next.messageCount),
    // 旧摘要若不允许共享，合并后也不能擅自共享出去
    shareable: previous.shareable && next.shareable,
  };
}

/**
 * 往期幕纲要：当存档已历经多轮自动总结（>=2 份快照）时，
 * 从更早的快照中打捞尚未出现在最新摘要里的关键事件与世界变化，
 * 避免百轮长剧场中早期里程碑被后续滚动摘要彻底挤掉。
 */
export function buildArcHistoryDigest(
  summaries: SessionSummary[],
  sessionId: string,
  maxChars = 1100
): string {
  const own = summaries
    .filter((s) => s.sessionId === sessionId && s.content.trim())
    .sort((a, b) => a.toIndex - b.toIndex || a.createdAt - b.createdAt);
  if (own.length < 2) return '';

  const latest = own[own.length - 1];
  const latestNorm = normalizeFactLine(latest.content);
  const older = own.slice(0, -1);

  const seen = new Set<string>();
  const lines: string[] = [];
  let used = 0;

  for (let i = 0; i < older.length; i += 1) {
    const snap = older[i];
    const events = extractSectionBody(snap.content, '关键事件');
    const world = extractSectionBody(snap.content, '世界变化');
    const rawFacts = [events, world && world !== '无重要变化' ? world : '']
      .filter(Boolean)
      .join('\n')
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*[-*•\d.]+\s*/, '').trim())
      .filter((l) => l.length >= 6);

    const maxPerSnap = Math.min(12, Math.max(3, Math.ceil((snap.toIndex - snap.fromIndex) / 40)));
    const uniqueForSnap: string[] = [];
    for (const fact of rawFacts) {
      const norm = normalizeFactLine(fact);
      if (!norm || norm.length < 6) continue;
      if (latestNorm.includes(norm) || seen.has(norm)) continue;
      seen.add(norm);
      uniqueForSnap.push(fact);
      if (uniqueForSnap.length >= maxPerSnap) break;
    }

    if (uniqueForSnap.length === 0) continue;
    const entry = `· 第 ${snap.fromIndex}–${snap.toIndex} 条：${uniqueForSnap.join('；')}`;
    if (used + entry.length > maxChars) {
      if (used === 0) lines.push(clipSentence(entry, maxChars));
      break;
    }
    lines.push(entry);
    used += entry.length + 1;
  }

  return lines.join('\n');
}

/**
 * 将过多的早期摘要折叠为 1 份卷/幕级归档摘要（保留最近 keepRecent 条原样不动）。
 */
export function foldOlderSummaries(
  summaries: SessionSummary[],
  sessionId: string,
  keepRecent = 2,
  charLimit = SUMMARY_CHAR_LIMIT
): { archive: Omit<SessionSummary, 'id' | 'createdAt'> | null; removeIds: string[] } {
  const own = summaries
    .filter((s) => s.sessionId === sessionId && s.content.trim())
    .sort((a, b) => a.toIndex - b.toIndex || a.createdAt - b.createdAt);
  const minRequired = Math.max(2, keepRecent) + 2;
  if (own.length < minRequired) return { archive: null, removeIds: [] };

  const toFold = own.slice(0, own.length - keepRecent);
  const events: string[] = [];
  const worlds: string[] = [];
  const seen = new Set<string>();

  for (const s of toFold) {
    const ev = extractSectionBody(s.content, '关键事件');
    const wd = extractSectionBody(s.content, '世界变化');
    for (const line of ev.split(/\r?\n/)) {
      const clean = line.trim();
      const norm = normalizeFactLine(clean);
      if (clean && norm && !seen.has(norm)) {
        seen.add(norm);
        events.push(clean);
      }
    }
    if (wd && wd !== '无重要变化') {
      const norm = normalizeFactLine(wd);
      if (!seen.has(norm)) {
        seen.add(norm);
        worlds.push(wd);
      }
    }
  }

  const latestFolded = toFold[toFold.length - 1];
  const anchor = extractSectionBody(latestFolded.content, '角色与人设锚点');
  // 折叠不能静默丢掉最新的关系现状与悬念：它们比早期流水事件更影响后续剧情衔接
  const relation = extractSectionBody(latestFolded.content, '关系现状');
  const cliffhanger = extractSectionBody(latestFolded.content, '未解决悬念');
  const contentParts = [
    anchor ? `【角色与人设锚点】\n${anchor}` : '',
    relation ? `【关系现状】\n${clipSentence(relation, 520)}` : '',
    `【关键事件】\n${(events.length > 0 ? events : [latestFolded.content.slice(0, 500)]).join('\n').slice(0, 1600)}`,
    cliffhanger ? `【未解决悬念】\n${clipSentence(cliffhanger, 420)}` : '',
    worlds.length > 0 ? `【世界变化】\n${worlds.join('\n').slice(0, 700)}` : '',
  ].filter(Boolean);

  return {
    archive: {
      sessionId,
      fromIndex: toFold[0].fromIndex,
      toIndex: latestFolded.toIndex,
      messageCount: latestFolded.messageCount,
      content: clipSummaryText(contentParts.join('\n\n'), resolveSummaryCharLimit(charLimit)),
      source: 'auto',
      // 只要有一份旧摘要不允许共享，折叠出的归档摘要就不能对外共享（与 absorbDuplicateSummary 同口径）
      shareable: toFold.every((s) => s.shareable !== false),
    },
    removeIds: toFold.map((s) => s.id),
  };
}

/** 本存档摘要 → 提示词段落（若传入全量摘要，会自动附带往期幕纲要） */
export function localMemoryText(
  summary: SessionSummary | null,
  allSummaries?: SessionSummary[]
): string {
  if (!summary?.content) return '';
  const base =
    `【本存档长期记忆（已总结前 ${summary.toIndex} 条消息）｜这是已经发生的事实，` +
    `不要推翻、也不要重新演一遍】\n${summary.content}`;
  if (!allSummaries || allSummaries.length < 2) return base;
  const arcDigest = buildArcHistoryDigest(allSummaries, summary.sessionId);
  if (!arcDigest) return base;
  return `${base}\n\n【往期幕纲要（更早阶段的关键节点，防止长剧情失忆）】\n${arcDigest}`;
}

/** 存档实际绑定的世界观：存档指定优先，否则继承主角的世界书 */
export function resolvedWorldbookId(session: ChatSession, characters: Character[]): string {
  if (session.worldbookId) return session.worldbookId;
  return characters.find((c) => c.id === session.characterId)?.worldbookId || '';
}

/**
 * 跨存档共享记忆摘录：优先提取【关系现状】【关键事件】【世界变化】【未解决悬念】，
 * 避免前排的单个存档配角人设锚点把最重要的世界观事实挤掉。
 *
 * 不再从合并文本头部硬切——硬切会整段丢掉靠后的段落、还把句子劈成两半。
 * 改为按四段权重分配预算（关系现状 22% / 关键事件 38% / 世界变化 20% / 未解决悬念 20%），
 * 短段用不完的额度匀给长段，每段各自按句尾/换行裁剪。
 */
const SHARED_EXCERPT_SECTIONS = ['关系现状', '关键事件', '世界变化', '未解决悬念'] as const;
const SHARED_EXCERPT_WEIGHTS: Record<string, number> = {
  关系现状: 0.22,
  关键事件: 0.38,
  世界变化: 0.2,
  未解决悬念: 0.2,
};

export function extractSharedSummaryExcerpt(
  content: string,
  limit = SHARED_SUMMARY_LIMIT
): string {
  const found = SHARED_EXCERPT_SECTIONS.map((title) => ({
    title,
    body: extractSectionBody(content, title).trim(),
  })).filter((p) => !!p.body && p.body !== '无重要变化');
  if (found.length === 0) return clipSentence(content.trim(), limit);

  // 先扣掉标题与分隔符，剩余预算才是正文可用额度
  const overhead =
    found.reduce((sum, p) => sum + p.title.length + 2, 0) + Math.max(0, found.length - 1);
  const budget = Math.max(200, limit - overhead);
  const weights = found.map((p) => SHARED_EXCERPT_WEIGHTS[p.title] ?? 0.2);

  // 按权重分摊；短段用不完的额度回收后重新分给仍不够长的段，直到没有段能提前满足。
  // 每轮只把「当前剩余预算」分一次，避免同一份富余被反复叠加导致总长超预算。
  const caps: number[] = new Array(found.length).fill(0);
  let remainingBudget = budget;
  let active = found.map((_, i) => i);
  while (active.length > 0) {
    const weightSum = active.reduce((sum, i) => sum + weights[i], 0) || 1;
    const proposed = active.map((i) => Math.floor((weights[i] / weightSum) * remainingBudget));
    const satisfied: number[] = [];
    active.forEach((i, pos) => {
      if (found[i].body.length <= proposed[pos]) satisfied.push(i);
    });
    if (satisfied.length === 0) {
      active.forEach((i, pos) => {
        caps[i] = proposed[pos];
      });
      break;
    }
    for (const i of satisfied) {
      caps[i] = found[i].body.length;
      remainingBudget -= found[i].body.length;
    }
    active = active.filter((i) => !satisfied.includes(i));
  }

  return found
    .map((p, i) => `【${p.title}】\n${clipSentence(p.body, caps[i])}`)
    .join('\n');
}

export type TimelineRelation = 'past' | 'same' | 'future' | 'unknown';

export interface WorldMemoryItem {
  sessionId: string;
  title: string;
  excerpt: string;
  relation: TimelineRelation;
}

export type WorldMemorySkipReason =
  | 'future_timeline'
  | 'over_budget'
  | 'over_session_limit'
  | 'not_shareable'
  | 'share_memory_off'
  | 'no_summary';

export interface WorldMemorySkippedItem {
  sessionId: string;
  title: string;
  reason: WorldMemorySkipReason;
}

/** 玩家手写的共享编年史注入上限，超出会被裁剪并标记 */
export const CHRONICLE_CHAR_LIMIT = 2400;

function timelineRelation(current: ChatSession | undefined, candidate: ChatSession): TimelineRelation {
  const a = typeof current?.timelineOrder === 'number' ? current.timelineOrder : NaN;
  const b = typeof candidate.timelineOrder === 'number' ? candidate.timelineOrder : NaN;
  // 任一方没有时间锚点时不猜先后，统一按「平行线」软化处理
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 'unknown';
  if (b > a) return 'future';
  if (b < a) return 'past';
  return 'same';
}

/** 两个存档共同拥有的角色数（主角 + 登场配角，各自去重）：越多越该优先注入 */
function commonCharacterCount(current: ChatSession | undefined, candidate: ChatSession): number {
  if (!current) return 0;
  const mine = new Set([current.characterId, ...(current.castIds ?? [])].filter(Boolean));
  let hit = 0;
  const seenCandidate = new Set<string>();
  for (const id of [candidate.characterId, ...(candidate.castIds ?? [])]) {
    // 同一角色既在 characterId 又在 castIds 里时只算一次共同角色
    if (!id || seenCandidate.has(id)) continue;
    seenCandidate.add(id);
    if (mine.has(id)) hit += 1;
  }
  return hit;
}

/**
 * 候选存档排序：共同角色多者优先；都有时间锚点时更贴近当前时间线者优先；最后按最近活跃降序。
 */
function rankTimelineCandidates(
  candidates: ChatSession[],
  current: ChatSession | undefined
): ChatSession[] {
  const currentOrder =
    typeof current?.timelineOrder === 'number' ? current.timelineOrder : undefined;
  return candidates.slice().sort((a, b) => {
    // 共同角色越多越该优先：同一批人物的故事更可能与当前存档衔接
    const shared = commonCharacterCount(current, b) - commonCharacterCount(current, a);
    if (shared !== 0) return shared;
    if (
      currentOrder !== undefined &&
      Number.isFinite(currentOrder) &&
      typeof a.timelineOrder === 'number' &&
      typeof b.timelineOrder === 'number'
    ) {
      const near =
        Math.abs(a.timelineOrder - currentOrder) - Math.abs(b.timelineOrder - currentOrder);
      if (near !== 0) return near;
    }
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
}

/** 共享背景的软化标题：明确告知模型这不是本存档已发生的事实 */
function sharedBlockTitle(session: ChatSession, relation: TimelineRelation): string {
  const era = session.timelineEra?.trim();
  const head = `同一世界观下另一存档「${session.title}${era ? `（${era}）` : ''}」`;
  if (relation === 'past') {
    return `【${head}｜早于当前时间线的往事（可自然衔接，不要在本存档重演，也不要把该线人物凭空搬来）】`;
  }
  return `【${head}｜另一存档的参考背景（时间先后未定/平行线，除非与当前剧情吻合，` +
    `否则不要当作已发生事实直接剧透，也不要把该线人物凭空搬来）】`;
}

/**
 * 世界观共享记忆检测：返回结构化的注入结果，便于 UI 直接展示「注入了什么、跳过了什么」。
 * worldMemoryText 只是它的一层文本封装，签名与旧版完全一致。
 */
export function inspectWorldMemory(params: {
  worldbook?: Worldbook;
  sessions: ChatSession[];
  summaries: SessionSummary[];
  currentSessionId: string;
  characters: Character[];
}): {
  chronicleText: string;
  chronicleTruncated: boolean;
  injected: WorldMemoryItem[];
  skipped: WorldMemorySkippedItem[];
  text: string;
} {
  const { worldbook, sessions, summaries, currentSessionId, characters } = params;
  const empty = { chronicleText: '', chronicleTruncated: false, injected: [], skipped: [], text: '' };
  if (!worldbook) return empty;
  const book = worldbook;

  const parts: string[] = [];
  const injected: WorldMemoryItem[] = [];
  const skipped: WorldMemorySkippedItem[] = [];

  const rawChronicle = book.chronicle?.trim() ?? '';
  let chronicleText = '';
  let chronicleTruncated = false;
  if (rawChronicle) {
    chronicleTruncated = rawChronicle.length > CHRONICLE_CHAR_LIMIT;
    chronicleText = chronicleTruncated
      ? clipSummaryText(rawChronicle, CHRONICLE_CHAR_LIMIT)
      : rawChronicle;
    parts.push(`【世界观共享记忆｜${book.name}】\n${chronicleText}`);
  }

  const current = sessions.find((s) => s.id === currentSessionId);
  const boundToBook = (s: ChatSession) =>
    s.id !== currentSessionId && resolvedWorldbookId(s, characters) === book.id;

  if (!book.shareMemory) {
    for (const session of sessions.filter(boundToBook)) {
      skipped.push({ sessionId: session.id, title: session.title, reason: 'share_memory_off' });
    }
    return { chronicleText, chronicleTruncated, injected, skipped, text: parts.join('\n\n') };
  }

  const ranked = rankTimelineCandidates(sessions.filter(boundToBook), current);
  let usedChars = 0;
  let count = 0;
  for (const session of ranked) {
    // 未来时间线硬屏蔽：那些「既成事实」在本存档尚未发生，注入即剧透
    const relation = timelineRelation(current, session);
    if (relation === 'future') {
      skipped.push({ sessionId: session.id, title: session.title, reason: 'future_timeline' });
      continue;
    }
    if (count >= SHARED_MAX_SESSIONS) {
      skipped.push({
        sessionId: session.id,
        title: session.title,
        reason: 'over_session_limit',
      });
      continue;
    }
    const latest = latestSummaryOf(summaries, session.id);
    if (!latest?.content) {
      skipped.push({ sessionId: session.id, title: session.title, reason: 'no_summary' });
      continue;
    }
    if (!latest.shareable) {
      skipped.push({ sessionId: session.id, title: session.title, reason: 'not_shareable' });
      continue;
    }
    const excerpt = extractSharedSummaryExcerpt(latest.content, SHARED_SUMMARY_LIMIT);
    if (!excerpt) {
      skipped.push({ sessionId: session.id, title: session.title, reason: 'no_summary' });
      continue;
    }
    // 注入前先算账：超预算的记录原因并跳过，而不是先加进去再让总量超支
    if (usedChars + excerpt.length > SHARED_TOTAL_BUDGET) {
      skipped.push({ sessionId: session.id, title: session.title, reason: 'over_budget' });
      continue;
    }
    parts.push(`${sharedBlockTitle(session, relation)}\n${excerpt}`);
    injected.push({ sessionId: session.id, title: session.title, excerpt, relation });
    usedChars += excerpt.length;
    count += 1;
  }

  return {
    chronicleText,
    chronicleTruncated,
    injected,
    skipped,
    text: parts.join('\n\n'),
  };
}

/**
 * 世界观共享记忆 → 提示词段落（worldMemoryText 保持旧签名）。
 * 手写的 chronicle 总是生效；其他存档的摘要只有在世界书开启 shareMemory 后才互相注入，
 * 并经过时间闸、共同角色优先与总预算保护，避免撑爆上下文窗口或剧透未来。
 */
export function worldMemoryText(params: {
  worldbook?: Worldbook;
  sessions: ChatSession[];
  summaries: SessionSummary[];
  currentSessionId: string;
  characters: Character[];
}): string {
  return inspectWorldMemory(params).text;
}
