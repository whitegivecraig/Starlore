/**
 * 启动恢复诊断（v0.7.4 M1）。
 *
 * 0.7.3 起「跳过坏分片、换一层恢复」都不再失败，但整个过程是静默的：
 * 用户不知道这次启动到底从哪一层读到了哪份数据。这里用一条轻量诊断
 * （只存内存 + 本机 uiPrefs 的「已读」标记）把这件事说清楚。
 */

import { readUiPref, writeUiPref, type StorageLike } from './uiPrefs.ts';

export type RecoverySource =
  | 'local-snapshot'
  | 'indexeddb'
  | 'opfs'
  | 'native-vault'
  | 'backup-dir'
  | 'legacy';

export interface RecoveryDiag {
  source: RecoverySource;
  /** 恢复出来的数据时间戳 */
  ts: number;
  /** 被比较的另一层（IndexedDB / 本地快照）的时间戳，可缺省 */
  comparedTs?: number;
  /** 本次被跳过的损坏分片（形如 `session:<id>` / `characters:#2`） */
  skippedShards: string[];
  /** 诊断时间 */
  at: number;
}

export const RECOVERY_DIAG_DISMISS_KEY = 'starlore.recoveryDiag.dismissed';

const SOURCE_LABEL: Record<RecoverySource, string> = {
  'local-snapshot': '本地快照',
  indexeddb: 'IndexedDB 分片',
  opfs: 'OPFS 私有镜像',
  'native-vault': '原生保险库',
  'backup-dir': '本地备份文件夹',
  legacy: '旧版单文件保险库',
};

export function recoverySourceLabel(source: RecoverySource): string {
  return SOURCE_LABEL[source] ?? '本地存储';
}

/** 把时间差说成人话：3 分钟 / 2 小时 / 1 天；2 秒以内当作「差不多同时」返回空串 */
export function formatGap(gapMs: number): string {
  const abs = Math.abs(gapMs);
  if (abs < 2000) return '';
  if (abs < 60_000) return '不到 1 分钟';
  if (abs < 3_600_000) return `${Math.round(abs / 60_000)} 分钟`;
  if (abs < 86_400_000) return `${Math.round(abs / 3_600_000)} 小时`;
  return `${Math.round(abs / 86_400_000)} 天`;
}

/** 一句话说明这次启动的恢复来源 */
export function describeRecovery(diag: RecoveryDiag): string {
  let text = `已从${recoverySourceLabel(diag.source)}恢复`;
  if (typeof diag.comparedTs === 'number' && diag.comparedTs > 0) {
    const gap = formatGap(diag.ts - diag.comparedTs);
    if (gap) text += diag.ts > diag.comparedTs ? `（比另一层新 ${gap}）` : `（比另一层旧 ${gap}）`;
  }
  if (diag.skippedShards.length > 0) {
    text += `，跳过 ${diag.skippedShards.length} 个损坏分片`;
  } else {
    text += '，数据完整';
  }
  return text;
}

/**
 * 要不要弹恢复诊断横幅：
 * - 跳过分片 / 从次级层（OPFS、原生保险库、备份文件夹、旧版）恢复 → 值得告诉用户；
 * - 正常从 IndexedDB 或本地快照起步、且没有任何跳过 → 静默（别每次启动都打扰）。
 */
export function shouldShowRecoveryDiag(diag: RecoveryDiag): boolean {
  if (diag.skippedShards.length > 0) return true;
  return diag.source !== 'indexeddb' && diag.source !== 'local-snapshot';
}

export function recoveryDiagKey(diag: RecoveryDiag): string {
  return `${diag.source}:${diag.ts}:${diag.skippedShards.length}`;
}

export function isRecoveryDiagDismissed(diag: RecoveryDiag, storage?: StorageLike | null): boolean {
  return readUiPref(RECOVERY_DIAG_DISMISS_KEY, '', storage) === recoveryDiagKey(diag);
}

export function dismissRecoveryDiag(diag: RecoveryDiag, storage?: StorageLike | null): void {
  writeUiPref(RECOVERY_DIAG_DISMISS_KEY, recoveryDiagKey(diag), storage);
}

/** 导出给用户/Issue 的诊断 JSON（带人手读得懂的 summary） */
export function buildRecoveryDiagJson(diag: RecoveryDiag): string {
  return JSON.stringify(
    {
      summary: describeRecovery(diag),
      source: diag.source,
      sourceLabel: recoverySourceLabel(diag.source),
      ts: diag.ts,
      comparedTs: diag.comparedTs ?? null,
      skippedShards: diag.skippedShards,
      at: diag.at,
    },
    null,
    2
  );
}

/* ── 进程内广播：水合写入 → 横幅订阅（跨模块，无需改 store 形状） ───────── */

let currentDiag: RecoveryDiag | null = null;
const diagListeners = new Set<() => void>();

export function getRecoveryDiag(): RecoveryDiag | null {
  return currentDiag;
}

export function publishRecoveryDiag(diag: RecoveryDiag | null): void {
  currentDiag = diag;
  for (const fn of Array.from(diagListeners)) fn();
}

export function subscribeRecoveryDiag(fn: () => void): () => void {
  diagListeners.add(fn);
  return () => {
    diagListeners.delete(fn);
  };
}