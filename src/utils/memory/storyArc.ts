/**
 * 剧情弧分层归档（v0.7.0 M1 记忆引擎 3.0）
 *
 * 将大量已封存的幕志（episode）按固定幕数（默认 8 幕 = 128 条消息）聚合为紧凑的
 * 不可变「剧情弧（StoryArc）」，使千轮/万轮长剧的常驻上下文始终维持在可控预算内。
 */

import type { SessionFact, SessionSummary } from '../../types/index.ts';

export const DEFAULT_EPISODES_PER_ARC = 8;
export const DEFAULT_ARC_DIGEST_MAX_CHARS = 240;

export type FactImportance = 'core' | 'normal' | 'ephemeral';

export interface StoryArc {
  id: string;
  sessionId: string;
  arcIndex: number;
  fromIndex: number;
  toIndex: number;
  episodeIds: string[];
  digest: string;
  /** 覆盖的锚点主词（去重） */
  anchorSubjects: string[];
}

/** 评估一条事实的重要性层级（兼容旧版无 importance 字段的 SessionFact） */
export function classifyFactImportance(fact: SessionFact): FactImportance {
  if (fact.pinned) return 'core';
  if (fact.status === 'superseded') return 'ephemeral';
  if (fact.kind === 'promise' || fact.kind === 'entity') return 'core';
  if (fact.status === 'resolved') return 'ephemeral';
  return 'normal';
}

function clipText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

/**
 * 将已封存的幕志（按消息序号升序）聚合成剧情弧；
 * 仅归档完整成组的旧幕，保留尾部未满一组的最新幕志继续独立展示。
 */
export function buildStoryArcs(
  summaries: readonly SessionSummary[],
  sessionId: string,
  facts: readonly SessionFact[] = [],
  opts: { episodesPerArc?: number; maxDigestChars?: number } = {}
): StoryArc[] {
  const perArc = Math.max(2, opts.episodesPerArc ?? DEFAULT_EPISODES_PER_ARC);
  const maxDigestChars = Math.max(60, opts.maxDigestChars ?? DEFAULT_ARC_DIGEST_MAX_CHARS);
  const episodes = (summaries ?? [])
    .filter((s) => s && s.sessionId === sessionId && s.kind !== 'legacy' && s.content.trim())
    .sort((a, b) => a.toIndex - b.toIndex || a.createdAt - b.createdAt);

  const arcCount = Math.floor(episodes.length / perArc);
  const arcs: StoryArc[] = [];
  for (let i = 0; i < arcCount; i += 1) {
    const slice = episodes.slice(i * perArc, (i + 1) * perArc);
    const fromIndex = slice[0].fromIndex;
    const toIndex = slice[slice.length - 1].toIndex;
    const perEpBudget = Math.max(24, Math.floor(maxDigestChars / slice.length));
    const digest = clipText(
      slice.map((ep) => clipText(ep.content, perEpBudget)).join(' / '),
      maxDigestChars
    );
    const anchorSet = new Set<string>();
    for (const fact of facts) {
      if (!fact || !fact.subject) continue;
      if (fact.firstMsgIndex <= toIndex && fact.lastMsgIndex >= fromIndex) {
        anchorSet.add(fact.subject.trim());
      }
    }
    arcs.push({
      id: `arc-${sessionId}-${i + 1}`,
      sessionId,
      arcIndex: i + 1,
      fromIndex,
      toIndex,
      episodeIds: slice.map((ep) => ep.id),
      digest,
      anchorSubjects: Array.from(anchorSet).slice(0, 12),
    });
  }
  return arcs;
}

/** 格式化剧情弧速览段落（带硬字数预算，从最新弧倒序优先保留） */
export function formatStoryArcSection(
  arcs: readonly StoryArc[],
  maxChars = 600
): string {
  if (!arcs || arcs.length === 0 || maxChars <= 0) return '';
  const lines: string[] = [];
  let used = 0;
  for (let i = arcs.length - 1; i >= 0; i -= 1) {
    const arc = arcs[i];
    const anchors = arc.anchorSubjects.length > 0 ? `（${arc.anchorSubjects.slice(0, 6).join('、')}）` : '';
    const line = `- 第${arc.arcIndex}卷 [#${arc.fromIndex}-${arc.toIndex}]${anchors}：${arc.digest}`;
    if (used + line.length + 1 > maxChars && lines.length > 0) break;
    lines.unshift(line);
    used += line.length + 1;
  }
  return lines.length > 0 ? `【往期剧情弧速览】\n${lines.join('\n')}` : '';
}
