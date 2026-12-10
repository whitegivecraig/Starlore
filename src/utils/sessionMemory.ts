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
const SUMMARY_CHAR_LIMIT = 3000;
const SHARED_SUMMARY_LIMIT = 900;
const SHARED_TOTAL_BUDGET = 2600;
const SHARED_MAX_SESSIONS = 4;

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
  const messages = session.messages.slice(fromIndex).filter((m) => m.content.trim());
  return {
    latest,
    fromIndex,
    toIndex: session.messages.length,
    messages,
    count: messages.length,
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 把要总结的剧情压到预算内，保留最近的消息 */
function formatMessages(messages: ChatMessage[]): string {
  const lines: string[] = [];
  let used = 0;
  for (const msg of [...messages].reverse()) {
    const clean = oneLine(
      stripPlotProgress(stripNpcMarkers(stripSpeakerMarker(msg.content, true).clean, true))
    );
    if (!clean || clean === '...') continue;
    const who =
      msg.kind === 'directive'
        ? '旁白指令'
        : msg.role === 'user'
          ? `用户·${msg.personaName || '我'}`
          : `剧情·${msg.speakerName || '角色'}`;
    const line = `[${who}] ${clean.slice(0, 500)}`;
    if (used + line.length > DIALOGUE_CHAR_BUDGET) break;
    lines.unshift(line);
    used += line.length;
  }
  return lines.join('\n');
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

const SYSTEM_PROMPT = `你是长篇角色扮演的「记忆管理员」。你会收到一份旧摘要和之后的新剧情，请把它们合并成一份能长期保真的摘要。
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
- 旧摘要里的信息必须保留，除非新剧情明确推翻；新剧情里的新事实要补进去。
- 不要写「后来」「之后」这类旁白，不要写你正在做什么。`;

/**
 * 解析模型摘要输出：优先 JSON（含 code fence 包裹），其次宽松五段式文本。
 * 兼容 **【关键事件】** / ## 关键事件 / [关键事件] 等标题变体。
 * 少于 3 段时抛错，并带上原始输出片段便于定位模型到底返回了什么。
 */
export function parseSessionSummary(raw: string): string {
  const parts = sectionsFromJson(raw, 0) ?? parseTextSections(raw, 0);
  if (parts.length < 3) {
    const preview = raw.replace(/\s+/g, ' ').trim().slice(0, 300) || '（空输出）';
    throw new Error(
      `模型没有按摘要格式返回，本次总结已跳过（旧记忆未改动）。原始输出：${preview}`
    );
  }
  return parts.join('\n\n').slice(0, SUMMARY_CHAR_LIMIT);
}

export interface SummarizeParams {
  apiConfig: ApiConfig;
  session: ChatSession;
  character?: Character;
  cast?: Character[];
  previousSummary?: SessionSummary | null;
  messages: ChatMessage[];
  signal?: AbortSignal;
}

export async function summarizeSession({
  apiConfig,
  session,
  character,
  cast = [],
  previousSummary,
  messages,
  signal,
}: SummarizeParams): Promise<string> {
  const named = [character?.name, ...cast.map((c) => c.name)].filter(Boolean).join('、');
  const userContent = [
    `存档名称：${session.title}`,
    named ? `已知人物：${named}` : '',
    '',
    previousSummary
      ? `【旧摘要（请合并，不要重复输出一遍旧剧情）】\n${previousSummary.content}`
      : '（这是本存档第一次总结，没有旧摘要。）',
    '',
    `【上次总结之后的新剧情】\n${formatMessages(messages)}`,
  ]
    .filter(Boolean)
    .join('\n');

  const raw = await requestTaskChatCompletion({
    apiConfig,
    task: 'summary',
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ] as OpenAIMessage[],
    signal,
    maxTokens: 1400,
    temperature: 0.3,
  });
  return parseSessionSummary(raw);
}

function extractSectionBody(content: string, title: string): string {
  const re = new RegExp(`【${title}】\\s*([\\s\\S]*?)(?=\\n【|$)`);
  const m = re.exec(content);
  return m?.[1]?.trim() || '';
}

function normalizeFactLine(line: string): string {
  return line.replace(/[\s，。；：、！？「」『』（）()【】[\]-]+/g, '').toLowerCase();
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

    const uniqueForSnap: string[] = [];
    for (const fact of rawFacts) {
      const norm = normalizeFactLine(fact);
      if (!norm || norm.length < 6) continue;
      if (latestNorm.includes(norm) || seen.has(norm)) continue;
      seen.add(norm);
      uniqueForSnap.push(fact);
      if (uniqueForSnap.length >= 3) break;
    }

    if (uniqueForSnap.length === 0) continue;
    const entry = `· 第 ${snap.fromIndex}–${snap.toIndex} 条：${uniqueForSnap.join('；')}`;
    if (used + entry.length > maxChars) break;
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
  keepRecent = 2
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
  const contentParts = [
    anchor ? `【角色与人设锚点】\n${anchor}` : '',
    `【关键事件】\n${(events.length > 0 ? events : [latestFolded.content.slice(0, 500)]).join('\n').slice(0, 1600)}`,
    worlds.length > 0 ? `【世界变化】\n${worlds.join('\n').slice(0, 700)}` : '',
  ].filter(Boolean);

  return {
    archive: {
      sessionId,
      fromIndex: toFold[0].fromIndex,
      toIndex: latestFolded.toIndex,
      messageCount: latestFolded.messageCount,
      content: contentParts.join('\n\n').slice(0, SUMMARY_CHAR_LIMIT),
      source: 'auto',
      shareable: toFold.some((s) => s.shareable !== false),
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
 * 跨存档共享记忆摘录：优先提取【世界变化】【关键事件】【未解决悬念】，
 * 避免前排的单个存档配角人设锚点把最重要的世界观事实挤掉。
 */
export function extractSharedSummaryExcerpt(
  content: string,
  limit = SHARED_SUMMARY_LIMIT
): string {
  const prioritySections = ['世界变化', '关键事件', '未解决悬念'];
  const picked: string[] = [];
  for (const title of prioritySections) {
    const re = new RegExp(`【${title}】\\s*([\\s\\S]*?)(?=\\n【|$)`);
    const m = re.exec(content);
    const body = m?.[1]?.trim();
    if (body && body !== '无重要变化') {
      picked.push(`【${title}】\n${body}`);
    }
  }
  const merged = picked.length > 0 ? picked.join('\n') : content.trim();
  return merged.slice(0, limit);
}

/**
 * 世界观共享记忆 → 提示词段落。
 * 手写的 chronicle 总是生效；其他存档的摘要只有在世界书开启 shareMemory 后才互相注入，
 * 按最近活跃排序并限制总预算，避免多存档撑爆上下文窗口。
 */
export function worldMemoryText(params: {
  worldbook?: Worldbook;
  sessions: ChatSession[];
  summaries: SessionSummary[];
  currentSessionId: string;
  characters: Character[];
}): string {
  const { worldbook, sessions, summaries, currentSessionId, characters } = params;
  if (!worldbook) return '';
  const parts: string[] = [];
  if (worldbook.chronicle?.trim()) {
    parts.push(`【世界观共享记忆｜${worldbook.name}】\n${worldbook.chronicle.trim()}`);
  }
  if (worldbook.shareMemory) {
    const candidates = sessions
      .filter(
        (s) => s.id !== currentSessionId && resolvedWorldbookId(s, characters) === worldbook.id
      )
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    let usedChars = 0;
    let count = 0;
    for (const session of candidates) {
      if (count >= SHARED_MAX_SESSIONS || usedChars >= SHARED_TOTAL_BUDGET) break;
      const latest = latestSummaryOf(summaries, session.id);
      if (!latest?.shareable || !latest.content) continue;
      const excerpt = extractSharedSummaryExcerpt(latest.content, SHARED_SUMMARY_LIMIT);
      if (!excerpt) continue;
      parts.push(
        `【同一世界观下另一存档「${session.title}」的共享背景｜当作已发生的既成事实，` +
          `不要在本存档重演，也不要把该线人物凭空搬来】\n${excerpt}`
      );
      usedChars += excerpt.length;
      count += 1;
    }
  }
  return parts.join('\n\n');
}
