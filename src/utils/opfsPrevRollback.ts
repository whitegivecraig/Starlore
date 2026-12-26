/**
 * 从 OPFS 私有镜像的「上一版」（.prev.json）还原出一份状态（v0.7.4 M1）。
 *
 * 轮转规则在 shardPrevVault.ts：某个分片有 .prev 就用 .prev，没有就用当前版本
 * （说明这个分片在上一版和现在之间没变过）；上一版 meta 里没有的会话不还原。
 */

import type { PersistedState } from '../store/useAppStore.ts';
import type { ChatSession } from '../types/index.ts';
import type { VaultMetaPayload } from './localVault.ts';
import {
  getOpfsRootDir,
  isOpfsAvailable,
  readTextFile,
  sanitizeShardId,
  type OpfsDirectoryLike,
} from './opfsVault.ts';
import { prevShardName, selectRollbackPlan } from './shardRotation.ts';
import { readShardPreferPrev } from './shardPrevVault.ts';

export interface PrevSnapshot {
  state: Partial<PersistedState>;
  ts: number;
}

export interface PrevInfo {
  exists: boolean;
  ts: number | null;
}

/** 上一版 meta 是否存在 + 它的时间戳（回滚按钮据此置灰 / 显示时间） */
export async function getOpfsPrevInfo(customRoot?: OpfsDirectoryLike): Promise<PrevInfo> {
  if (!customRoot && !isOpfsAvailable()) return { exists: false, ts: null };
  const dirs = await getOpfsRootDir(customRoot, false);
  if (!dirs) return { exists: false, ts: null };
  const raw = await readTextFile(dirs.vaultDir, prevShardName('meta.json'));
  if (typeof raw !== 'string' || raw.length === 0) return { exists: false, ts: null };
  try {
    const ts = Number((JSON.parse(raw) as Partial<VaultMetaPayload>).ts);
    return { exists: true, ts: Number.isFinite(ts) && ts > 0 ? ts : null };
  } catch {
    return { exists: false, ts: null };
  }
}

export async function rollbackOpfsToPrev(
  customRoot?: OpfsDirectoryLike
): Promise<PrevSnapshot | null> {
  if (!customRoot && !isOpfsAvailable()) return null;
  const dirs = await getOpfsRootDir(customRoot, false);
  if (!dirs) return null;
  const { vaultDir, sessionsDir } = dirs;

  const prevMetaRaw = await readTextFile(vaultDir, prevShardName('meta.json'));
  if (!prevMetaRaw) return null;

  try {
    const meta = JSON.parse(prevMetaRaw) as VaultMetaPayload;
    let currentTs = 0;
    const currentMetaRaw = await readTextFile(vaultDir, 'meta.json');
    if (currentMetaRaw) {
      try {
        currentTs = Number((JSON.parse(currentMetaRaw) as Partial<VaultMetaPayload>).ts) || 0;
      } catch {
        currentTs = 0;
      }
    }
    const plan = selectRollbackPlan(meta, currentTs);
    if (!plan) return null;

    const [charsRaw, wbsRaw, personasRaw, summariesRaw] = await Promise.all([
      readShardPreferPrev(vaultDir, 'characters.json'),
      readShardPreferPrev(vaultDir, 'worldbooks.json'),
      readShardPreferPrev(vaultDir, 'personas.json'),
      readShardPreferPrev(vaultDir, 'summaries.json'),
    ]);

    const sessions: ChatSession[] = [];
    for (const sid of plan.sessionIds) {
      const raw = await readShardPreferPrev(sessionsDir, `${sanitizeShardId(sid)}.json`);
      if (!raw) continue;
      try {
        sessions.push(JSON.parse(raw) as ChatSession);
      } catch {
        /* 上一版里也有坏分片：跳过它，剩下照常还原 */
      }
    }

    const state: Partial<PersistedState> = {
      activeSessionId: meta.activeSessionId,
      apiConfig: meta.apiConfig,
      mediaConfig: meta.mediaConfig,
      balance: meta.balance,
      textRules: meta.textRules,
      actionBarPrefs: meta.actionBarPrefs,
      extensions: Array.isArray(meta.extensions) ? meta.extensions : [],
      seededPresetIds: Array.isArray(meta.seededPresetIds) ? meta.seededPresetIds : [],
      characters: charsRaw ? (JSON.parse(charsRaw) as PersistedState['characters']) : [],
      worldbooks: wbsRaw ? (JSON.parse(wbsRaw) as PersistedState['worldbooks']) : [],
      personas: personasRaw ? (JSON.parse(personasRaw) as PersistedState['personas']) : [],
      summaries: summariesRaw ? (JSON.parse(summariesRaw) as PersistedState['summaries']) : [],
      sessions,
    };
    return { state, ts: plan.ts };
  } catch {
    return null;
  }
}

/** 把上一版快照包成 importAllData 能吃的备份 JSON */
export function buildPrevSnapshotJson(snapshot: PrevSnapshot): string {
  return JSON.stringify({ version: 1, state: snapshot.state });
}