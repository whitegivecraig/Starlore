/**
 * 纯浏览器端 OPFS（Origin Private File System）分片增量镜像：
 * - 作为 IndexedDB 之外的独立双写保险库，不占用用户可见磁盘目录，无需弹窗授权；
 * - 按表与单会话分片增量写入（仅写引用发生变化的切片），兼容 100MB+ 大存档；
 * - 启动时若 IndexedDB 丢失或比 OPFS 旧，自动从 OPFS 抢救恢复。
 */

import type { PersistedState } from '../store/useAppStore.ts';
import type { ChatSession } from '../types/index.ts';
import { buildVaultMeta, type VaultMetaPayload } from './localVault.ts';
import { writeShardWithPrev } from './shardPrevVault.ts';

const OPFS_ROOT_DIR = 'starlore-vault';
const OPFS_SESSIONS_DIR = 'sessions';
/** 立绘差分 / BGM / 配图等大体积媒体的内容寻址分片目录 */
const OPFS_MEDIA_DIR = 'media';
const MEDIA_INDEX_FILE = 'index.json';
const MEDIA_SHARD_SUFFIX = '.media';
const MEDIA_HASH_RE = /^[a-f0-9]{64}$/;

/** 单次 GC 默认最多删除的分片数：避免一次扫盘 + 批量删文件阻塞主线程 */
export const DEFAULT_GC_MAX_DELETE_PER_RUN = 50;

export interface GcOpfsMediaOptions {
  customRoot?: OpfsDirectoryLike;
  /**
   * 额外保护集合：正在写盘 / 刚沉降 / 尚未确认的哈希。
   * 这些分片本轮一律跳过，绝不删除。
   */
  protectHashes?: ReadonlySet<string>;
  /** 单次运行最多删除多少个孤立分片；<=0 表示本轮只扫描不删除 */
  maxDeletePerRun?: number;
}

export interface GcOpfsMediaResult {
  /** 扫描到的合法媒体分片总数 */
  scanned: number;
  /** 成功删除的孤立分片数 */
  deleted: number;
  /** 因被引用 / 被保护 / 触发限流而保留的分片数 */
  kept: number;
  /** 删除失败（已容错跳过）的分片数 */
  failed: number;
}

export interface OpfsVaultInfo {
  supported: boolean;
  exists: boolean;
  ts: number | null;
  sessionCount: number;
}

export interface OpfsDirectoryLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileLike>;
  removeEntry(name: string): Promise<void>;
  keys?(): AsyncIterable<string>;
}

export interface OpfsFileLike {
  getFile(): Promise<{ text(): Promise<string> }>;
  createWritable(): Promise<{
    write(data: string): Promise<void>;
    close(): Promise<void>;
  }>;
}

let writeQueue: Promise<void> = Promise.resolve();

export function sanitizeShardId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9_-]/g, '');
  return clean || 'default';
}

export function isOpfsAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function'
  );
}

export async function getOpfsRootDir(
  customRoot?: OpfsDirectoryLike,
  create = false
): Promise<{ vaultDir: OpfsDirectoryLike; sessionsDir: OpfsDirectoryLike } | null> {
  try {
    const root =
      customRoot ??
      (isOpfsAvailable()
        ? ((await navigator.storage.getDirectory()) as unknown as OpfsDirectoryLike)
        : null);
    if (!root) return null;
    const vaultDir = await root.getDirectoryHandle(OPFS_ROOT_DIR, { create });
    const sessionsDir = await vaultDir.getDirectoryHandle(OPFS_SESSIONS_DIR, { create });
    return { vaultDir, sessionsDir };
  } catch {
    return null;
  }
}

export async function readTextFile(dir: OpfsDirectoryLike, name: string): Promise<string | null> {
  try {
    const fh = await dir.getFileHandle(name, { create: false });
    const file = await fh.getFile();
    return await file.text();
  } catch {
    return null;
  }
}

async function writeTextFile(
  dir: OpfsDirectoryLike,
  name: string,
  content: string
): Promise<void> {
  const fh = await dir.getFileHandle(name, { create: true });
  const writable = await fh.createWritable();
  await writable.write(content);
  await writable.close();
}

export async function getOpfsVaultInfo(
  customRoot?: OpfsDirectoryLike
): Promise<OpfsVaultInfo> {
  if (!customRoot && !isOpfsAvailable()) {
    return { supported: false, exists: false, ts: null, sessionCount: 0 };
  }
  const dirs = await getOpfsRootDir(customRoot, false);
  if (!dirs) {
    return { supported: true, exists: false, ts: null, sessionCount: 0 };
  }
  const metaRaw = await readTextFile(dirs.vaultDir, 'meta.json');
  if (!metaRaw) {
    return { supported: true, exists: false, ts: null, sessionCount: 0 };
  }
  try {
    const meta = JSON.parse(metaRaw) as Partial<VaultMetaPayload>;
    return {
      supported: true,
      exists: true,
      ts: typeof meta.ts === 'number' ? meta.ts : null,
      sessionCount: Array.isArray(meta.sessionIds) ? meta.sessionIds.length : 0,
    };
  } catch {
    return { supported: true, exists: false, ts: null, sessionCount: 0 };
  }
}

export async function saveShardedOpfsVault(
  prev: PersistedState | null,
  next: PersistedState,
  ts: number,
  customRoot?: OpfsDirectoryLike
): Promise<boolean> {
  if (!customRoot && !isOpfsAvailable()) return false;

  const task = writeQueue.then(async () => {
    const dirs = await getOpfsRootDir(customRoot, true);
    if (!dirs) return false;
    const { vaultDir, sessionsDir } = dirs;

    const metaChanged =
      !prev ||
      prev.activeSessionId !== next.activeSessionId ||
      prev.apiConfig !== next.apiConfig ||
      prev.mediaConfig !== next.mediaConfig ||
      prev.balance !== next.balance ||
      prev.textRules !== next.textRules ||
      prev.actionBarPrefs !== next.actionBarPrefs ||
      prev.extensions !== next.extensions ||
      prev.seededPresetIds !== next.seededPresetIds ||
      prev.sessions.length !== next.sessions.length;

    const jobs: Array<Promise<void>> = [];

    if (!prev || prev.characters !== next.characters) {
      jobs.push(writeShardWithPrev(vaultDir, 'characters.json', JSON.stringify(next.characters)));
    }
    if (!prev || prev.worldbooks !== next.worldbooks) {
      jobs.push(writeShardWithPrev(vaultDir, 'worldbooks.json', JSON.stringify(next.worldbooks)));
    }
    if (!prev || prev.personas !== next.personas) {
      jobs.push(writeShardWithPrev(vaultDir, 'personas.json', JSON.stringify(next.personas)));
    }
    if (!prev || prev.summaries !== next.summaries) {
      jobs.push(writeShardWithPrev(vaultDir, 'summaries.json', JSON.stringify(next.summaries)));
    }

    const prevMap = new Map<string, ChatSession>((prev?.sessions ?? []).map((s) => [s.id, s]));
    const nextIds = new Set<string>();
    for (const s of next.sessions) {
      nextIds.add(s.id);
      if (prevMap.get(s.id) !== s) {
        jobs.push(
          writeShardWithPrev(sessionsDir, `${sanitizeShardId(s.id)}.json`, JSON.stringify(s))
        );
      }
    }

    for (const old of prev?.sessions ?? []) {
      if (!nextIds.has(old.id)) {
        jobs.push(
          sessionsDir.removeEntry(`${sanitizeShardId(old.id)}.json`).catch((error: unknown) => {
            if (error instanceof DOMException && error.name === 'NotFoundError') return;
            throw error;
          })
        );
      }
    }

    await Promise.all(jobs);
    if (metaChanged || jobs.length > 0) {
      await writeShardWithPrev(vaultDir, 'meta.json', JSON.stringify(buildVaultMeta(next, ts)));
    }
    return true;
  });

  writeQueue = task.then(
    () => undefined,
    () => undefined
  );
  return task.catch(() => false);
}

export async function loadOpfsVaultState(
  customRoot?: OpfsDirectoryLike
): Promise<{ state: Partial<PersistedState>; ts: number; skipped: string[] } | null> {
  if (!customRoot && !isOpfsAvailable()) return null;
  const dirs = await getOpfsRootDir(customRoot, false);
  if (!dirs) return null;
  const { vaultDir, sessionsDir } = dirs;

  const metaRaw = await readTextFile(vaultDir, 'meta.json');
  if (!metaRaw) return null;

  try {
    const meta = JSON.parse(metaRaw) as VaultMetaPayload;
    const [charsRaw, wbsRaw, personasRaw, summariesRaw] = await Promise.all([
      readTextFile(vaultDir, 'characters.json'),
      readTextFile(vaultDir, 'worldbooks.json'),
      readTextFile(vaultDir, 'personas.json'),
      readTextFile(vaultDir, 'summaries.json'),
    ]);

    const sessionIds = Array.isArray(meta.sessionIds) ? meta.sessionIds : [];
    const sessions: ChatSession[] = [];
    const skipped: string[] = [];
    for (const sid of sessionIds) {
      const raw = await readTextFile(sessionsDir, `${sanitizeShardId(sid)}.json`);
      if (!raw) continue;
      try {
        sessions.push(JSON.parse(raw) as ChatSession);
      } catch {
        skipped.push(`session:${sid}`);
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

    return {
      state,
      ts: typeof meta.ts === 'number' ? meta.ts : Date.now(),
      skipped,
    };
  } catch {
    return null;
  }
}

// ── 媒体池（内容寻址分片）──────────────────────────────────
// 立绘差分 / BGM / 配图按 sha256 哈希各存一个文件，主存档里只留 media://sha256/<hash> 引用。
// 冷启动只读「当前这批状态真正用到的哈希」，不必把整个媒体库读进内存。

async function getOpfsMediaDir(
  customRoot: OpfsDirectoryLike | undefined,
  create: boolean
): Promise<OpfsDirectoryLike | null> {
  const dirs = await getOpfsRootDir(customRoot, create);
  if (!dirs) return null;
  try {
    return await dirs.vaultDir.getDirectoryHandle(OPFS_MEDIA_DIR, { create });
  } catch {
    return null;
  }
}

async function readMediaIndex(dir: OpfsDirectoryLike): Promise<string[]> {
  const raw = await readTextFile(dir, MEDIA_INDEX_FILE);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((hash): hash is string => typeof hash === 'string' && MEDIA_HASH_RE.test(hash));
  } catch {
    return [];
  }
}

/** 写入尚未落盘的媒体分片；索引只在文件全部写成功后更新，失败由调用方下次重试 */
export async function saveOpfsMedia(
  pool: Record<string, string>,
  customRoot?: OpfsDirectoryLike
): Promise<boolean> {
  const entries = Object.entries(pool).filter(
    ([hash, value]) => MEDIA_HASH_RE.test(hash) && typeof value === 'string' && value.length > 0
  );
  if (entries.length === 0) return true;
  if (!customRoot && !isOpfsAvailable()) return false;

  const task = writeQueue.then(async () => {
    const dir = await getOpfsMediaDir(customRoot, true);
    if (!dir) return false;
    await Promise.all(entries.map(([hash, value]) => writeTextFile(dir, `${hash}.media`, value)));
    const index = await readMediaIndex(dir);
    const merged = new Set(index);
    for (const [hash] of entries) merged.add(hash);
    if (merged.size !== index.length) {
      await writeTextFile(dir, MEDIA_INDEX_FILE, JSON.stringify([...merged]));
    }
    return true;
  });

  writeQueue = task.then(
    () => undefined,
    () => undefined
  );
  return task.catch(() => false);
}

/** 已落盘的媒体哈希清单：冷启动用它判断引用是否可安全剥离 */
export async function listOpfsMediaHashes(customRoot?: OpfsDirectoryLike): Promise<string[]> {
  if (!customRoot && !isOpfsAvailable()) return [];
  const dir = await getOpfsMediaDir(customRoot, false);
  if (!dir) return [];
  return readMediaIndex(dir);
}

function mediaHashFromShardName(name: string): string | null {
  if (!name.endsWith(MEDIA_SHARD_SUFFIX)) return null;
  const hash = name.slice(0, -MEDIA_SHARD_SUFFIX.length);
  return MEDIA_HASH_RE.test(hash) ? hash : null;
}

/**
 * 枚举媒体目录里**真实存在**的合法分片。
 * 优先用目录句柄的 keys()（物理事实），并合并索引兜底；
 * 非法文件名 / 悬空索引项一律不进结果，避免 GC 误删或空报失败。
 */
async function listExistingMediaShards(
  dir: OpfsDirectoryLike
): Promise<Array<{ hash: string; name: string }>> {
  const candidates = new Map<string, string>();
  if (typeof dir.keys === 'function') {
    try {
      for await (const key of dir.keys()) {
        if (typeof key !== 'string') continue;
        const hash = mediaHashFromShardName(key);
        if (hash && !candidates.has(hash)) candidates.set(hash, key);
      }
    } catch {
      /* keys 不可用时退回索引 */
    }
  }
  for (const hash of await readMediaIndex(dir)) {
    if (!candidates.has(hash)) candidates.set(hash, `${hash}${MEDIA_SHARD_SUFFIX}`);
  }

  const existing: Array<{ hash: string; name: string }> = [];
  for (const [hash, name] of candidates) {
    try {
      await dir.getFileHandle(name, { create: false });
      existing.push({ hash, name });
    } catch {
      /* 索引里的悬空项：不是物理文件，跳过且不计入扫描数 */
    }
  }
  return existing;
}

/**
 * 删除单个媒体分片（内容寻址）。仅接受合法 64 位小写 hex；
 * 文件不存在返回 `false`，任何异常都吞掉不抛给调用方。
 */
export async function deleteOpfsMedia(
  hash: string,
  customRoot?: OpfsDirectoryLike
): Promise<boolean> {
  if (!MEDIA_HASH_RE.test(hash)) return false;
  if (!customRoot && !isOpfsAvailable()) return false;

  const task = writeQueue.then(async () => {
    const dir = await getOpfsMediaDir(customRoot, false);
    if (!dir) return false;
    const name = `${hash}${MEDIA_SHARD_SUFFIX}`;
    try {
      await dir.getFileHandle(name, { create: false });
    } catch {
      return false;
    }
    try {
      await dir.removeEntry(name);
    } catch {
      return false;
    }

    // 索引同步收敛（尽力而为）：失败不影响删除结果，下次 GC 还会再扫到
    try {
      const index = await readMediaIndex(dir);
      if (index.includes(hash)) {
        await writeTextFile(
          dir,
          MEDIA_INDEX_FILE,
          JSON.stringify(index.filter((item) => item !== hash))
        );
      }
    } catch {
      /* best effort */
    }
    return true;
  });

  writeQueue = task.then(
    () => undefined,
    () => undefined
  );
  return task.catch(() => false);
}

/**
 * 保守 GC：只清理「确认为 64 位 hex 文件名、且既未被引用也未被保护」的孤立分片。
 *
 * - referencedHashes / protectHashes 命中即保留；
 * - maxDeletePerRun 限流，剩下的孤立分片留到下一轮；
 * - 单个文件删除失败只记 failed++ 然后继续，绝不中断整体流程；
 * - 全程走全局写队列，与 saveOpfsMedia / deleteOpfsMedia 串行，避免索引竞态。
 */
export async function gcOpfsMedia(
  referencedHashes: ReadonlySet<string>,
  options: GcOpfsMediaOptions = {}
): Promise<GcOpfsMediaResult> {
  const result: GcOpfsMediaResult = { scanned: 0, deleted: 0, kept: 0, failed: 0 };
  if (!options.customRoot && !isOpfsAvailable()) return result;

  const limit = Math.max(0, Math.floor(options.maxDeletePerRun ?? DEFAULT_GC_MAX_DELETE_PER_RUN));
  const protect = options.protectHashes ?? new Set<string>();

  const task = writeQueue.then(async () => {
    const dir = await getOpfsMediaDir(options.customRoot, false);
    if (!dir) return result;

    const shards = await listExistingMediaShards(dir);
    const removedHashes: string[] = [];

    for (const { hash, name } of shards) {
      result.scanned += 1;
      if (referencedHashes.has(hash) || protect.has(hash)) {
        result.kept += 1;
        continue;
      }
      if (result.deleted >= limit) {
        // 触发限流：本轮先不删，计入保留，下一轮再处理
        result.kept += 1;
        continue;
      }
      try {
        await dir.removeEntry(name);
        result.deleted += 1;
        removedHashes.push(hash);
      } catch {
        result.failed += 1;
      }
    }

    if (removedHashes.length > 0) {
      try {
        const removed = new Set(removedHashes);
        const index = await readMediaIndex(dir);
        const nextIndex = index.filter((hash) => !removed.has(hash));
        if (nextIndex.length !== index.length) {
          await writeTextFile(dir, MEDIA_INDEX_FILE, JSON.stringify(nextIndex));
        }
      } catch {
        /* 索引更新失败不影响本次删除结果 */
      }
    }
    return result;
  });

  writeQueue = task.then(
    () => undefined,
    () => undefined
  );
  return task.catch(() => result);
}

/** 按需读取指定哈希的媒体内容，缺失或损坏的直接跳过 */
export async function loadOpfsMedia(
  hashes: string[],
  customRoot?: OpfsDirectoryLike
): Promise<Record<string, string>> {
  const wanted = [...new Set(hashes.filter((hash) => MEDIA_HASH_RE.test(hash)))];
  if (wanted.length === 0) return {};
  if (!customRoot && !isOpfsAvailable()) return {};
  const dir = await getOpfsMediaDir(customRoot, false);
  if (!dir) return {};

  const pool: Record<string, string> = {};
  await Promise.all(
    wanted.map(async (hash) => {
      const value = await readTextFile(dir, `${hash}.media`);
      if (value) pool[hash] = value;
    })
  );
  return pool;
}

