/**
 * 摘要归一化、待总结区间统计、提示词构造与 LLM 摘要生成 / 解析。
 * 行为与原 sessionMemory.ts 完全一致。
 */

import type {
  ApiConfig,
  ChatMessage,
  ChatSession,
  Character,
  OpenAIMessage,
  SessionSummary,
} from '../../types/index.ts';
import { requestTaskChatCompletion } from '../sidecarClient.ts';
import type { requestChatCompletion } from '../llmClient.ts';
import { stripNpcMarkers } from '../npcCast.ts';
import { stripPlotProgress } from '../plotPlan.ts';
import { stripSpeakerMarker } from '../speakerMarker.ts';
import { SECTIONS, oneLine, partBody, partTitle, type SummarySection } from './shared.ts';
import {
  fitSummarySections,
  MESSAGE_CHAR_LIMIT,
  resolveSummaryCharLimit,
  summaryTokenBudget,
  SUMMARY_CHAR_LIMIT,
  SUMMARY_MAX_TOKENS,
} from './budget.ts';
import { buildEpisodeSystemPrompt, buildEpisodeUserPrompt } from './refine.ts';
export { localMemoryText } from './refine.ts';

const DIALOGUE_CHAR_BUDGET = 9000;
/** 脏字符串数组 → 去重、去空白、限量的触发词列表（非数组一律回落空数组） */
function cleanTokenList(value: unknown, limit = Number.MAX_SAFE_INTEGER): string[] { return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim()))].slice(0, limit) : []; }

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
export function parseSummaryParts(raw: string, truncated = false): string[] {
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
    ...(raw.kind === 'episode' || raw.kind === 'legacy' ? { kind: raw.kind } : {}),
    ...(cleanTokenList(raw.visibleToCharacterIds).length > 0 ? { visibleToCharacterIds: cleanTokenList(raw.visibleToCharacterIds) } : {}),
    ...(cleanTokenList(raw.keywords, 12).length > 0 ? { keywords: cleanTokenList(raw.keywords, 12) } : {}),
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

/** 距上次总结攒了多少条新消息（与 pendingEpisodeRange 统一水位口径） */
export function pendingSummaryStats(session: ChatSession, summaries: SessionSummary[]) {
  const latest = latestSummaryOf(summaries, session.id);
  const watermark = Number.isFinite(session.memoryWatermark) ? (session.memoryWatermark as number) : 0;
  const fromIndex = Math.min(
    Math.max(latest?.toIndex ?? 0, watermark, 1),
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
  /** episode = 独立分段摘要（不覆写旧卡片，推荐）；merge = 旧版滚动合并 */
  mode?: 'episode' | 'merge';
  signal?: AbortSignal;
  /** 测试注入用：替换底层非流式请求 */
  requester?: typeof requestChatCompletion;
}

export interface SessionSummaryDraft {
  content: string;
  /** 输出是否在扩容重试后仍被 max_tokens 截断（已丢弃残缺末段） */
  truncated: boolean;
  /** 是否因超出摘要字数上限而被按段裁剪（可用于提示用户一键 AI 提炼） */
  clipped?: boolean;
  /** 建议写入的卡片类型：episode 为独立分段卡片，绝不被后续摘要吞并 */
  kind?: 'episode';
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
  mode = 'merge',
  signal,
  requester,
}: SummarizeParams): Promise<SessionSummaryDraft> {
  const named = [character?.name, ...cast.map((c) => c.name)].filter(Boolean).join('、');
  const { text: dialogue, consumed } = formatMessages(messages);
  if (!dialogue.trim()) {
    throw new Error('这段剧情没有可总结的对话内容');
  }
  const charLimit = resolveSummaryCharLimit(apiConfig.summaryCharLimit);
  const systemPrompt = mode === 'episode' ? buildEpisodeSystemPrompt(charLimit) : buildSummarySystemPrompt(charLimit);
  const base = Math.max(0, fromIndex);
  const userContent =
    mode === 'episode'
      ? buildEpisodeUserPrompt({ sessionTitle: session.title, named, previousSummary, dialogue })
      : [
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

  let budget = mode === 'episode' ? Math.min(1800, summaryTokenBudget(null, charLimit)) : summaryTokenBudget(previousSummary?.content, charLimit);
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

  // 仅旧版滚动合并模式才把旧摘要段回填进缺失段；独立分段模式不抄旧内容，避免污染本段卡片
  const stillMissing = missingSections(parts);
  if (mode !== 'episode' && stillMissing.length > 0 && previousSummary?.content) {
    const oldParts = parseTextSections(previousSummary.content, 0).filter((p) =>
      stillMissing.includes(partTitle(p) as SummarySection)
    );
    parts = mergeSummaryParts(parts, oldParts);
    missing = missingSections(parts);
  }

  const rawJoinedLen = parts.join('\n\n').length;
  const content = fitSummarySections(parts, charLimit);
  return {
    content,
    // 只有补写后仍缺段才算「不完整」；缺段已补齐时对调用方就是完整摘要
    truncated: missing.length > 0,
    clipped: rawJoinedLen > charLimit,
    ...(mode === 'episode' ? { kind: 'episode' as const } : {}),
    fromIndex: base,
    toIndex: base + consumed,
    covered: consumed,
  };
}
