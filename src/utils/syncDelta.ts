import type { PersistedState } from '../store/useAppStore.ts';
import type {
  Character,
  ChatSession,
  SessionSummary,
  StarloreExtension,
  UserPersona,
  Worldbook,
} from '../types/index.ts';
import type { TextRule } from './regexRules.ts';
import { sha256Hex } from './starlorePack.ts';

export interface SessionFingerprint {
  updatedAt: number;
  messageCount: number;
  hash: string;
}

export interface SyncManifest {
  schemaVersion: 2;
  createdAt: number;
  sessions: Record<string, SessionFingerprint>;
  characters: Record<string, string>;
  worldbooks: Record<string, string>;
  personas: Record<string, string>;
  summaries: Record<string, string>;
  textRules: Record<string, string>;
  extensions: Record<string, string>;
}

export interface SyncDelta {
  schemaVersion: 2;
  format: 'starlore-sync-delta';
  exportedAt: number;
  baseCreatedAt: number | null;
  includesImages: boolean;
  sessions: ChatSession[];
  deletedSessionIds: string[];
  characters: Character[];
  deletedCharacterIds: string[];
  worldbooks: Worldbook[];
  deletedWorldbookIds: string[];
  personas: UserPersona[];
  deletedPersonaIds: string[];
  summaries: SessionSummary[];
  deletedSummaryIds: string[];
  textRules: TextRule[];
  deletedTextRuleIds: string[];
  extensions: StarloreExtension[];
  deletedExtensionIds: string[];
  activeSessionId?: string;
}

async function fingerprintMap<T extends { id: string }>(
  items: T[]
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const item of items) {
    out[item.id] = await sha256Hex(JSON.stringify(item));
  }
  return out;
}

function stripSessionImagesForSync(session: ChatSession): ChatSession {
  return {
    ...session,
    messages: session.messages.map((m) => {
      if (!m.image) return m;
      const { image: _img, ...rest } = m;
      return rest;
    }),
  };
}

export async function buildSyncManifest(
  state: PersistedState,
  includeImages = true
): Promise<SyncManifest> {
  const sessions: Record<string, SessionFingerprint> = {};
  for (const s of state.sessions) {
    const normalized = includeImages ? s : stripSessionImagesForSync(s);
    sessions[s.id] = {
      updatedAt: s.updatedAt || 0,
      messageCount: s.messages.length,
      hash: await sha256Hex(JSON.stringify(normalized)),
    };
  }

  return {
    schemaVersion: 2,
    createdAt: Date.now(),
    sessions,
    characters: await fingerprintMap(state.characters),
    worldbooks: await fingerprintMap(state.worldbooks),
    personas: await fingerprintMap(state.personas),
    summaries: await fingerprintMap(state.summaries),
    textRules: await fingerprintMap(state.textRules),
    extensions: await fingerprintMap(state.extensions ?? []),
  };
}

function diffCollection<T extends { id: string }>(
  items: T[],
  localMap: Record<string, string>,
  baseMap: Record<string, string> | undefined
): { changed: T[]; deletedIds: string[] } {
  if (!baseMap) {
    return { changed: items, deletedIds: [] };
  }
  const changed = items.filter((item) => localMap[item.id] !== baseMap[item.id]);
  const localIds = new Set(items.map((i) => i.id));
  const deletedIds = Object.keys(baseMap).filter((id) => !localIds.has(id));
  return { changed, deletedIds };
}

/**
 * 增量同步 2.0：对比本地状态与上次同步清单，只打包发生变更或删除的会话、角色、世界书与规则，
 * 避免百轮长存档每次多端同步重复传输整包历史与媒体。
 */
export async function computeSyncDelta(
  localState: PersistedState,
  baseManifest: SyncManifest | null,
  includeImages = true
): Promise<{ delta: SyncDelta; nextManifest: SyncManifest }> {
  const nextManifest = await buildSyncManifest(localState, includeImages);

  const normalizedSessions = includeImages
    ? localState.sessions
    : localState.sessions.map(stripSessionImagesForSync);

  const changedSessions = baseManifest
    ? normalizedSessions.filter((s) => {
        const prev = baseManifest.sessions[s.id];
        const curr = nextManifest.sessions[s.id];
        return !prev || prev.hash !== curr.hash || prev.updatedAt !== curr.updatedAt;
      })
    : normalizedSessions;

  const localSessionIds = new Set(localState.sessions.map((s) => s.id));
  const deletedSessionIds = baseManifest
    ? Object.keys(baseManifest.sessions).filter((id) => !localSessionIds.has(id))
    : [];

  const charDiff = diffCollection(
    localState.characters,
    nextManifest.characters,
    baseManifest?.characters
  );
  const wbDiff = diffCollection(
    localState.worldbooks,
    nextManifest.worldbooks,
    baseManifest?.worldbooks
  );
  const personaDiff = diffCollection(
    localState.personas,
    nextManifest.personas,
    baseManifest?.personas
  );
  const summaryDiff = diffCollection(
    localState.summaries,
    nextManifest.summaries,
    baseManifest?.summaries
  );
  const ruleDiff = diffCollection(
    localState.textRules,
    nextManifest.textRules,
    baseManifest?.textRules
  );
  const extDiff = diffCollection(
    localState.extensions ?? [],
    nextManifest.extensions,
    baseManifest?.extensions
  );

  return {
    delta: {
      schemaVersion: 2,
      format: 'starlore-sync-delta',
      exportedAt: Date.now(),
      baseCreatedAt: baseManifest?.createdAt ?? null,
      includesImages: includeImages,
      sessions: changedSessions,
      deletedSessionIds,
      characters: charDiff.changed,
      deletedCharacterIds: charDiff.deletedIds,
      worldbooks: wbDiff.changed,
      deletedWorldbookIds: wbDiff.deletedIds,
      personas: personaDiff.changed,
      deletedPersonaIds: personaDiff.deletedIds,
      summaries: summaryDiff.changed,
      deletedSummaryIds: summaryDiff.deletedIds,
      textRules: ruleDiff.changed,
      deletedTextRuleIds: ruleDiff.deletedIds,
      extensions: extDiff.changed,
      deletedExtensionIds: extDiff.deletedIds,
      activeSessionId: localState.activeSessionId,
    },
    nextManifest,
  };
}

function mergeById<T extends { id: string }>(
  localItems: T[],
  incomingItems: T[],
  deletedIds: string[],
  preferNewer?: (a: T, b: T) => T,
  canDelete?: (item: T) => boolean
): T[] {
  const deletedSet = new Set(deletedIds);
  const map = new Map<string, T>();
  for (const item of localItems) {
    const allowDelete = canDelete ? canDelete(item) : true;
    if (!deletedSet.has(item.id) || !allowDelete) map.set(item.id, item);
  }
  for (const item of incomingItems) {
    const existing = map.get(item.id);
    if (existing && preferNewer) {
      map.set(item.id, preferNewer(existing, item));
    } else {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

/** 将增量同步包安全合并到本地状态（保留本地未变更会话与凭据） */
export function applySyncDelta(localState: PersistedState, delta: SyncDelta): PersistedState {
  const sessions = mergeById(
    localState.sessions,
    delta.sessions,
    delta.deletedSessionIds,
    (localSess, remoteSess) =>
      (remoteSess.updatedAt || 0) >= (localSess.updatedAt || 0) ? remoteSess : localSess,
    (localSess) => (localSess.updatedAt || 0) <= (delta.baseCreatedAt || 0)
  );

  const nextActiveId =
    sessions.some((s) => s.id === localState.activeSessionId)
      ? localState.activeSessionId
      : delta.activeSessionId && sessions.some((s) => s.id === delta.activeSessionId)
        ? delta.activeSessionId
        : sessions[0]?.id ?? localState.activeSessionId;

  return {
    ...localState,
    sessions,
    activeSessionId: nextActiveId,
    characters: mergeById(localState.characters, delta.characters, delta.deletedCharacterIds),
    worldbooks: mergeById(localState.worldbooks, delta.worldbooks, delta.deletedWorldbookIds),
    personas: mergeById(localState.personas, delta.personas, delta.deletedPersonaIds),
    summaries: mergeById(localState.summaries, delta.summaries, delta.deletedSummaryIds),
    textRules: mergeById(localState.textRules, delta.textRules, delta.deletedTextRuleIds),
    extensions: mergeById(
      localState.extensions ?? [],
      delta.extensions,
      delta.deletedExtensionIds
    ),
  };
}

export interface SyncDeltaSummary {
  sessions: number;
  characters: number;
  worldbooks: number;
  personas: number;
  summaries: number;
  textRules: number;
  extensions: number;
  deleted: number;
  includesImages: boolean;
  baseCreatedAt: number | null;
}

/** 供同步弹窗展示「仅传 N 个变更会话」等徽标信息 */
export function summarizeSyncDelta(delta: SyncDelta): SyncDeltaSummary {
  return {
    sessions: delta.sessions.length,
    characters: delta.characters.length,
    worldbooks: delta.worldbooks.length,
    personas: delta.personas.length,
    summaries: delta.summaries.length,
    textRules: delta.textRules.length,
    extensions: delta.extensions.length,
    deleted:
      delta.deletedSessionIds.length +
      delta.deletedCharacterIds.length +
      delta.deletedWorldbookIds.length +
      delta.deletedPersonaIds.length +
      delta.deletedSummaryIds.length +
      delta.deletedTextRuleIds.length +
      delta.deletedExtensionIds.length,
    includesImages: delta.includesImages,
    baseCreatedAt: delta.baseCreatedAt,
  };
}
