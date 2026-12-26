/**
 * 存档体检卡片（v0.7.4 M1）。
 *
 * 把各层持久化状态（本地快照 / IndexedDB / OPFS / 原生保险库 / 备份文件夹）
 * 与备份习惯汇总成一张小卡片：每层最后写入时间、占用、上次备份距今天数，
 * 一键「重新体检」和「导出体检报告 JSON」。挂在「整包数据备份」区块里。
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Download, HeartPulse, RefreshCw } from 'lucide-react';
import { loadLocalSnapshot, getShardedVaultInfo } from '../../utils/persistStore.ts';
import {
  getBackupDirectoryInfo,
  getBrowserPersistenceStatus,
  getLastBackupTs,
  getNativeVaultInfo,
  isTauriVaultAvailable,
} from '../../utils/localVault.ts';
import { getOpfsVaultInfo } from '../../utils/opfsVault.ts';
import { getRecoveryDiag } from '../../utils/recoveryDiag.ts';
import {
  buildStorageHealth,
  buildStorageHealthJson,
  STORAGE_HEALTH_VERDICT_LABEL,
  type StorageHealthReport,
  type StorageLayerHealth,
} from '../../utils/storageHealth.ts';
import { downloadTextFile } from '../../utils/fileDownload.ts';
import { Alert, Badge, Button } from '../ui/index.ts';

const VERDICT_TONE = { good: 'success', warn: 'warn', risk: 'danger' } as const;

async function collectReport(): Promise<StorageHealthReport> {
  const now = Date.now();
  const layers: StorageLayerHealth[] = [];

  const snapshot = loadLocalSnapshot();
  layers.push({
    id: 'local-snapshot',
    name: '本地快照（localStorage）',
    ts: snapshot?.ts ?? null,
    ok: true,
  });

  const sharded = await getShardedVaultInfo();
  layers.push({
    id: 'indexeddb',
    name: 'IndexedDB 分片',
    ts: sharded.ts,
    sessionCount: sharded.sessionCount,
    ok: true,
  });

  let browserPersisted: 'persisted' | 'best-effort' | 'unsupported' = 'unsupported';
  if (isTauriVaultAvailable()) {
    const info = await getNativeVaultInfo();
    layers.push({
      id: 'native-vault',
      name: '原生保险库',
      ts: info?.ts ?? null,
      sizeBytes: info?.sizeBytes ?? null,
      sessionCount: info?.sessionCount ?? null,
      ok: !!info,
    });
  } else {
    const [persisted, opfs, dirInfo] = await Promise.all([
      getBrowserPersistenceStatus(),
      getOpfsVaultInfo(),
      getBackupDirectoryInfo(),
    ]);
    browserPersisted = persisted;
    layers.push({
      id: 'opfs',
      name: 'OPFS 私有镜像',
      ts: opfs.exists ? opfs.ts : null,
      sessionCount: opfs.sessionCount,
      ok: opfs.supported,
    });
    if (dirInfo) {
      layers.push({ id: 'backup-dir', name: `备份文件夹「${dirInfo.name}」`, ts: dirInfo.ts, ok: true });
    }
  }

  return buildStorageHealth({
    layers,
    lastBackupTs: getLastBackupTs(),
    browserPersisted,
    skippedShards: getRecoveryDiag()?.skippedShards.length ?? 0,
    now,
  });
}

export const StorageHealthCard: React.FC = () => {
  const [report, setReport] = useState<StorageHealthReport | null>(null);
  const [busy, setBusy] = useState(false);

  const runCheck = useCallback(async () => {
    setBusy(true);
    try {
      setReport(await collectReport());
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void collectReport().then((next) => {
      if (alive) setReport(next);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="space-y-1.5 rounded-xl border border-line bg-inset/60 p-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1 font-medium text-fg">
          <HeartPulse className="h-3.5 w-3.5 text-accent" />
          存档体检
        </span>
        <div className="flex items-center gap-1.5">
          {report && (
            <Badge tone={VERDICT_TONE[report.verdict]}>{STORAGE_HEALTH_VERDICT_LABEL[report.verdict]}</Badge>
          )}
          <Button size="xs" variant="ghost" loading={busy} icon={<RefreshCw className="h-3 w-3" />} onClick={() => void runCheck()}>
            重新体检
          </Button>
          {report && (
            <Button
              size="xs"
              variant="ghost"
              icon={<Download className="h-3 w-3" />}
              onClick={() =>
                downloadTextFile(
                  'starlore-storage-health.json',
                  buildStorageHealthJson(report),
                  'application/json;charset=utf-8'
                )
              }
            >
              导出报告
            </Button>
          )}
        </div>
      </div>

      {report && (
        <>
          <ul className="space-y-1">
            {report.rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={
                      row.status === 'ok'
                        ? 'h-1.5 w-1.5 shrink-0 rounded-full bg-success'
                        : row.status === 'warn'
                          ? 'h-1.5 w-1.5 shrink-0 rounded-full bg-warn-fg'
                          : 'h-1.5 w-1.5 shrink-0 rounded-full bg-fg-subtle'
                    }
                  />
                  <span className="truncate text-[11px] text-fg">{row.name}</span>
                </span>
                <span className="text-[11px] tabular-nums text-fg-muted">{row.detail}</span>
              </li>
            ))}
          </ul>
          <Alert tone={report.verdict === 'good' ? 'success' : report.verdict === 'risk' ? 'danger' : 'warn'}>
            {report.advice}
          </Alert>
        </>
      )}
    </div>
  );
};