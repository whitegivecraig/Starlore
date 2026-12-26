/**
 * 「上一版存档」回滚卡片（v0.7.4 M1）。
 *
 * 写盘前会把分片的上一版存成 .prev.json（OPFS 私有镜像 / 绑定备份文件夹，见 shardPrevVault.ts）。
 * 这里展示上一版的时间，并允许二次确认后回滚；回滚会把结果直接写进各层再重载页面，
 * 避免旧的「更新的一层」在重载后把回滚结果又盖回去。
 * 原生保险库（Tauri）的上一版轮转不在本版范围，Tauri 下不显示本卡片。
 */

import React, { useCallback, useEffect, useState } from 'react';
import { History, RotateCcw } from 'lucide-react';
import { useAppActions } from '../../store/useAppStore.ts';
import { normalizePersistedState } from '../../store/stateNormalizer.ts';
import { buildPrevSnapshotJson, getOpfsPrevInfo, rollbackOpfsToPrev } from '../../utils/opfsPrevRollback.ts';
import { describeAge } from '../../utils/shardRotation.ts';
import { saveShardedState } from '../../utils/persistStore.ts';
import { saveShardedOpfsVault } from '../../utils/opfsVault.ts';
import { isTauriVaultAvailable } from '../../utils/localVault.ts';
import { Alert, Badge, Button } from '../ui/index.ts';

export const PrevVersionCard: React.FC = () => {
  const { importAllData } = useAppActions();
  const [info, setInfo] = useState<{ exists: boolean; ts: number | null; ageLabel: string } | null>(null);
  const [stage, setStage] = useState<'idle' | 'confirm' | 'working'>('idle');
  const [msg, setMsg] = useState<string | null>(null);
  const hidden = isTauriVaultAvailable();

  const refresh = useCallback(async () => {
    const raw = await getOpfsPrevInfo();
    setInfo({ ...raw, ageLabel: raw.ts ? describeAge(raw.ts, Date.now()) : '' });
  }, []);

  useEffect(() => {
    if (hidden) return;
    let alive = true;
    void getOpfsPrevInfo().then((raw) => {
      if (alive) setInfo({ ...raw, ageLabel: raw.ts ? describeAge(raw.ts, Date.now()) : '' });
    });
    return () => {
      alive = false;
    };
  }, [hidden]);

  if (hidden) return null;

  const doRollback = async () => {
    setStage('working');
    setMsg(null);
    const snap = await rollbackOpfsToPrev();
    if (!snap) {
      setStage('idle');
      setMsg('没找到可回滚的上一版，可能刚被新的保存刷新过。');
      await refresh();
      return;
    }
    const normalized = normalizePersistedState(snap.state);
    const now = Date.now();
    // 先把回滚结果直接写进分片层（比等 React 防抖落盘可靠），重载后不会被「更新」的旧层抢回来
    await Promise.all([saveShardedState(null, normalized, now), saveShardedOpfsVault(null, normalized, now)]);
    const res = await importAllData(buildPrevSnapshotJson({ state: normalized, ts: snap.ts }));
    if (!res.ok) {
      setStage('idle');
      setMsg(`回滚失败：${res.error}`);
      return;
    }
    setMsg('已回滚到上一版，正在重新载入…');
    window.setTimeout(() => window.location.reload(), 400);
  };

  return (
    <div className="space-y-1.5 rounded-xl border border-line bg-inset/60 p-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1 font-medium text-fg">
          <History className="h-3.5 w-3.5 text-accent" />
          上一版存档
        </span>
        {info?.exists && info.ts !== null && <Badge tone="info">{info.ageLabel}</Badge>}
      </div>

      {info?.exists ? (
        <>
          <p className="text-[11px] leading-relaxed text-fg-muted">
            上次写盘前自动保留的版本（{info.ts ? new Date(info.ts).toLocaleString('zh-CN', { hour12: false }) : '时间未知'}）。
            回滚会用这一版替换现在的存档并重新载入。
          </p>
          {stage === 'idle' && (
            <Button size="xs" icon={<RotateCcw className="h-3 w-3" />} onClick={() => setStage('confirm')}>
              回滚到上一版
            </Button>
          )}
          {stage === 'confirm' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="xs" variant="danger" onClick={() => void doRollback()}>
                确认回滚（替换当前存档）
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setStage('idle')}>
                取消
              </Button>
            </div>
          )}
          {stage === 'working' && <p className="text-[11px] text-fg-muted">正在回滚…</p>}
        </>
      ) : (
        <p className="text-[11px] text-fg-muted">
          还没有上一版：下一次写盘开始保留「上一次的快照」，出问题时可以回到它。
        </p>
      )}

      {msg && <Alert tone={msg.startsWith('已回滚') ? 'success' : 'warn'}>{msg}</Alert>}
    </div>
  );
};