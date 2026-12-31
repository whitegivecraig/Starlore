/**
 * 会话事实账本：SessionFact 的清洗、去重、合并、分支切割与世界书转换。
 * 纯函数、零 React/UI 依赖，可单测；所有写操作都返回新数组，不改入参。
 */

import type { WorldbookEntry } from '../../types/index.ts';
import type {
  SessionFact,
  SessionFactKind,
  SessionFactOrigin,
  SessionFactStatus,
} from '../../types/memory.ts';
import { isAffectionVarKey, isExtContextVarKey, isMoodVarKey } from '../varDiff.ts';

/** 过滤被模型误抽成事实的内部变量键（如 `角色_好感`、`角色_心情`、`ext_ctx:*`、`__global__:*`） */
function isInternalVarFactSubject(subject: string): boolean {
  const s = subject.trim();
  if (isExtContextVarKey(s) || s.startsWith('__global__:')) return true;
  return s.includes('_') && (isAffectionVarKey(s) || isMoodVarKey(s));
}

/** 单个会话最多保留的事实条数 */
export const MAX_SESSION_FACTS = 160;
/** 事实陈述的字数上限 */
export const FACT_STATEMENT_MAX_CHARS = 120;

const KINDS: readonly SessionFactKind[] = ['item', 'place', 'entity', 'promise', 'clue'];
const STATUSES: readonly SessionFactStatus[] = ['active', 'resolved', 'superseded'];
const ORIGINS: readonly SessionFactOrigin[] = ['llm', 'guard', 'manual'];

const KIND_LABEL: Record<SessionFactKind, string> = {
  item: '关键物品',
  place: '地点',
  entity: '势力组织',
  promise: '约定承诺',
  clue: '线索',
};

function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function clipCodePoints(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join('');
}

function finiteIndex(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** 字符串数组清洗：转字符串、去空白、去重、限量 */
function cleanStringArray(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const entry = text(item);
    if (!entry || out.includes(entry)) continue;
    out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
}

/** 由 subject 生成稳定 id 词干（冲突时由调用方加后缀） */
function deriveFactId(subject: string): string {
  const slug = subject
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '');
  return `fact-${slug || 'entry'}`;
}

/**
 * 把任意脏数据收敛成一条合法的 SessionFact：
 * 非法 kind/status/origin 回落默认值，subject 限 2~24 字，别名去重 ≤6，陈述裁 120 字。
 */
export function normalizeSessionFact(raw: unknown): SessionFact | null {
  const record = asRecord(raw);
  if (!record) return null;
  const subject = clipCodePoints(text(record.subject), 24);
  if ([...subject].length < 2 || isInternalVarFactSubject(subject)) return null;

  const kind = KINDS.includes(record.kind as SessionFactKind) ? (record.kind as SessionFactKind) : 'clue';
  const status = STATUSES.includes(record.status as SessionFactStatus)
    ? (record.status as SessionFactStatus)
    : 'active';
  const origin = ORIGINS.includes(record.origin as SessionFactOrigin)
    ? (record.origin as SessionFactOrigin)
    : 'llm';

  let firstMsgIndex = finiteIndex(record.firstMsgIndex);
  let lastMsgIndex = finiteIndex(record.lastMsgIndex);
  if (lastMsgIndex < firstMsgIndex) [firstMsgIndex, lastMsgIndex] = [lastMsgIndex, firstMsgIndex];

  const visible = cleanStringArray(record.visibleToCharacterIds, Number.MAX_SAFE_INTEGER);
  const promotedEntryId = text(record.promotedEntryId);

  return {
    id: text(record.id) || deriveFactId(subject),
    kind,
    subject,
    aliases: cleanStringArray(record.aliases, 6),
    statement: clipCodePoints(text(record.statement), FACT_STATEMENT_MAX_CHARS),
    status,
    ...(record.pinned === true ? { pinned: true } : {}),
    firstMsgIndex,
    lastMsgIndex,
    ...(visible.length > 0 ? { visibleToCharacterIds: visible } : {}),
    origin,
    ...(promotedEntryId ? { promotedEntryId } : {}),
    updatedAt: finiteIndex(record.updatedAt),
  };
}

/** 淘汰打分：置顶优先保留，其次 active > resolved > superseded；同级按 updatedAt 升序保留最早的（越新越先淘汰） */
function retentionScore(fact: SessionFact): number {
  const statusScore = fact.status === 'active' ? 300 : fact.status === 'resolved' ? 200 : 100;
  return (fact.pinned ? 10000 : 0) + statusScore;
}

/**
 * 批量清洗并去重（按 subject 大小写不敏感）。
 * 超过上限时优先淘汰 superseded / resolved，同级保留最早建立的条目（越新越先淘汰），绝不淘汰 pinned。
 */
export function normalizeSessionFacts(raw: unknown): SessionFact[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const kept: SessionFact[] = [];
  for (const item of raw) {
    const fact = normalizeSessionFact(item);
    if (!fact) continue;
    const key = fact.subject.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(fact);
  }
  if (kept.length <= MAX_SESSION_FACTS) return kept;

  const ranked = kept
    .map((fact, index) => ({ fact, index }))
    .sort(
      (a, b) =>
        retentionScore(b.fact) - retentionScore(a.fact) ||
        a.fact.updatedAt - b.fact.updatedAt ||
        a.index - b.index
    );
  const survivors = new Set(ranked.slice(0, MAX_SESSION_FACTS).map((entry) => entry.index));
  return kept.filter((_, index) => survivors.has(index));
}

const factKey = (fact: Pick<SessionFact, 'subject'>): string => fact.subject.trim().toLowerCase();

/**
 * 把新事实并入既有账本：同 subject 合并（别名并集、首尾下标取极值），
 * guard 来源不得覆盖 manual/llm 已确立的陈述；新 subject 追加并生成稳定 id。
 */
export function mergeSessionFacts(
  existing: readonly SessionFact[],
  incoming: ReadonlyArray<Omit<SessionFact, 'id' | 'updatedAt'>>,
  now = Date.now()
): SessionFact[] {
  const merged = normalizeSessionFacts(existing).map((fact) => ({ ...fact }));
  const usedIds = new Set(merged.map((fact) => fact.id));
  const bySubject = new Map<string, SessionFact>();
  for (const fact of merged) bySubject.set(factKey(fact), fact);

  for (const item of incoming) {
    const next = normalizeSessionFact({ ...item, updatedAt: now });
    if (!next) continue;
    const hit = bySubject.get(factKey(next));

    if (!hit) {
      // 稳定 id：同词干已存在时顺延 -2 / -3……
      const base = deriveFactId(next.subject);
      let id = base;
      let suffix = 2;
      while (usedIds.has(id)) id = `${base}-${suffix++}`;
      usedIds.add(id);
      const created: SessionFact = { ...next, id, updatedAt: now };
      merged.push(created);
      bySubject.set(factKey(created), created);
      continue;
    }

    const incomingWins =
      !(hit.origin !== 'guard' && next.origin === 'guard') && next.statement !== '';
    const aliasPool = [...hit.aliases];
    for (const alias of next.aliases) {
      if (aliasPool.length >= 6) break;
      if (!aliasPool.includes(alias)) aliasPool.push(alias);
    }
    const visible =
      hit.visibleToCharacterIds === undefined || next.visibleToCharacterIds === undefined
        ? undefined
        : [...new Set([...hit.visibleToCharacterIds, ...next.visibleToCharacterIds])];

    Object.assign(hit, {
      kind: next.kind,
      aliases: aliasPool.slice(0, 6),
      statement: incomingWins ? next.statement : hit.statement,
      status: next.status,
      pinned: hit.pinned || next.pinned,
      firstMsgIndex: Math.min(hit.firstMsgIndex, next.firstMsgIndex),
      lastMsgIndex: Math.max(hit.lastMsgIndex, next.lastMsgIndex),
      origin: hit.origin === 'guard' && next.origin !== 'guard' ? next.origin : hit.origin,
      promotedEntryId: hit.promotedEntryId ?? next.promotedEntryId,
      updatedAt: now,
      ...(visible ? { visibleToCharacterIds: visible } : {}),
    });
    // 不保留值为 undefined 的可选键，保证重复合并的结果结构稳定可深比较
    for (const optionalKey of ['pinned', 'promotedEntryId', 'visibleToCharacterIds'] as const) {
      if (hit[optionalKey] === undefined) delete hit[optionalKey];
    }
  }
  return merged;
}

/** 按主锚点词批量改状态（大小写 / 空白不敏感），返回新数组 */
export function resolveFactsBySubjects(
  existing: readonly SessionFact[],
  subjects: readonly string[],
  nextStatus: SessionFactStatus,
  now = Date.now()
): SessionFact[] {
  const targets = new Set(subjects.map((subject) => subject.trim().toLowerCase()));
  return normalizeSessionFacts(existing).map((fact) =>
    targets.has(factKey(fact))
      ? { ...fact, status: nextStatus, updatedAt: now }
      : { ...fact }
  );
}

/** 分支切割：只保留首次出现不晚于 maxMsgIndex 的事实，并把末下标夹到分支点 */
export function sliceFactsForBranch(
  facts: readonly SessionFact[],
  maxMsgIndex: number
): SessionFact[] {
  const limit = Number.isFinite(maxMsgIndex) ? Math.max(0, Math.floor(maxMsgIndex)) : 0;
  return normalizeSessionFacts(facts)
    .filter((fact) => fact.firstMsgIndex <= limit)
    .map((fact) => ({
      ...fact,
      lastMsgIndex: Math.min(fact.lastMsgIndex, limit),
    }));
}

/** 一键晋升世界书：标题=主锚点，关键词=主锚点+别名，正文带分类标签与陈述 */
export function factToWorldbookEntry(fact: SessionFact): Omit<WorldbookEntry, 'id'> {
  return {
    title: fact.subject,
    keywords: [fact.subject, ...fact.aliases],
    alwaysActive: false,
    enabled: true,
    content: `【${KIND_LABEL[fact.kind]}】${fact.statement}`,
  };
}
