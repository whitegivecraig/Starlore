/**
 * 跨存档共享记忆：世界观编年史、候选存档排序 / 时间线关系判定、
 * inspectWorldMemory 结构化检测与 worldMemoryText 文本封装。
 * 行为与原 sessionMemory.ts 完全一致。
 */

import type { Character, ChatSession, SessionSummary, Worldbook } from '../../types/index.ts';
import { clipSentence, extractSectionBody } from './shared.ts';
import { clipSummaryText } from './budget.ts';
import { latestSummaryOf } from './summarize.ts';

const SHARED_SUMMARY_LIMIT = 900;
const SHARED_TOTAL_BUDGET = 2600;
const SHARED_MAX_SESSIONS = 4;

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
