/**
 * 本地存档长久化工具（分片增量架构，不上云，支持 100MB～1GB+ 大存档）：
 * 1. Tauri（Windows / Android）：
 *    - 通过 Rust 异步命令按分片写入 app_data_dir/vault/（meta / characters / worldbooks /
 *      personas / summaries / sessions/<id>.json），仅写入引用发生变化的表或单个会话。
 *    - 恢复时先还原 meta + 角色卡 + 当前活跃会话，秒级进场，其余历史会话后台分批恢复。
 * 2. Web 浏览器：
 *    - 自动申请 navigator.storage.persist()；
 *    - 桌面端 Chrome / Edge 支持绑定本地备份文件夹，按分片增量镜像写入；
 *    - 导出 JSON 备份采用分片 Blob 拼接，绕开 V8 512MB 单字符串长度限制。
 */

import type { PersistedState } from '../store/useAppStore.ts';
import type { ChatSession } from '../types/index.ts';
import { readShardPreferPrev, writeShardWithPrev } from './shardPrevVault.ts';

export interface NativeVaultSnapshot {
  ts: number;
  json: string;
  path: string;
}

export interface NativeVaultInfo {
  path: string;
  exists: boolean;
  ts: number | null;
  sizeBytes: number;
  sessionCount?: number;
}

export interface VaultMetaPayload {
  ts: number;
  activeSessionId: string;
  apiConfig: PersistedState['apiConfig'];
  mediaConfig: PersistedState['mediaConfig'];
  balance: PersistedState['balance'];
  textRules: PersistedState['textRules'];
  actionBarPrefs?: PersistedState['actionBarPrefs'];
  extensions?: PersistedState['extensions'];
  seededPresetIds?: PersistedState['seededPresetIds'];
  sessionIds: string[];
}

export type BrowserPersistenceStatus = 'persisted' | 'best-effort' | 'unsupported';

type ShardType = 'meta' | 'characters' | 'worldbooks' | 'personas' | 'summaries' | 'session';

interface TauriInternals {
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

const LEGACY_BACKUP_FILE_NAME = 'starlore-auto-backup.json';
const HANDLE_DB_NAME = 'starlore-vault-handles';
const HANDLE_STORE = 'handles';
const HANDLE_KEY = 'backupDir';
const LAST_BACKUP_TS_KEY = 'starlore_last_backup_ts';

function getTauriInvoke(): TauriInternals['invoke'] | null {
  if (typeof window === 'undefined') return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals })
    .__TAURI_INTERNALS__;
  return typeof internals?.invoke === 'function' ? internals.invoke : null;
}

export const isTauriVaultAvailable = (): boolean => getTauriInvoke() !== null;

export async function getNativeVaultInfo(): Promise<NativeVaultInfo | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    return await invoke<NativeVaultInfo>('get_vault_info');
  } catch {
    return null;
  }
}

export async function readVaultShard(
  shardType: ShardType,
  shardId?: string
): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    return await invoke<string | null>('vault_read_shard', {
      shardType,
      shardId: shardId ?? null,
    });
  } catch {
    return null;
  }
}

export async function writeVaultShard(
  shardType: ShardType,
  json: string,
  shardId?: string
): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  try {
    await invoke<void>('vault_write_shard', {
      shardType,
      shardId: shardId ?? null,
      json,
    });
    return true;
  } catch {
    return false;
  }
}

export async function deleteVaultSessionShard(sessionId: string): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  try {
    await invoke<void>('vault_delete_shard', {
      shardType: 'session',
      shardId: sessionId,
    });
    return true;
  } catch {
    return false;
  }
}

export async function listVaultSessions(): Promise<string[]> {
  const invoke = getTauriInvoke();
  if (!invoke) return [];
  try {
    return await invoke<string[]>('vault_list_sessions');
  } catch {
    return [];
  }
}

export async function readLegacyNativeVault(): Promise<NativeVaultSnapshot | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    return await invoke<NativeVaultSnapshot | null>('read_vault_snapshot');
  } catch {
    return null;
  }
}

/** 构造轻量 meta 分片（不含消息正文与图片） */
export function buildVaultMeta(state: PersistedState, ts: number): VaultMetaPayload {
  return {
    ts,
    activeSessionId: state.activeSessionId,
    apiConfig: state.apiConfig,
    mediaConfig: state.mediaConfig,
    balance: state.balance,
    textRules: state.textRules,
    actionBarPrefs: state.actionBarPrefs,
    extensions: state.extensions,
    seededPresetIds: state.seededPresetIds,
    sessionIds: state.sessions.map((s) => s.id),
  };
}

/**
 * 增量写入 Tauri 原生分片保险库：
 * 只写入引用发生变化的表和会话，1GB 总存档下每次聊天仅写几 KB～几百 KB。
 */
export async function saveShardedNativeVault(
  prev: PersistedState | null,
  next: PersistedState,
  ts: number
): Promise<boolean> {
  if (!isTauriVaultAvailable()) return false;
  const tasks: Array<Promise<boolean>> = [];

  if (!prev || prev.characters !== next.characters) {
    tasks.push(writeVaultShard('characters', JSON.stringify(next.characters)));
  }
  if (!prev || prev.worldbooks !== next.worldbooks) {
    tasks.push(writeVaultShard('worldbooks', JSON.stringify(next.worldbooks)));
  }
  if (!prev || prev.personas !== next.personas) {
    tasks.push(writeVaultShard('personas', JSON.stringify(next.personas)));
  }
  if (!prev || prev.summaries !== next.summaries) {
    tasks.push(writeVaultShard('summaries', JSON.stringify(next.summaries)));
  }

  const prevMap = new Map<string, ChatSession>();
  if (prev) {
    for (const s of prev.sessions) prevMap.set(s.id, s);
  }
  const nextIds = new Set<string>();
  for (const s of next.sessions) {
    nextIds.add(s.id);
    if (prevMap.get(s.id) !== s) {
      tasks.push(writeVaultShard('session', JSON.stringify(s), s.id));
    }
  }
  if (prev) {
    for (const s of prev.sessions) {
      if (!nextIds.has(s.id)) {
        tasks.push(deleteVaultSessionShard(s.id));
      }
    }
  }

  const results = await Promise.all(tasks);
  if (results.some((ok) => !ok)) return false;

  // meta 是整份快照的提交标记：数据分片全部成功后才推进时间戳，避免半成品被当成最新存档。
  return writeVaultShard('meta', JSON.stringify(buildVaultMeta(next, ts)));
}

/**
 * 将完整存档按分片拼装成字符串片段数组（供 new Blob(parts) 流式导出）。
 * 彻底绕开 V8 单字符串 512MB 上限，支持 1GB+ 超大存档导出。
 */
export function buildExportBlobParts(state: PersistedState): string[] {
  const parts: string[] = ['{"version":1,"exportedAt":', String(Date.now()), ',"state":{'];
  parts.push('"characters":', JSON.stringify(state.characters), ',');
  parts.push('"worldbooks":', JSON.stringify(state.worldbooks), ',');
  parts.push('"personas":', JSON.stringify(state.personas), ',');
  parts.push('"summaries":', JSON.stringify(state.summaries), ',');
  parts.push('"activeSessionId":', JSON.stringify(state.activeSessionId), ',');
  parts.push('"apiConfig":', JSON.stringify(state.apiConfig), ',');
  parts.push('"mediaConfig":', JSON.stringify(state.mediaConfig), ',');
  parts.push('"balance":', JSON.stringify(state.balance), ',');
  parts.push('"textRules":', JSON.stringify(state.textRules), ',');
  parts.push('"actionBarPrefs":', JSON.stringify(state.actionBarPrefs ?? null), ',');
  parts.push('"extensions":', JSON.stringify(state.extensions ?? []), ',');
  parts.push('"seededPresetIds":', JSON.stringify(state.seededPresetIds ?? []), ',');
  parts.push('"sessions":[');

  state.sessions.forEach((session, sIdx) => {
    if (sIdx > 0) parts.push(',');
    const { messages, ...rest } = session;
    const head = JSON.stringify(rest);
    parts.push(head.slice(0, -1), ',"messages":[');
    for (let i = 0; i < messages.length; i += 500) {
      if (i > 0) parts.push(',');
      const slice = messages.slice(i, i + 500);
      const sliceJson = JSON.stringify(slice);
      parts.push(sliceJson.slice(1, -1));
    }
    parts.push(']}');
  });

  parts.push(']}}');
  return parts;
}

export function exportStateAsBlob(state: PersistedState): Blob {
  return new Blob(buildExportBlobParts(state), { type: 'application/json' });
}

export async function getBrowserPersistenceStatus(): Promise<BrowserPersistenceStatus> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persisted) {
    return 'unsupported';
  }
  try {
    const persisted = await navigator.storage.persisted();
    return persisted ? 'persisted' : 'best-effort';
  } catch {
    return 'unsupported';
  }
}

export async function requestBrowserPersistence(): Promise<BrowserPersistenceStatus> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return 'unsupported';
  }
  try {
    const already = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    if (already) return 'persisted';
    const granted = await navigator.storage.persist();
    return granted ? 'persisted' : 'best-effort';
  } catch {
    return 'unsupported';
  }
}

interface DirHandleWithPerms extends FileSystemDirectoryHandle {
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

export function supportsDirectoryBackup(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

function openHandleDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(HANDLE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(HANDLE_STORE)) {
          db.createObjectStore(HANDLE_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function loadSavedDirHandle(): Promise<DirHandleWithPerms | null> {
  const db = await openHandleDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HANDLE_STORE, 'readonly');
      const req = tx.objectStore(HANDLE_STORE).get(HANDLE_KEY);
      req.onsuccess = () => resolve((req.result as DirHandleWithPerms | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveDirHandle(handle: DirHandleWithPerms | null): Promise<void> {
  const db = await openHandleDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(HANDLE_STORE, 'readwrite');
      const store = tx.objectStore(HANDLE_STORE);
      if (handle) store.put(handle, HANDLE_KEY);
      else store.delete(HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getLinkedBackupDirectoryName(): Promise<string | null> {
  const handle = await loadSavedDirHandle();
  return handle?.name || null;
}

/** 读已绑定备份文件夹的名称与最近一次镜像时间（存档体检 / 回滚提示用） */
export async function getBackupDirectoryInfo(): Promise<{ name: string; ts: number | null } | null> {
  if (!supportsDirectoryBackup()) return null;
  const handle = await loadSavedDirHandle();
  if (!handle) return null;
  try {
    const perm = handle.queryPermission ? await handle.queryPermission({ mode: 'read' }) : 'granted';
    if (perm !== 'granted') return { name: handle.name, ts: null };
    const metaRaw = await readTextIfExists(handle, 'meta.json');
    if (!metaRaw) return { name: handle.name, ts: null };
    const ts = Number((JSON.parse(metaRaw) as Partial<VaultMetaPayload>).ts);
    return { name: handle.name, ts: Number.isFinite(ts) && ts > 0 ? ts : null };
  } catch {
    return { name: handle.name, ts: null };
  }
}

export async function unlinkBackupDirectory(): Promise<void> {
  await saveDirHandle(null);
}

export async function mirrorShardedToBackupDirectory(
  prev: PersistedState | null,
  next: PersistedState,
  ts: number
): Promise<boolean> {
  if (!supportsDirectoryBackup()) return false;
  const handle = await loadSavedDirHandle();
  if (!handle) return false;
  try {
    const perm = handle.queryPermission
      ? await handle.queryPermission({ mode: 'readwrite' })
      : 'granted';
    if (perm !== 'granted') return false;

    const tasks: Array<Promise<void>> = [];
    if (!prev || prev.characters !== next.characters) {
      tasks.push(writeShardWithPrev(handle, 'characters.json', JSON.stringify(next.characters)));
    }
    if (!prev || prev.worldbooks !== next.worldbooks) {
      tasks.push(writeShardWithPrev(handle, 'worldbooks.json', JSON.stringify(next.worldbooks)));
    }
    if (!prev || prev.personas !== next.personas) {
      tasks.push(writeShardWithPrev(handle, 'personas.json', JSON.stringify(next.personas)));
    }
    if (!prev || prev.summaries !== next.summaries) {
      tasks.push(writeShardWithPrev(handle, 'summaries.json', JSON.stringify(next.summaries)));
    }

    const sessionsDir = await handle.getDirectoryHandle('sessions', { create: true });
    const prevMap = new Map<string, ChatSession>();
    if (prev) {
      for (const s of prev.sessions) prevMap.set(s.id, s);
    }
    for (const s of next.sessions) {
      if (prevMap.get(s.id) !== s) {
        tasks.push(writeShardWithPrev(sessionsDir, `${s.id}.json`, JSON.stringify(s)));
      }
    }

    await Promise.all(tasks);
    // 只有数据分片全部成功才提交 meta，防止恢复时把不完整镜像误判为最新版本。
    await writeShardWithPrev(handle, 'meta.json', JSON.stringify(buildVaultMeta(next, ts)));
    markBackupDone(ts);
    return true;
  } catch {
    return false;
  }
}

export async function pickBackupDirectory(
  initialState?: PersistedState
): Promise<{ ok: boolean; name?: string; error?: string }> {
  if (!supportsDirectoryBackup()) {
    return {
      ok: false,
      error: '当前浏览器不支持本地文件夹自动备份（请使用 Chrome / Edge 桌面端或导出 JSON）。',
    };
  }
  try {
    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<DirHandleWithPerms>;
      }
    ).showDirectoryPicker;
    const handle = await picker({ mode: 'readwrite' });
    const perm = handle.requestPermission
      ? await handle.requestPermission({ mode: 'readwrite' })
      : 'granted';
    if (perm !== 'granted') {
      return { ok: false, error: '未获得该文件夹的写入权限' };
    }
    await saveDirHandle(handle);
    if (initialState) {
      const mirrored = await mirrorShardedToBackupDirectory(null, initialState, Date.now());
      if (!mirrored) {
        return { ok: false, error: '文件夹已选择，但首次备份写入失败，请检查权限与磁盘空间后重试' };
      }
    }
    return { ok: true, name: handle.name };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('abort')) {
      return { ok: false, error: '已取消选择文件夹' };
    }
    return { ok: false, error: msg };
  }
}

async function readTextIfExists(
  dir: FileSystemDirectoryHandle,
  name: string
): Promise<string | null> {
  try {
    const fh = await dir.getFileHandle(name);
    const file = await fh.getFile();
    return await file.text();
  } catch {
    return null;
  }
}

export async function restoreFromBackupDirectory(opts?: { fromPrev?: boolean }): Promise<{
  ok: boolean;
  json?: string;
  folderName?: string;
  error?: string;
}> {
  if (!supportsDirectoryBackup()) {
    return { ok: false, error: '当前浏览器不支持直接读取本地文件夹，请使用「导入 JSON 备份」。' };
  }
  try {
    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<DirHandleWithPerms>;
      }
    ).showDirectoryPicker;
    const handle = await picker({ mode: 'readwrite' });

    const readFrom = (name: string) =>
      opts?.fromPrev ? readShardPreferPrev(handle, name) : readTextIfExists(handle, name);
    const metaRaw = await readFrom('meta.json');
    if (metaRaw) {
      const meta = JSON.parse(metaRaw) as VaultMetaPayload;
      const [charsRaw, wbsRaw, personasRaw, summariesRaw] = await Promise.all([
        readFrom('characters.json'),
        readFrom('worldbooks.json'),
        readFrom('personas.json'),
        readFrom('summaries.json'),
      ]);
      const sessionsDir = await handle.getDirectoryHandle('sessions');
      const sessions: ChatSession[] = [];
      for (const sid of meta.sessionIds ?? []) {
        const sRaw = opts?.fromPrev
          ? await readShardPreferPrev(sessionsDir, `${sid}.json`)
          : await readTextIfExists(sessionsDir, `${sid}.json`);
        if (sRaw) {
          sessions.push(JSON.parse(sRaw) as ChatSession);
        }
      }
      const restored: PersistedState = {
        characters: charsRaw ? JSON.parse(charsRaw) : [],
        worldbooks: wbsRaw ? JSON.parse(wbsRaw) : [],
        personas: personasRaw ? JSON.parse(personasRaw) : [],
        sessions,
        summaries: summariesRaw ? JSON.parse(summariesRaw) : [],
        activeSessionId: meta.activeSessionId,
        apiConfig: meta.apiConfig,
        mediaConfig: meta.mediaConfig,
        balance: meta.balance,
        textRules: meta.textRules,
        actionBarPrefs: meta.actionBarPrefs,
        extensions: Array.isArray(meta.extensions) ? meta.extensions : [],
        seededPresetIds: Array.isArray(meta.seededPresetIds) ? meta.seededPresetIds : [],
      };
      await saveDirHandle(handle);
      return {
        ok: true,
        json: JSON.stringify({ version: 1, state: restored }),
        folderName: handle.name,
      };
    }

    // 兼容旧版单文件自动备份
    const legacyRaw = await readTextIfExists(handle, LEGACY_BACKUP_FILE_NAME);
    if (legacyRaw) {
      await saveDirHandle(handle);
      return { ok: true, json: legacyRaw, folderName: handle.name };
    }

    return { ok: false, error: `该文件夹内未找到 Starlore 备份文件` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('abort')) {
      return { ok: false, error: '已取消选择' };
    }
    return { ok: false, error: msg };
  }
}

export function getLastBackupTs(): number {
  try {
    return Number(localStorage.getItem(LAST_BACKUP_TS_KEY) || 0) || 0;
  } catch {
    return 0;
  }
}

export function markBackupDone(ts = Date.now()): void {
  try {
    localStorage.setItem(LAST_BACKUP_TS_KEY, String(ts));
  } catch {
    /* ignore */
  }
}
