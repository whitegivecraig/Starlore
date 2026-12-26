/**
 * 独立保险库的增量镜像泵（v0.7.4 M1 从 useStorePersistence 抽出）。
 *
 * 每 15 秒最多一次，把当前状态增量镜像到：
 * - Tauri：原生分片保险库；
 * - 浏览器：已绑定的本地备份文件夹（`.prev` 轮转在那里做）＋ OPFS 私有镜像。
 *
 * 写入串行执行，只有成功才推进各后端基准；任一分片失败保留旧基准、清零计时器，
 * 下一次保存自动补写，并通过现有顶部横幅提示。
 */

import type { PersistedState } from './useAppStore.ts';
import {
  getLinkedBackupDirectoryName,
  isTauriVaultAvailable,
  mirrorShardedToBackupDirectory,
  saveShardedNativeVault,
} from '../utils/localVault.ts';
import { isOpfsAvailable, saveShardedOpfsVault } from '../utils/opfsVault.ts';

/** 两次镜像之间的最小间隔 */
export const VAULT_MIRROR_MIN_INTERVAL_MS = 15_000;

export interface VaultMirror {
  /** 按节流机会把状态镜像出去（异步，不阻塞调用方） */
  maybeMirror(state: PersistedState, ts: number): void;
  /** 读盘恢复后把镜像基线换成恢复出来的状态，让下一次镜像按它做增量对比 */
  adopt(state: PersistedState): void;
}

export function createVaultMirror(
  setVaultError: (msg: string | null) => void,
  minIntervalMs = VAULT_MIRROR_MIN_INTERVAL_MS
): VaultMirror {
  let lastMirrorTs = 0;
  let lastVaultState: PersistedState | null = null;
  let lastDirState: PersistedState | null = null;
  let queue: Promise<void> = Promise.resolve();

  const run = async (persistState: PersistedState, ts: number) => {
    const jobs: Array<{
      kind: 'native' | 'directory' | 'opfs';
      start: () => Promise<boolean>;
    }> = [];

    if (isTauriVaultAvailable()) {
      jobs.push({
        kind: 'native',
        start: () => saveShardedNativeVault(lastVaultState, persistState, ts),
      });
    } else {
      const linkedDirectory = await getLinkedBackupDirectoryName();
      if (linkedDirectory) {
        jobs.push({
          kind: 'directory',
          start: () => mirrorShardedToBackupDirectory(lastDirState, persistState, ts),
        });
      }
      if (isOpfsAvailable()) {
        jobs.push({
          kind: 'opfs',
          start: () => saveShardedOpfsVault(lastVaultState, persistState, ts),
        });
      }
    }

    if (jobs.length === 0) return;
    const results = await Promise.all(jobs.map((job) => job.start()));
    let failed = false;
    results.forEach((ok, index) => {
      const { kind } = jobs[index];
      if (!ok) {
        failed = true;
        return;
      }
      if (kind === 'directory') lastDirState = persistState;
      else lastVaultState = persistState;
    });

    if (failed) {
      lastMirrorTs = 0;
      setVaultError(
        '独立保险库最近一次写入失败，当前更改将在下次保存时重试。请检查磁盘空间、文件夹权限，并尽快手动导出 JSON 备份。'
      );
    } else {
      setVaultError(null);
    }
  };

  return {
    maybeMirror(state, ts) {
      if (ts - lastMirrorTs < minIntervalMs) return;
      lastMirrorTs = ts;
      queue = queue.then(
        () => run(state, ts),
        () => run(state, ts)
      ).catch(() => {
        lastMirrorTs = 0;
        setVaultError(
          '独立保险库写入异常，当前更改将在下次保存时重试。请尽快手动导出 JSON 备份。'
        );
      });
    },
    adopt(state) {
      lastVaultState = state;
    },
  };
}