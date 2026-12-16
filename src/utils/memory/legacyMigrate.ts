/**
 * 旧存档一键迁入事实账本（零 LLM 费用）：
 *
 * 老版本只有「滚动摘要」（SessionSummary.kind 为空或 'legacy'），升级后账本空空如也，
 * 【锚点速览】没有任何卡片可展示。这里把摘要正文按句切成伪消息，复用与幕志封存
 * 完全相同的轨 A 扫描器（scanDialogueEntities）提取引号专名，直接合成 guard 事实，
 * 全程不调模型、不写网络，重复点击只补新增（按 subject 幂等）。
 *
 * 纯函数、零 React 依赖，可单测。
 */

import type { ChatMessage, SessionFact, SessionSummary } from '../../types/index.ts';
import { scanDialogueEntities } from './entityScanner.ts';
import { mergeSessionFacts } from './factStore.ts';

/** 单份摘要最多切多少段伪消息：再多也只是徒增扫描耗时，锚点上限 16 条 */
const MAX_SEGMENTS = 64;

export interface LegacySummaryMigration {
  /** 合并后的完整账本（可直接交给 updateSessionFacts） */
  facts: SessionFact[];
  /** 参与迁移的旧摘要份数 */
  summaries: number;
  /** 本次扫描出的候选锚点总数（已去重、含被既有账本挡掉的） */
  scanned: number;
  /** 相对既有账本真正新增的条数 */
  added: number;
}

/** 摘要种类为 undefined / 'legacy' 即旧版滚动摘要；episode 是已有账本的幕志，不重复扫 */
export function isLegacySummary(summary: Pick<SessionSummary, 'kind'>): boolean {
  return summary?.kind == null || summary.kind === 'legacy';
}

/** 按句末标点切段；超长时合并成更粗的段，保证扫描覆盖全文且不劈开代理对 */
function splitSegments(content: string): string[] {
  const parts = content
    .split(/(?<=[。！？；!?;\n])/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length <= MAX_SEGMENTS) return parts;
  const per = Math.ceil(parts.length / MAX_SEGMENTS);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += per) out.push(parts.slice(i, i + per).join(''));
  return out;
}

/** 伪消息下标 → 存档真实下标：按摘要覆盖区间 [fromIndex, toIndex) 线性折算并夹紧 */
function toArchiveIndex(summary: SessionSummary, segmentCount: number, msgIndex: number): number {
  const rawFrom = Number.isFinite(summary.fromIndex) ? Math.max(0, Math.floor(summary.fromIndex)) : 0;
  const rawToRaw = Number.isFinite(summary.toIndex) ? Math.floor(summary.toIndex) : rawFrom;
  const from = Math.min(rawFrom, rawToRaw);
  const to = Math.max(rawFrom, rawToRaw);
  const span = to - from;
  if (span <= 0 || segmentCount <= 1) return from;
  return Math.min(to, from + Math.round((msgIndex * span) / segmentCount));
}

/**
 * 从旧摘要提取初始事实卡片。
 *
 * @param summaries 本存档的全部摘要（内部按 sessionId + kind 过滤、按 fromIndex 升序）
 * @param sessionId 目标存档 id
 * @param existingFacts 当前账本，用于幂等去重
 */
export function migrateLegacySummaryFacts(params: {
  summaries: readonly SessionSummary[];
  sessionId: string;
  existingFacts?: readonly SessionFact[];
  now?: number;
}): LegacySummaryMigration {
  const { summaries, sessionId } = params;
  const now = params.now ?? Date.now();

  const legacy = (Array.isArray(summaries) ? summaries : [])
    .filter((s) => s && s.sessionId === sessionId && isLegacySummary(s))
    .sort((a, b) => (a.fromIndex ?? 0) - (b.fromIndex ?? 0));

  const existing = Array.isArray(params.existingFacts) ? params.existingFacts : [];
  const seen = new Set(
    existing.map((f) => String(f?.subject ?? '').trim().toLowerCase()).filter(Boolean)
  );

  const incoming: Array<Omit<SessionFact, 'id' | 'updatedAt'>> = [];
  let scanned = 0;

  for (const summary of legacy) {
    const segments = splitSegments(typeof summary.content === 'string' ? summary.content : '');
    if (segments.length === 0) continue;
    const pseudo = segments.map((content, index) => ({ index, content }));
    const hits = scanDialogueEntities(
      pseudo as unknown as ChatMessage[],
      0,
      seen
    );
    scanned += hits.length;
    for (const hit of hits) {
      const key = hit.subject.trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const at = toArchiveIndex(summary, segments.length, hit.msgIndex);
      incoming.push({
        kind: hit.kind,
        subject: hit.subject,
        aliases: hit.aliases,
        statement: hit.excerpt,
        status: 'active',
        firstMsgIndex: at,
        lastMsgIndex: at,
        ...(summary.visibleToCharacterIds && summary.visibleToCharacterIds.length > 0
          ? { visibleToCharacterIds: [...summary.visibleToCharacterIds] }
          : {}),
        origin: 'guard',
      });
    }
  }

  const before = new Set(existing.map((f) => String(f?.subject ?? '').trim().toLowerCase()));
  const merged = mergeSessionFacts(existing, incoming, now);
  const added = merged.filter(
    (fact) => !before.has(fact.subject.trim().toLowerCase())
  ).length;

  return { facts: merged, summaries: legacy.length, scanned, added };
}
