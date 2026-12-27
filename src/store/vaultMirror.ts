/**
 * 独立保险库的增量镜像泵（v0.7.4 M1 从 useStorePersistence 抽出）。
 *
 * 每 15 秒最多一次，把当前状态增量镜像到当前环境所有可用的 VaultAdapter
 * （由 vaultAdapter 注册表统一选路：Tauri 原生独占，浏览器端并行写备份目录与 OPFS）。
 *
 * 写入串行执行，只有成功才推进各适配器基准；任一适配器失败或抛错均保留其旧基准、
 * 清零计时器，下一次保存自动补写，并通过现有顶部横幅提示。
 */

import type { PersistedState } from './useAppStore.ts';
import { getAvailableVaultAdapters, listVaultAdapters } from '../utils/vaultAdapter.ts';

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
  const lastStates = new Map<string, PersistedState | null>();
  let queue: Promise<void> = Promise.resolve();

  const run = async (persistState: PersistedState, ts: number) => {
    const adapters = await getAvailableVaultAdapters();
    if (adapters.length === 0) return;

    const results = await Promise.all(
      adapters.map(async (adapter) => {
        const prev = lastStates.get(adapter.id) ?? null;
        try {
          return await adapter.writeSharded(prev, persistState, ts);
        } catch {
          return false;
        }
      })
    );

    let failed = false;
    results.forEach((ok, index) => {
      const adapter = adapters[index];
      if (!ok) {
        failed = true;
        return;
      }
      lastStates.set(adapter.id, persistState);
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
      queue = queue
        .then(
          () => run(state, ts),
          () => run(state, ts)
        )
        .catch(() => {
          lastMirrorTs = 0;
          setVaultError(
            '独立保险库写入异常，当前更改将在下次保存时重试。请尽快手动导出 JSON 备份。'
          );
        });
    },
    adopt(state) {
      for (const adapter of listVaultAdapters()) {
        if (adapter.adoptOnRestore !== false) {
          lastStates.set(adapter.id, state);
        }
      }
    },
  };
}
