/**
 * 深层召回过滤与查询扩展（v0.6.0 P4）
 *
 * 纯逻辑、零 React 依赖，被 hybridMemory / ragMemory 共用：
 * - 战争迷雾可见性判定；solo 单线隔离判定；
 * - 用 session.memoryFacts 的别名把「换个说法」扩展成主锚点词；
 * - 挑出不在常驻区（最近 2 幕之外）的往期幕志，供 BM25 / FTS5 深层召回。
 */

import type { SessionFact, SessionSummary } from '../../types/index.ts';

/** 单条事实最多向查询串追加的词数（含主锚点词），避免查询稀释 */
const MAX_APPENDED_TERMS = 6;
/** 常驻区保留的最近幕志数量，更早的才进深层召回索引 */
const RESIDENT_EPISODE_COUNT = 2;

/** 空 visibleTo / 未传目标角色都视为全场公开；非空白名单必须包含目标角色 */
export function isVisibleToTarget(
  visibleTo: readonly string[] | undefined,
  targetCharacterId?: string
): boolean {
  if (!targetCharacterId) return true;
  if (!visibleTo || visibleTo.length === 0) return true;
  return visibleTo.includes(targetCharacterId);
}

/** solo 单线隔离：带 personaId 且不是当前面具的发言过滤掉；无 personaId（主角/用户）始终放行 */
export function isAllowedInScene(
  msgPersonaId: string | undefined,
  sceneMode?: 'multi' | 'solo',
  activePersonaId?: string
): boolean {
  if (sceneMode !== 'solo') return true;
  if (!msgPersonaId) return true;
  return msgPersonaId === activePersonaId;
}

/**
 * 用会话事实账本扩展查询串：问句命中某条可见事实的 subject 或任一 aliases 时，
 * 把该事实的 subject 与核心别名并进查询（最多追加 6 个词），让 FTS5 / BM25
 * 能精准捞回只写了主锚点词的早期幕志与原文。
 */
export function expandRecallQueryWithFacts(
  queryText: string,
  facts: readonly SessionFact[] | undefined,
  targetCharacterId?: string
): string {
  const base = (queryText ?? '').trim();
  if (!base || !facts || facts.length === 0) return base;
  const lower = base.toLowerCase();
  const additions: string[] = [];
  const seen = new Set<string>();

  const push = (term: string) => {
    const value = term.trim();
    if (!value) return;
    const key = value.toLowerCase();
    if (seen.has(key) || lower.includes(key)) return;
    seen.add(key);
    additions.push(value);
  };

  for (const fact of facts) {
    if (additions.length >= MAX_APPENDED_TERMS) break;
    if (!fact || !isVisibleToTarget(fact.visibleToCharacterIds, targetCharacterId)) continue;
    const subject = (fact.subject ?? '').trim();
    const aliases = Array.isArray(fact.aliases) ? fact.aliases : [];
    const hit =
      (subject.length > 0 && lower.includes(subject.toLowerCase())) ||
      aliases.some((alias) => !!alias && lower.includes(alias.toLowerCase()));
    if (!hit) continue;
    push(subject);
    for (const alias of aliases) {
      if (additions.length >= MAX_APPENDED_TERMS) break;
      push(alias);
    }
  }

  const extra = additions.slice(0, MAX_APPENDED_TERMS);
  return extra.length > 0 ? `${base} ${extra.join(' ')}` : base;
}

/**
 * 挑出本存档已封存、不在常驻区的往期幕志（最近 2 幕之外），并做战争迷雾过滤。
 * 它们会单独进 FTS5 / BM25 深层召回，避免和常驻最近 2 幕重复注入。
 */
export function pickArchivedSummariesForRecall(
  summaries: readonly SessionSummary[],
  sessionId: string,
  targetCharacterId?: string
): SessionSummary[] {
  const episodes = (summaries ?? [])
    .filter((s) => s && s.sessionId === sessionId && s.content.trim())
    // episode 是幕志；未标 kind 的旧数据按幕志兼容，显式 legacy 滚动摘要排除
    .filter((s) => s.kind !== 'legacy')
    .sort((a, b) => a.toIndex - b.toIndex || a.createdAt - b.createdAt);
  return episodes
    .slice(0, Math.max(0, episodes.length - RESIDENT_EPISODE_COUNT))
    .filter((s) => isVisibleToTarget(s.visibleToCharacterIds, targetCharacterId));
}
