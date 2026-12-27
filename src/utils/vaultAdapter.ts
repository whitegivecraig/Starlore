/**
 * 统一保险库适配器接口与注册表。
 *
 * 将 Tauri 原生分片保险库、浏览器本地备份目录、OPFS 私有镜像收敛到同一套
 * VaultAdapter 协议下；vaultMirror 只需遍历可用适配器，不再硬编码三分支。
 * localVault.ts 与 opfsVault.ts 保持原有导出 100% 兼容且不增加行数。
 */

import type { PersistedState } from '../store/useAppStore.ts';
import {
  getBackupDirectoryInfo,
  getLinkedBackupDirectoryName,
  getNativeVaultInfo,
  isTauriVaultAvailable,
  mirrorShardedToBackupDirectory,
  readVaultShard,
  saveShardedNativeVault,
  supportsDirectoryBackup,
} from './localVault.ts';
import {
  getOpfsRootDir,
  getOpfsVaultInfo,
  isOpfsAvailable,
  readTextFile,
  sanitizeShardId,
  saveShardedOpfsVault,
} from './opfsVault.ts';

export type VaultShardType =
  | 'meta'
  | 'characters'
  | 'worldbooks'
  | 'personas'
  | 'summaries'
  | 'session';

export interface VaultAdapterInfo {
  id: string;
  available: boolean;
  exists: boolean;
  ts: number | null;
  sessionCount?: number;
  sizeBytes?: number;
  path?: string;
  name?: string;
}

export interface VaultAdapter {
  readonly id: string;
  readonly label?: string;
  /** 排序优先级（越小越靠前）；默认 100 */
  readonly priority?: number;
  /** 若为 true 且自身可用，则独占本轮选路（如 Tauri 原生保险库） */
  readonly exclusive?: boolean;
  /** 读盘恢复调用 adopt() 时是否同步推进本适配器基线；默认 true */
  readonly adoptOnRestore?: boolean;
  /** 当前环境是否可用；支持同步或异步检查 */
  isAvailable(): boolean | Promise<boolean>;
  /** 查询保险库元信息 */
  getInfo(): Promise<VaultAdapterInfo | null>;
  /** 读取单个分片 JSON；不支持或不存在返回 null */
  readShard(shardType: VaultShardType, shardId?: string): Promise<string | null>;
  /** 增量写入变更分片，全部成功返回 true */
  writeSharded(
    prev: PersistedState | null,
    next: PersistedState,
    ts: number
  ): Promise<boolean>;
}

const nativeVaultAdapter: VaultAdapter = {
  id: 'native',
  label: 'Tauri 原生分片保险库',
  priority: 10,
  exclusive: true,
  adoptOnRestore: true,
  isAvailable: () => isTauriVaultAvailable(),
  async getInfo() {
    if (!isTauriVaultAvailable()) return null;
    const info = await getNativeVaultInfo();
    if (!info) return null;
    return {
      id: 'native',
      available: true,
      exists: info.exists,
      ts: info.ts,
      sizeBytes: info.sizeBytes,
      sessionCount: info.sessionCount,
      path: info.path,
    };
  },
  readShard: (shardType, shardId) => readVaultShard(shardType, shardId),
  writeSharded: (prev, next, ts) => saveShardedNativeVault(prev, next, ts),
};

const directoryVaultAdapter: VaultAdapter = {
  id: 'directory',
  label: '本地备份文件夹',
  priority: 20,
  exclusive: false,
  adoptOnRestore: false,
  async isAvailable() {
    if (!supportsDirectoryBackup()) return false;
    return Boolean(await getLinkedBackupDirectoryName());
  },
  async getInfo() {
    const info = await getBackupDirectoryInfo();
    if (!info) return null;
    return {
      id: 'directory',
      available: true,
      exists: info.ts !== null,
      ts: info.ts,
      name: info.name,
    };
  },
  // 浏览器目录备份句柄当前只走选择器读取（restoreFromBackupDirectory），不暴露静默分片直读
  readShard: async () => null,
  writeSharded: (prev, next, ts) => mirrorShardedToBackupDirectory(prev, next, ts),
};

const opfsVaultAdapter: VaultAdapter = {
  id: 'opfs',
  label: 'OPFS 私有分片镜像',
  priority: 30,
  exclusive: false,
  adoptOnRestore: true,
  isAvailable: () => isOpfsAvailable(),
  async getInfo() {
    const info = await getOpfsVaultInfo();
    return {
      id: 'opfs',
      available: info.supported,
      exists: info.exists,
      ts: info.ts,
      sessionCount: info.sessionCount,
    };
  },
  async readShard(shardType, shardId) {
    const dirs = await getOpfsRootDir(undefined, false);
    if (!dirs) return null;
    if (shardType === 'session') {
      if (!shardId) return null;
      return readTextFile(dirs.sessionsDir, `${sanitizeShardId(shardId)}.json`);
    }
    return readTextFile(dirs.vaultDir, `${shardType}.json`);
  },
  writeSharded: (prev, next, ts) => saveShardedOpfsVault(prev, next, ts),
};

const DEFAULT_VAULT_ADAPTERS: readonly VaultAdapter[] = [
  nativeVaultAdapter,
  directoryVaultAdapter,
  opfsVaultAdapter,
];

const adapterRegistry = new Map<string, VaultAdapter>();

export function resetVaultAdaptersToDefaults(): void {
  adapterRegistry.clear();
  for (const adapter of DEFAULT_VAULT_ADAPTERS) {
    adapterRegistry.set(adapter.id, adapter);
  }
}

resetVaultAdaptersToDefaults();

/** 注册（或覆盖）一个保险库适配器；返回注销函数 */
export function registerVaultAdapter(adapter: VaultAdapter): () => void {
  adapterRegistry.set(adapter.id, adapter);
  return () => {
    if (adapterRegistry.get(adapter.id) === adapter) {
      adapterRegistry.delete(adapter.id);
    }
  };
}

export function unregisterVaultAdapter(id: string): boolean {
  return adapterRegistry.delete(id);
}

export function getVaultAdapter(id: string): VaultAdapter | undefined {
  return adapterRegistry.get(id);
}

export function listVaultAdapters(): VaultAdapter[] {
  return [...adapterRegistry.values()].sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
}

/**
 * 返回当前环境可用的保险库适配器列表。
 * 单个适配器的 isAvailable() 抛错或 reject 时会被隔离跳过，不影响其它适配器。
 * 默认尊重 exclusive 标记（例如 Tauri 原生可用时只返回原生适配器）。
 */
export async function getAvailableVaultAdapters(options?: {
  respectExclusive?: boolean;
}): Promise<VaultAdapter[]> {
  const respectExclusive = options?.respectExclusive ?? true;
  const sorted = listVaultAdapters();
  const available: VaultAdapter[] = [];

  for (const adapter of sorted) {
    let ok = false;
    try {
      ok = Boolean(await adapter.isAvailable());
    } catch {
      ok = false;
    }
    if (!ok) continue;
    if (respectExclusive && adapter.exclusive) {
      return [adapter];
    }
    available.push(adapter);
  }

  return available;
}
