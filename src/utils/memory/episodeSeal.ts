/**
 * 不可变幕志封存（v0.6 记忆层核心）：每 EPISODE_CHUNK_MESSAGES 条新消息就地封存一幕，
 * 只喂本切片对话 + 轨 A 候选锚点 + 活跃事实 subject 简表，绝不把旧摘要交给模型重写；
 * 代码级防漏门禁把模型漏掉的锚点强制合成 guard 事实卡片。纯逻辑、零 React 依赖。
 */

import type { ApiConfig, ChatMessage, ChatSession, Character, OpenAIMessage, SessionFact, SessionFactKind, SessionSummary } from '../../types/index.ts';
import type { requestChatCompletion } from '../llmClient.ts';
import { requestTaskChatCompletion } from '../sidecarClient.ts';
import { stripNpcMarkers } from '../npcCast.ts';
import { stripPlotProgress } from '../plotPlan.ts';
import { stripSpeakerMarker } from '../speakerMarker.ts';
import { oneLine } from '../sessionMemory/shared.ts';
import { MESSAGE_CHAR_LIMIT } from '../sessionMemory/budget.ts';
import { scanDialogueEntities, type ScannedEntity } from './entityScanner.ts';
import { mergeSessionFacts, resolveFactsBySubjects } from './factStore.ts';

/** 默认每 16 条消息封存 1 幕（严格小于 20 条滑窗，消灭记忆真空带） */
export const EPISODE_CHUNK_MESSAGES = 16;
/** 单幕正文硬上限（字） */
export const EPISODE_MAX_CHARS = 460;

const DIALOGUE_BUDGET = 7000;
const SUBJECT_DIGEST_BUDGET = 300;
const KEYWORDS_LIMIT = 12;
const FACT_KINDS: readonly SessionFactKind[] = ['item', 'place', 'entity', 'promise', 'clue'];
const SEAL_SYSTEM_PROMPT = [
  '你是角色扮演剧场的「幕志封存员」。你会看到一段连续的对话切片、轨 A 扫描出的候选专名锚点、以及当前已知事实的主锚点清单。',
  '请为这一幕写一份不可变幕志，并整理事实。只输出一个 JSON 对象（不要代码块、不要解释）：',
  '{"summary":"本幕发生了什么（中文 180~380 字，必须点明关键人物/物品/地点/约定）",',
  '"factsAdd":[{"kind":"item|place|entity|promise|clue","subject":"...","aliases":["..."],"statement":"..."}],',
  '"factsResolve":["已解决或过时的旧 subject"]}',
  '规则：summary 只写本切片真实发生的事，不虚构、不抄旧设定，必须覆盖候选锚点里的关键人物/物品/地点/约定；',
  'factsAdd 只填本幕新确立或明确更新的事实，subject 用对话里的原词；factsResolve 只填本幕已经解决、作废或过时的旧事实 subject。',
].join('\n');

export interface PendingEpisodeRange { fromIndex: number; toIndex: number; messages: ChatMessage[]; count: number; }
export interface SealedEpisode { content: string; fromIndex: number; toIndex: number; covered: number; kind: 'episode'; keywords: string[]; visibleToCharacterIds?: string[]; }
export interface SealedEpisodeResult { episode: SealedEpisode; facts: SessionFact[]; guardCapturedCount: number; }
export interface SealEpisodeParams {
  apiConfig: ApiConfig; session: ChatSession; character?: Character; cast?: Character[];
  messages: ChatMessage[]; fromIndex: number; existingFacts?: readonly SessionFact[];
  signal?: AbortSignal; requester?: typeof requestChatCompletion;
}
type IncomingFact = Omit<SessionFact, 'id' | 'updatedAt'>;

/** 按码点裁断，绝不劈开代理对 */
function clipCodePoints(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('');
}

/** 待封存区间：本存档最大摘要 toIndex 与水位取大（最小 1，跳过开场白），一次最多推进一个幕团 */
export function pendingEpisodeRange(session: ChatSession, summaries: readonly SessionSummary[]): PendingEpisodeRange {
  const list = Array.isArray(session?.messages) ? session.messages : [];
  let latestTo = 0;
  for (const s of summaries ?? []) {
    if (!s || s.sessionId !== session.id || !Number.isFinite(s.toIndex)) continue;
    latestTo = Math.max(latestTo, s.toIndex);
  }
  const watermark = Number.isFinite(session.memoryWatermark) ? (session.memoryWatermark as number) : 0;
  const fromIndex = Math.min(Math.max(latestTo, watermark, 1), list.length);
  const toIndex = Math.min(fromIndex + EPISODE_CHUNK_MESSAGES, list.length);
  const messages = list.slice(fromIndex, toIndex);
  return { fromIndex, toIndex, messages, count: messages.length };
}

/** 与 summarize.formatMessages 同口径的对话清洗（不复用其私有函数，避免反向改动） */
function formatDialogue(messages: readonly ChatMessage[]): string {
  const lines: string[] = [];
  let used = 0;
  for (const msg of messages) {
    if (!msg || typeof msg.content !== 'string' || !msg.content.trim()) continue;
    const clean = oneLine(stripPlotProgress(stripNpcMarkers(stripSpeakerMarker(msg.content, true).clean, true)));
    if (!clean) continue;
    const who = msg.kind === 'directive' ? '旁白指令' : msg.role === 'user' ? `用户·${msg.personaName || '我'}` : `剧情·${msg.speakerName || '角色'}`;
    const line = `[${who}] ${clipCodePoints(clean, MESSAGE_CHAR_LIMIT)}`;
    if (lines.length > 0 && used + line.length > DIALOGUE_BUDGET) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

/** 扫描切片并把相对下标还原为存档绝对下标 */
function scanSlice(messages: readonly ChatMessage[], baseIndex: number, subjects: ReadonlySet<string>): ScannedEntity[] {
  return scanDialogueEntities(messages, 0, subjects).map((c) => ({ ...c, msgIndex: c.msgIndex + baseIndex }));
}

/** 活跃事实 subject 简表（≤300 字，仅供模型判断 resolve / update） */
function buildSubjectDigest(facts: readonly SessionFact[]): string {
  return clipCodePoints(facts.filter((f) => f.status === 'active').map((f) => f.subject.trim()).filter(Boolean).join('、'), SUBJECT_DIGEST_BUDGET);
}

function buildSealMessages(session: ChatSession, named: string, dialogue: string, candidates: readonly ScannedEntity[], digest: string): OpenAIMessage[] {
  const anchors = candidates.map((c) => `· ${c.kind}｜${c.subject}：${c.excerpt}`).join('\n') || '（无）';
  const user = [
    `存档：${session.title || session.id}`,
    named ? `已知人物：${named}` : '',
    '', '【本幕对话】', dialogue, '',
    `【轨 A 候选锚点（共 ${candidates.length} 条，务必在 summary 或 factsAdd 中覆盖）】`, anchors, '',
    '【现有活跃事实 subject（仅供判断 factsResolve / factsAdd，不要抄写）】', digest || '（暂无）',
  ].filter(Boolean).join('\n');
  return [{ role: 'system', content: SEAL_SYSTEM_PROMPT }, { role: 'user', content: user }];
}

/** 宽松清洗：剥掉 <think> 段与 ```json 围栏 */
function cleanModelRaw(raw: string): string {
  return raw
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<think\b[^>]*>[\s\S]*/i, '')
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
}

/** 宽松解析严格 JSON；失败返回 null（调用方降级为纯文本幕志，绝不丢切片） */
function parseEpisodeJson(raw: string): Record<string, unknown> | null {
  const cleaned = cleanModelRaw(raw);
  const candidates = [cleaned];
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(cleaned.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch { /* 继续尝试下一种截法 */ }
  }
  return null;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean))];
}

/** 终结语义词：同一句里锚点词与这些词共现，视为该事实被剧情推翻 / 结清 */
const TERMINAL_RE = /(失火|烧毁|烧光|歇业|关门|倒闭|塌了|坍塌|沉了|沉没|毁了|死了|取消|解除|作废|失效)/;

/**
 * 代码级推翻守卫：模型常常漏发 factsResolve（实测 qwen4b 会漏），
 * 导致「铁锚客栈失火歇业」这类状态变更永远停在 active。
 * 只在「锚点词与终结词出现在同一句」时生效，避免跨句误伤。
 */
function resolveTerminalFacts(sliceText: string, facts: readonly SessionFact[]): { facts: SessionFact[]; resolvedCount: number } {
  const sentences = sliceText.split(/[。！？；\n]/);
  let resolvedCount = 0;
  const next = facts.map((fact) => {
    if (fact.status !== 'active') return fact;
    const hit = sentences.some((s) => s.includes(fact.subject) && TERMINAL_RE.test(s));
    if (!hit) return fact;
    resolvedCount += 1;
    return { ...fact, status: 'resolved' as const };
  });
  return { facts: resolvedCount > 0 ? next : [...facts], resolvedCount };
}

/** 模型 factsAdd → 待合并事实（缺字段回落默认值，脏数据不抛错） */
function normalizeIncomingFacts(value: unknown, fromIndex: number): IncomingFact[] {
  if (!Array.isArray(value)) return [];
  const out: IncomingFact[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const subject = typeof rec.subject === 'string' ? rec.subject.trim() : '';
    if ([...subject].length < 2) continue;
    out.push({
      kind: FACT_KINDS.includes(rec.kind as SessionFactKind) ? (rec.kind as SessionFactKind) : 'clue',
      subject,
      aliases: toStringArray(rec.aliases).slice(0, 6),
      statement: clipCodePoints(typeof rec.statement === 'string' ? rec.statement.trim() : '', 120),
      status: 'active',
      firstMsgIndex: fromIndex,
      lastMsgIndex: fromIndex,
      origin: 'llm',
    });
  }
  return out;
}

/** 整幕私密隔离时取知情角色并集；只要有一条公开消息就是全场公开 */
function collectEpisodeVisibility(messages: readonly ChatMessage[]): string[] | undefined {
  const nonEmpty = messages.filter((m) => m && typeof m.content === 'string' && !!m.content.trim());
  if (nonEmpty.length === 0) return undefined;
  if (!nonEmpty.every((m) => Array.isArray(m.visibleToCharacterIds) && (m.visibleToCharacterIds?.length ?? 0) > 0)) return undefined;
  return [...new Set(nonEmpty.flatMap((m) => m.visibleToCharacterIds ?? []))];
}

function toKeywords(pool: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of pool) {
    const text = raw.trim();
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= KEYWORDS_LIMIT) break;
  }
  return out;
}

function guardFactOf(c: ScannedEntity): IncomingFact {
  return {
    kind: c.kind,
    subject: c.subject,
    aliases: c.aliases,
    statement: c.excerpt,
    status: 'active',
    firstMsgIndex: c.msgIndex,
    lastMsgIndex: c.msgIndex,
    ...(c.visibleToCharacterIds ? { visibleToCharacterIds: [...c.visibleToCharacterIds] } : {}),
    origin: 'guard',
  };
}

/**
 * 封存一幕：轨 A 扫描 → 精简 Prompt → 宽松解析 → 代码级防漏门禁 → 合并事实。
 * 任何情况下都不把旧摘要 / 旧幕全文喂给模型，也不因小模型格式抖动丢弃整个切片。
 */
export async function sealEpisode(params: SealEpisodeParams): Promise<SealedEpisodeResult> {
  const { apiConfig, session, messages, signal, requester } = params;
  const base = Number.isFinite(params.fromIndex) && params.fromIndex > 0 ? Math.floor(params.fromIndex) : 0;
  const slice = Array.isArray(messages) ? messages : [];
  const existing = params.existingFacts ?? session.memoryFacts ?? [];
  const existingSubjects = new Set(existing.map((f) => String(f?.subject ?? '').trim().toLowerCase()).filter(Boolean));

  const candidates = scanSlice(slice, base, existingSubjects);
  const visibility = collectEpisodeVisibility(slice);
  const makeEpisode = (content: string, keywords: string[]): SealedEpisode => ({
    content,
    fromIndex: base,
    toIndex: base + slice.length,
    covered: slice.length,
    kind: 'episode',
    keywords,
    ...(visibility ? { visibleToCharacterIds: visibility } : {}),
  });

  const dialogue = formatDialogue(slice);
  if (!dialogue.trim()) return { episode: makeEpisode('', toKeywords(candidates.map((c) => c.subject))), facts: mergeSessionFacts(existing, []), guardCapturedCount: 0 };

  const named = [params.character?.name, ...(Array.isArray(params.cast) ? params.cast : []).map((c) => c.name)].filter(Boolean).join('、');
  const raw = await requestTaskChatCompletion({
    apiConfig,
    task: 'summary',
    messages: buildSealMessages(session, named, dialogue, candidates, buildSubjectDigest(existing)),
    temperature: 0.25,
    maxTokens: 1200,
    signal,
    requester,
  });

  const parsed = parseEpisodeJson(raw);
  const summaryText = parsed && typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  // 解析失败：清洗后的纯文本直接当幕志（裁至硬上限），factsAdd 置空
  const content = clipCodePoints(summaryText || cleanModelRaw(raw), EPISODE_MAX_CHARS);
  const modelAdds = parsed ? normalizeIncomingFacts(parsed.factsAdd, base) : [];

  // 代码级防漏门禁：只要模型没有把它写成结构化事实，就强制合成 guard 卡片。
  // 注意 haystack 只看 factsAdd：锚点在幕志散文里被顺带提及不等于进了账本，
  // 否则幕志滚出常驻区后该锚点会从提示词里彻底消失（v0.6.0 探针实测过的真空场景）。
  const haystack = modelAdds.map((f) => `${f.subject}${f.aliases.join('')}${f.statement}`).join('\n').toLowerCase();
  const incoming = [...modelAdds];
  let guardCapturedCount = 0;
  for (const c of candidates) {
    if (haystack.includes(c.subject.toLowerCase())) continue;
    incoming.push(guardFactOf(c));
    guardCapturedCount += 1;
  }

  let facts = mergeSessionFacts(existing, incoming);
  const resolves = parsed ? toStringArray(parsed.factsResolve) : [];
  if (resolves.length > 0) facts = resolveFactsBySubjects(facts, resolves, 'resolved');

  // 状态推翻守卫：本幕正文里「锚点 + 终结词」同句共现，且模型没给 factsResolve 时兜底结清
  const terminal = resolveTerminalFacts(messages.map((m) => m.content).join('\n'), facts);
  if (terminal.resolvedCount > 0) facts = terminal.facts;

  return {
    episode: makeEpisode(content, toKeywords([...candidates.map((c) => c.subject), ...modelAdds.map((f) => f.subject)])),
    facts,
    guardCapturedCount,
  };
}

/**
 * 零费事实捕捉：不调模型，确定性扫描一个幕团窗口并合成 guard 事实卡片。
 * nextWatermark 推进到窗口末尾（不含），供下次调用继续向后捕获。
 */
export function captureGuardFactsOnly(session: ChatSession, fromIndex: number): { facts: SessionFact[]; nextWatermark: number; addedCount: number } {
  const list = Array.isArray(session?.messages) ? session.messages : [];
  const start = Math.min(Math.max(Number.isFinite(fromIndex) ? Math.floor(fromIndex) : 0, 0), list.length);
  const end = Math.min(start + EPISODE_CHUNK_MESSAGES, list.length);
  const existing = Array.isArray(session.memoryFacts) ? session.memoryFacts : [];
  const existingKeys = new Set(existing.map((f) => String(f?.subject ?? '').trim().toLowerCase()).filter(Boolean));
  const hits = scanDialogueEntities(list.slice(start, end), 0, existingKeys);
  const incoming = hits.map((c) => ({ ...guardFactOf({ ...c, msgIndex: c.msgIndex + start }) }));
  const addedCount = incoming.filter((f) => !existingKeys.has(f.subject.toLowerCase())).length;
  return { facts: mergeSessionFacts(existing, incoming), nextWatermark: end, addedCount };
}
