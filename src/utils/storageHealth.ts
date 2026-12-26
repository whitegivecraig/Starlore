/**
 * 存档体检（v0.7.4 M1）。
 *
 * 把各层持久化状态（本地快照 / IndexedDB / OPFS / 原生保险库 / 备份文件夹）
 * 与备份习惯（上次导出的时间、浏览器持久配额）收成一份「体检报告」：
 * 哪层缺了、哪层落后了、上次备份多久以前了，三档结论 + 一句建议。
 */

export type StorageLayerId = 'local-snapshot' | 'indexeddb' | 'opfs' | 'native-vault' | 'backup-dir';

export interface StorageLayerHealth {
  id: StorageLayerId;
  name: string;
  /** 该层最后写入时间；null = 没有数据 */
  ts: number | null;
  sizeBytes?: number | null;
  sessionCount?: number | null;
  ok: boolean;
}

export interface StorageHealthInput {
  layers: StorageLayerHealth[];
  lastBackupTs: number;
  browserPersisted: 'persisted' | 'best-effort' | 'unsupported';
  /** 启动恢复时跳过的坏分片数 */
  skippedShards: number;
  now: number;
}

export interface StorageHealthRow {
  id: StorageLayerId;
  name: string;
  status: 'ok' | 'warn' | 'missing';
  detail: string;
}

export interface StorageHealthReport {
  verdict: 'good' | 'warn' | 'risk';
  rows: StorageHealthRow[];
  advice: string;
  checkedAt: number;
}

/** 一个备份层落后最老活层超过这个时长 → 提醒 */
export const LAYER_LAG_WARN_MS = 24 * 60 * 60 * 1000;
/** 超过这个时长没备份 → 提醒 */
export const BACKUP_STALE_WARN_MS = 30 * 24 * 60 * 60 * 1000;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatSince(now: number, ts: number): string {
  const gap = Math.max(0, now - ts);
  if (gap < 60_000) return '刚刚';
  if (gap < 3_600_000) return `${Math.round(gap / 60_000)} 分钟前`;
  if (gap < 86_400_000) return `${Math.round(gap / 3_600_000)} 小时前`;
  return `${Math.round(gap / 86_400_000)} 天前`;
}

export function buildStorageHealth(input: StorageHealthInput): StorageHealthReport {
  const { layers, lastBackupTs, browserPersisted, skippedShards, now } = input;
  const warnings: string[] = [];
  const alive = layers.filter((l) => l.ok && typeof l.ts === 'number' && l.ts > 0);
  const newest = alive.reduce((max, l) => Math.max(max, l.ts ?? 0), 0);

  const rows: StorageHealthRow[] = layers.map((layer) => {
    if (!layer.ok || !layer.ts) {
      return { id: layer.id, name: layer.name, status: 'missing', detail: layer.ok ? '还没有数据' : '不可用' };
    }
    const parts = [formatSince(now, layer.ts)];
    if (typeof layer.sizeBytes === 'number' && layer.sizeBytes > 0) parts.push(formatBytes(layer.sizeBytes));
    if (typeof layer.sessionCount === 'number' && layer.sessionCount > 0) parts.push(`${layer.sessionCount} 个存档`);
    const lag = newest - layer.ts;
    if (lag > LAYER_LAG_WARN_MS) {
      warnings.push(`${layer.name}比最新一层落后 ${Math.round(lag / 3_600_000)} 小时`);
      return { id: layer.id, name: layer.name, status: 'warn', detail: `${parts.join(' · ')}（落后于最新一层）` };
    }
    return { id: layer.id, name: layer.name, status: 'ok', detail: parts.join(' · ') };
  });

  if (alive.length === 0) {
    return {
      verdict: 'risk',
      rows,
      advice: '还没检测到任何本地存档层：请先导出一份 JSON 备份，确认存储没被浏览器禁用。',
      checkedAt: now,
    };
  }

  if (browserPersisted === 'best-effort') {
    warnings.push('浏览器还没锁定持久存储配额');
  }
  if (skippedShards > 0) {
    warnings.push(`启动时跳过了 ${skippedShards} 个损坏分片`);
  }
  if (!lastBackupTs || lastBackupTs <= 0) {
    warnings.push('还没有导出过备份');
  } else if (now - lastBackupTs > BACKUP_STALE_WARN_MS) {
    warnings.push(`上次备份是 ${Math.round((now - lastBackupTs) / 86_400_000)} 天前`);
  }

  if (warnings.length > 0) {
    return {
      verdict: 'warn',
      rows,
      advice: `${warnings.join('；')}。建议导出一份 JSON 备份，并确认「绑定本地自动备份文件夹」可用。`,
      checkedAt: now,
    };
  }

  return {
    verdict: 'good',
    rows,
    advice: `各层存档都正常，上次备份 ${formatSince(now, lastBackupTs)}。`,
    checkedAt: now,
  };
}

export const STORAGE_HEALTH_VERDICT_LABEL: Record<StorageHealthReport['verdict'], string> = {
  good: '一切正常',
  warn: '有一点要注意',
  risk: '有风险',
};

export function buildStorageHealthJson(report: StorageHealthReport): string {
  return JSON.stringify(
    {
      summary: STORAGE_HEALTH_VERDICT_LABEL[report.verdict],
      advice: report.advice,
      checkedAt: report.checkedAt,
      rows: report.rows,
    },
    null,
    2
  );
}