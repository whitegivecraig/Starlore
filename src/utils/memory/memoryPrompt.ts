/**
 * 硬预算稳态「永恒记忆」提示词组装（v0.6 记忆层）。
 *
 * 取代递归重写的滚动摘要：只注入最近 RECENT_EPISODES_KEEP 幕不可变幕志 +
 * 常驻事实索引 + 按需触发的事实详情；没有 episode 的旧存档优雅回退到 legacy 摘要。
 * 每段都有字符预算，总长严格封顶 2,300 字（外部 RAG 另留 900，总记忆永远 ≤3,200）。
 * 纯逻辑、零 React 依赖。
 */

import type { SessionFact, SessionSummary } from '../../types/index.ts';
import { clipSentence } from '../sessionMemory/shared.ts';
import { localMemoryText } from '../sessionMemory/summarize.ts';
import { buildStoryArcs, formatStoryArcSection } from './storyArc.ts';
import { buildFactRecallIndex, matchFactsWithIndex, type RecallIndex } from './recallIndex.ts';

const factIndexCache = new WeakMap<readonly SessionFact[], RecallIndex>();

function getFactRecallIndex(facts: readonly SessionFact[]): RecallIndex {
  let idx = factIndexCache.get(facts);
  if (!idx) {
    idx = buildFactRecallIndex(facts);
    factIndexCache.set(facts, idx);
  }
  return idx;
}

export const RECENT_EPISODES_KEEP = 2;
export const EPISODES_BUDGET_CHARS = 900;
export const FACT_INDEX_BUDGET_CHARS = 500;
export const FACT_DETAIL_BUDGET_CHARS = 800;
/** 最终拼接硬上限（字） */
export const EVER_MEMORY_HARD_CAP = 2300;

const KIND_LABEL: Record<SessionFact['kind'], string> = {
  item: '关键物品', place: '地点', entity: '势力组织', promise: '约定承诺', clue: '线索',
};
const STATUS_LABEL: Record<SessionFact['status'], string> = {
  active: '活跃', resolved: '已解决', superseded: '已废弃',
};

export interface EverMemoryStats {
  episodeCount: number;
  injectedEpisodes: number;
  activeFactCount: number;
  pinnedFactCount: number;
  triggeredFactCount: number;
  legacyIncluded: boolean;
  totalChars: number;
}

export interface BuildEverMemorySectionParams {
  summaries: readonly SessionSummary[];
  sessionId: string;
  facts?: readonly SessionFact[];
  recentMessages: readonly { content: string }[];
  targetCharacterId?: string;
}

/** 按码点裁断，绝不劈开代理对 */
function clipCodePoints(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('');
}

/** 战争迷雾：target 为空看全部；白名单非空时必须包含 target */
function isVisibleTo(visibleTo: readonly string[] | undefined, target: string): boolean {
  if (!target) return true;
  if (!Array.isArray(visibleTo) || visibleTo.length === 0) return true;
  return visibleTo.includes(target);
}

/** 同一事实是否已被近期对话点名（subject 或任一 aliases，大小写不敏感） */
function isTriggered(fact: SessionFact, recentText: string): boolean {
  const needles = [fact.subject, ...fact.aliases]
    .map((n) => String(n ?? '').trim().toLowerCase())
    .filter((n) => n.length >= 2);
  return needles.some((n) => recentText.includes(n));
}

/** 把若干行按预算累加，超出即止（不硬截半行） */
function fitLines(lines: readonly string[], budget: number): { text: string; used: number; count: number } {
  let used = 0;
  let count = 0;
  const kept: string[] = [];
  for (const line of lines) {
    if (used + line.length + 1 > budget) break;
    kept.push(line);
    used += line.length + 1;
    count += 1;
  }
  return { text: kept.join('\n'), used, count };
}

/**
 * 组装永恒记忆段落。硬上限封顶形成平台期：幕志只留最近 2 幕、事实只留索引与按需详情，
 * 总长严格 ≤ EVER_MEMORY_HARD_CAP。旧存档（只有 legacy 摘要）100% 向后兼容。
 */
export function buildEverMemorySection(params: BuildEverMemorySectionParams): { text: string; stats: EverMemoryStats } {
  const { summaries, sessionId, recentMessages } = params;
  const facts = params.facts
    ? params.facts.filter((f): f is SessionFact => !!f && typeof f.subject === 'string')
    : [];
  const target = typeof params.targetCharacterId === 'string' ? params.targetCharacterId.trim() : '';
  const own = (summaries ?? [])
    .filter((s) => s && s.sessionId === sessionId && !!s.content.trim())
    .sort((a, b) => a.toIndex - b.toIndex || a.createdAt - b.createdAt);

  // 1) 战争迷雾过滤：私密幕志 / 私密事实对不知情角色完全不可见
  const episodes = own.filter((s) => s.kind === 'episode' && isVisibleTo(s.visibleToCharacterIds, target));
  const legacyPool = own.filter((s) => s.kind !== 'episode' && isVisibleTo(s.visibleToCharacterIds, target));
  const activeFacts = facts.filter((f) => f.status === 'active' && isVisibleTo(f.visibleToCharacterIds, target));

  // 2) 幕志段：按 toIndex 升序取最后 RECENT_EPISODES_KEEP 幕；无 episode 时回退 legacy
  const sections: string[] = [];
  let injectedEpisodes = 0;
  let used = 0;
  const blocks: string[] = [];
  episodes.slice(-RECENT_EPISODES_KEEP).forEach((ep, i) => {
    const header = `【幕 ${i + 1}｜#${ep.fromIndex}-${ep.toIndex}】`;
    const allow = EPISODES_BUDGET_CHARS - used - header.length - 3;
    if (allow <= 0) return;
    const body = clipSentence(ep.content.trim(), allow);
    blocks.push(`${header}\n${body}`);
    used += header.length + 1 + body.length + 2;
    injectedEpisodes += 1;
  });
  let legacyIncluded = false;
  if (blocks.length > 0) {
    sections.push(`【近期幕志】\n${blocks.join('\n\n')}`);
  } else if (legacyPool.length > 0) {
    const legacy = clipSentence(localMemoryText(legacyPool[legacyPool.length - 1], legacyPool), EPISODES_BUDGET_CHARS);
    if (legacy) {
      sections.push(legacy);
      legacyIncluded = true;
    }
  }

  const compareFacts = (a: SessionFact, b: SessionFact): number =>
    (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)
    || (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1)
    || (b.origin !== 'guard' ? 1 : 0) - (a.origin !== 'guard' ? 1 : 0)
    || b.lastMsgIndex - a.lastMsgIndex;

  // 3) 常驻事实索引段：pinned → 非 guard → 最近命中，每条压成单行
  const sorted = [...activeFacts].sort(compareFacts);
  const indexFit = fitLines(sorted.map((f) => `· ${f.subject}（${KIND_LABEL[f.kind]}）：${clipCodePoints(f.statement, 28)}`), FACT_INDEX_BUDGET_CHARS);
  if (indexFit.text) sections.push(`【常驻事实索引】\n${indexFit.text}`);

  // 4) 按需触发事实详情段：扫描最近 4 条消息（小写），大账本走倒排索引预筛，再精确校验 subject / aliases
  const recentText = recentMessages.slice(-4).map((m) => String(m?.content ?? '').toLowerCase()).join('\n');
  let candidateFacts: readonly SessionFact[] = facts;
  if (facts.length > 24 && params.facts) {
    const hits = matchFactsWithIndex(getFactRecallIndex(params.facts), recentText, 32);
    const hitIds = new Set(hits.map((h) => h.id));
    candidateFacts = facts.filter((f) => hitIds.has(f.id));
  }
  const triggered = candidateFacts
    .filter((f) => (f.status === 'active' || f.status === 'resolved') && isVisibleTo(f.visibleToCharacterIds, target))
    .filter((f) => isTriggered(f, recentText))
    .filter((f, i, arr) => arr.findIndex((g) => g.id === f.id) === i)
    .sort(compareFacts);
  const detailFit = fitLines(triggered.map((f) => `· ${f.subject}（${KIND_LABEL[f.kind]}·${STATUS_LABEL[f.status]}）：${f.statement}`), FACT_DETAIL_BUDGET_CHARS);
  if (detailFit.text) sections.push(`【相关事实详情】\n${detailFit.text}`);

  // 5) 已入账锚点速览：active + resolved 主锚点词按优先级列出（在剩余预算内），
  //    保证它们即使滚出上下文窗口、且当前查询无词面重合，也始终出现在提示词里。
  //    被模型误判「已解决」的锚点尤其需要留在速览里，否则会从提示词彻底消失。
  const base = sections.join('\n\n');
  const rosterHeader = '【锚点速览】';
  const rosterAllow = EVER_MEMORY_HARD_CAP - base.length - (base ? 2 : 0) - rosterHeader.length;
  if (rosterAllow > 4) {
    const rosterFacts = facts
      .filter((f) => (f.status === 'active' || f.status === 'resolved') && isVisibleTo(f.visibleToCharacterIds, target))
      .sort(compareFacts);
    const rosterBody = clipCodePoints([...new Set(rosterFacts.map((f) => f.subject))].join('、'), rosterAllow);
    if (rosterBody) sections.push(`${rosterHeader}${rosterBody}`);
  }

  // 6) 往期剧情弧速览：仅在锚点速览之后的剩余预算内附紧凑剧情弧（不挤占锚点）
  const archivedEpisodes = episodes.slice(0, Math.max(0, episodes.length - RECENT_EPISODES_KEEP));
  if (archivedEpisodes.length >= 8) {
    const usedAfterRoster = sections.join('\n\n').length;
    const arcAllow = Math.min(360, EVER_MEMORY_HARD_CAP - usedAfterRoster - 2);
    if (arcAllow >= 80) {
      const arcText = formatStoryArcSection(buildStoryArcs(archivedEpisodes, sessionId, facts), arcAllow);
      if (arcText) sections.push(arcText);
    }
  }

  // 6) 总长严格封顶：各段预算合计 2,200，加上段头间隔与速览仍 ≤ 2,300
  let text = sections.join('\n\n');
  if (text.length > EVER_MEMORY_HARD_CAP) text = clipSentence(text, EVER_MEMORY_HARD_CAP);

  return {
    text,
    stats: {
      episodeCount: episodes.length,
      injectedEpisodes,
      activeFactCount: activeFacts.length,
      pinnedFactCount: activeFacts.filter((f) => f.pinned).length,
      triggeredFactCount: triggered.length,
      legacyIncluded,
      totalChars: text.length,
    },
  };
}
