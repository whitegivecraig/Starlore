/**
 * 摘要去重、包含度判定、重复快照吸收、往期幕纲要与旧摘要折叠。
 * 行为与原 sessionMemory.ts 完全一致。
 */

import type { SessionSummary } from '../../types/index.ts';
import { clipSentence, extractSectionBody, normalizeFactLine, sentenceSimilarity } from './shared.ts';
import { clipSummaryText, resolveSummaryCharLimit, SUMMARY_CHAR_LIMIT } from './budget.ts';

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
  // 不可变幕志（episode）是历史里程碑，绝不与任何摘要互相吸收
  if (previous.kind === 'episode' || next.kind === 'episode') return null;
  // 水位不许回退：新摘要覆盖到的位置必须不早于旧摘要
  if (next.toIndex < previous.toIndex) return null;
  // 零增量复读：区间变大了，但正文没有明显变长、且没有超出旧摘要的新句子时，
  // 说明新快照只是把旧摘要又抄了一遍——此时吞掉会永久掩埋漏总结的新消息。
  const prevText = previous.content.trim();
  const nextText = next.content.trim();
  const grew = nextText.length > prevText.length + Math.max(4, Math.ceil(prevText.length * 0.05));
  if (!grew && next.toIndex > previous.toIndex) {
    const identical = normalizeFactLine(nextText) === normalizeFactLine(prevText);
    if (identical || summaryContainment(nextText, prevText) >= 0.95) return null;
  }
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
