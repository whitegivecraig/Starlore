import type { Character, StarloreExtension, Worldbook } from '../types/index.ts';
import type { TextRule } from './regexRules.ts';
import { readUiPrefJson, writeUiPref, type StorageLike } from './uiPrefs.ts';
import type { StarlorePack, StarlorePackSchemaVersion } from './starlorePack.ts';

export const INSTALLED_PACK_LEDGER_KEY = 'starlore.packs.ledger.v2';

export interface InstalledPackEntities {
  characterIds: string[];
  worldbookIds: string[];
  textRuleIds: string[];
  extensionIds: string[];
  appliedCustomTheme?: boolean;
  appliedUiSkinId?: string;
}

export interface InstalledPackRecord {
  packId: string;
  name: string;
  version?: string;
  schemaVersion: StarlorePackSchemaVersion;
  installedAt: number;
  entities: InstalledPackEntities;
}

export interface PackEntityStore {
  characters: Character[];
  worldbooks: Worldbook[];
  textRules: TextRule[];
  extensions: StarloreExtension[];
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/** 构造已安装模组包台账记录（纯函数，不修改 PersistedState） */
export function buildInstalledPackRecord(
  pack: StarlorePack,
  options?: {
    packId?: string;
    version?: string;
    installedAt?: number;
    entityIds?: Partial<InstalledPackEntities>;
  }
): InstalledPackRecord {
  const packId = options?.packId?.trim() || pack.id?.trim() || pack.name.trim() || 'starlorepack';
  const version = options?.version?.trim() || pack.version?.trim();
  const appliedCustomTheme = options?.entityIds?.appliedCustomTheme ?? Boolean(pack.customTheme);
  const appliedUiSkinId = options?.entityIds?.appliedUiSkinId ?? pack.uiSkinId;

  return {
    packId,
    name: pack.name,
    ...(version ? { version } : {}),
    schemaVersion: pack.schemaVersion === 2 ? 2 : 1,
    installedAt: options?.installedAt ?? Date.now(),
    entities: {
      characterIds: uniqueStrings(
        options?.entityIds?.characterIds ?? pack.characters.map((c) => c.id)
      ),
      worldbookIds: uniqueStrings(
        options?.entityIds?.worldbookIds ?? pack.worldbooks.map((w) => w.id)
      ),
      textRuleIds: uniqueStrings(
        options?.entityIds?.textRuleIds ?? pack.textRules.map((r) => r.id)
      ),
      extensionIds: uniqueStrings(
        options?.entityIds?.extensionIds ?? pack.extensions.map((e) => e.id)
      ),
      ...(appliedCustomTheme ? { appliedCustomTheme: true } : {}),
      ...(appliedUiSkinId ? { appliedUiSkinId } : {}),
    },
  };
}

/** 按包卸载台账记录的实体（纯函数，返回新对象与各类型移除计数） */
export function removeInstalledPackEntities<T extends Partial<PackEntityStore>>(
  store: T,
  record: InstalledPackRecord
): {
  next: T;
  removed: { characters: number; worldbooks: number; textRules: number; extensions: number };
} {
  const charIds = new Set(record.entities.characterIds);
  const wbIds = new Set(record.entities.worldbookIds);
  const ruleIds = new Set(record.entities.textRuleIds);
  const extIds = new Set(record.entities.extensionIds);

  const next: T = { ...store };
  const removed = { characters: 0, worldbooks: 0, textRules: 0, extensions: 0 };

  if (Array.isArray(store.characters)) {
    const kept = store.characters.filter((item) => !charIds.has(item.id));
    removed.characters = store.characters.length - kept.length;
    next.characters = kept;
  }
  if (Array.isArray(store.worldbooks)) {
    const kept = store.worldbooks.filter((item) => !wbIds.has(item.id));
    removed.worldbooks = store.worldbooks.length - kept.length;
    next.worldbooks = kept;
  }
  if (Array.isArray(store.textRules)) {
    const kept = store.textRules.filter((item) => !ruleIds.has(item.id));
    removed.textRules = store.textRules.length - kept.length;
    next.textRules = kept;
  }
  if (Array.isArray(store.extensions)) {
    const kept = store.extensions.filter((item) => !extIds.has(item.id));
    removed.extensions = store.extensions.length - kept.length;
    next.extensions = kept;
  }

  return { next, removed };
}

/** 独立存储台账（复用 uiPrefs 本机偏好存储，绝不扩展 PersistedState） */
export function readInstalledPackLedger(
  storage?: StorageLike | null
): Record<string, InstalledPackRecord> {
  const raw = readUiPrefJson<unknown>(INSTALLED_PACK_LEDGER_KEY, null, storage);
  if (!isPlainRecord(raw)) return {};
  const out: Record<string, InstalledPackRecord> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isUnsafeKey(key) || !isPlainRecord(value) || !isPlainRecord(value.entities)) continue;
    const entities = value.entities;
    out[key] = {
      packId: typeof value.packId === 'string' && value.packId.trim() ? value.packId.trim() : key,
      name: typeof value.name === 'string' ? value.name : key,
      ...(typeof value.version === 'string' && value.version.trim()
        ? { version: value.version.trim() }
        : {}),
      schemaVersion: value.schemaVersion === 2 ? 2 : 1,
      installedAt: typeof value.installedAt === 'number' ? value.installedAt : 0,
      entities: {
        characterIds: Array.isArray(entities.characterIds)
          ? uniqueStrings(entities.characterIds as string[])
          : [],
        worldbookIds: Array.isArray(entities.worldbookIds)
          ? uniqueStrings(entities.worldbookIds as string[])
          : [],
        textRuleIds: Array.isArray(entities.textRuleIds)
          ? uniqueStrings(entities.textRuleIds as string[])
          : [],
        extensionIds: Array.isArray(entities.extensionIds)
          ? uniqueStrings(entities.extensionIds as string[])
          : [],
        ...(entities.appliedCustomTheme ? { appliedCustomTheme: true } : {}),
        ...(typeof entities.appliedUiSkinId === 'string'
          ? { appliedUiSkinId: entities.appliedUiSkinId }
          : {}),
      },
    };
  }
  return out;
}

export function writeInstalledPackLedger(
  ledger: Record<string, InstalledPackRecord>,
  storage?: StorageLike | null
): boolean {
  return writeUiPref(INSTALLED_PACK_LEDGER_KEY, JSON.stringify(ledger), storage);
}

export function upsertInstalledPackRecord(
  record: InstalledPackRecord,
  storage?: StorageLike | null
): Record<string, InstalledPackRecord> {
  const next = { ...readInstalledPackLedger(storage), [record.packId]: record };
  writeInstalledPackLedger(next, storage);
  return next;
}

export function deleteInstalledPackRecord(
  packId: string,
  storage?: StorageLike | null
): Record<string, InstalledPackRecord> {
  const next = { ...readInstalledPackLedger(storage) };
  delete next[packId];
  writeInstalledPackLedger(next, storage);
  return next;
}
