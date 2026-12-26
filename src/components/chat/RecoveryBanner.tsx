/**
 * 启动恢复诊断横幅（v0.7.4 M1）。
 *
 * 只在水合「跳过分片 / 从次级层恢复」时出现（见 recoveryDiag.shouldShowRecoveryDiag），
 * 正常冷启动不会打扰。可以「知道了」（本机记住这条诊断已读）或导出诊断 JSON。
 */

import React, { useSyncExternalStore, useState } from 'react';
import { History } from 'lucide-react';
import {
  buildRecoveryDiagJson,
  describeRecovery,
  dismissRecoveryDiag,
  getRecoveryDiag,
  isRecoveryDiagDismissed,
  shouldShowRecoveryDiag,
  subscribeRecoveryDiag,
} from '../../utils/recoveryDiag.ts';
import { downloadTextFile } from '../../utils/exportMarkdown.ts';
import { Alert, Button } from '../ui/index.ts';

export const RecoveryBanner: React.FC = () => {
  const diag = useSyncExternalStore(subscribeRecoveryDiag, getRecoveryDiag, getRecoveryDiag);
  const [, forceRender] = useState(0);

  if (!diag || !shouldShowRecoveryDiag(diag) || isRecoveryDiagDismissed(diag)) return null;

  const exportDiag = () =>
    downloadTextFile('starlore-recovery-diag.json', buildRecoveryDiagJson(diag), 'application/json;charset=utf-8');

  return (
    <div className="relative z-10 px-3 pt-2">
      <Alert
        tone="info"
        icon={<History className="mt-px h-3.5 w-3.5 shrink-0" />}
        title="本次启动的恢复来源"
        action={
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="xs" onClick={exportDiag}>
              导出诊断
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                dismissRecoveryDiag(diag);
                forceRender((n) => n + 1);
              }}
            >
              知道了
            </Button>
          </div>
        }
      >
        {describeRecovery(diag)}
        {diag.skippedShards.length > 0 && (
          <span className="block truncate font-mono opacity-80">
            跳过：{diag.skippedShards.slice(0, 6).join('、')}
            {diag.skippedShards.length > 6 ? ` 等 ${diag.skippedShards.length} 条` : ''}
          </span>
        )}
      </Alert>
    </div>
  );
};