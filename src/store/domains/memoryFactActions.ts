import type { SessionFact, Worldbook } from '../../types/index.ts';
import { uid } from '../../utils/id.ts';
import { factToWorldbookEntry, normalizeSessionFacts } from '../../utils/memory/factStore.ts';
import type { PersistedState } from '../useAppStore.ts';

/**
 * 用 updater 重算指定会话的事实账本并写回状态；watermark 与 factScanCursor 仅在合法时各自写入。
 * 所有写操作都返回新状态，不改入参。
 */
export function updateSessionFactsInState(
  prev: PersistedState,
  sessionId: string,
  updater: (facts: SessionFact[]) => SessionFact[],
  watermark?: number,
  factScanCursor?: number
): PersistedState {
  const session = prev.sessions.find((s) => s.id === sessionId);
  if (!session) return prev;
  const facts = normalizeSessionFacts(updater(Array.isArray(session.memoryFacts) ? session.memoryFacts : []));
  const toValidCursor = (val?: number): number | undefined =>
    typeof val === 'number' && Number.isFinite(val) && val > 0 ? Math.floor(val) : undefined;
  const mark = toValidCursor(watermark);
  const cursor = toValidCursor(factScanCursor);
  const sessions = prev.sessions.map((s) => {
    if (s.id !== sessionId) return s;
    const next = { ...s };
    if (facts.length > 0) next.memoryFacts = facts;
    else delete next.memoryFacts;
    if (mark !== undefined) next.memoryWatermark = mark;
    if (cursor !== undefined) next.factScanCursor = cursor;
    return { ...next, updatedAt: Date.now() };
  });
  return { ...prev, sessions };
}

/**
 * 把一条会话事实晋升成世界书条目：优先写进当前存档绑定的世界书，
 * 未绑定则找角色默认世界书，都没有就新建「剧情设定」并绑定到该存档。
 * 已有 promotedEntryId 且条目仍在时幂等返回，不重复建条目。
 */
export function promoteFactToWorldbookInState(
  prev: PersistedState,
  sessionId: string,
  factId: string
): { state: PersistedState; entryId: string | null } {
  const session = prev.sessions.find((s) => s.id === sessionId);
  const fact = normalizeSessionFacts(session?.memoryFacts).find((f) => f.id === factId);
  if (!session || !fact) return { state: prev, entryId: null };

  if (
    fact.promotedEntryId &&
    prev.worldbooks.some((w) => w.entries.some((e) => e.id === fact.promotedEntryId))
  ) {
    return { state: prev, entryId: fact.promotedEntryId };
  }

  const character = prev.characters.find((c) => c.id === session.characterId);
  const target =
    prev.worldbooks.find((w) => w.id === (session.worldbookId ?? character?.worldbookId)) ??
    prev.worldbooks[0];
  const entry = { id: uid('loc'), ...factToWorldbookEntry(fact) };

  let worldbooks: Worldbook[];
  let createdBookId: string | null = null;
  if (target) {
    worldbooks = prev.worldbooks.map((w) =>
      w.id === target.id ? { ...w, entries: [...w.entries, entry] } : w
    );
  } else {
    createdBookId = uid('wb');
    worldbooks = [
      ...prev.worldbooks,
      {
        id: createdBookId,
        name: '剧情设定',
        description: '由会话事实晋升而来的设定条目',
        globalLore: '',
        entries: [entry],
      },
    ];
  }

  const sessions = prev.sessions.map((s) => {
    if (s.id !== sessionId) return s;
    return {
      ...s,
      memoryFacts: (s.memoryFacts ?? []).map((f) =>
        f.id === factId ? { ...f, promotedEntryId: entry.id } : f
      ),
      ...(createdBookId ? { worldbookId: createdBookId } : {}),
      updatedAt: Date.now(),
    };
  });

  return { state: { ...prev, worldbooks, sessions }, entryId: entry.id };
}
