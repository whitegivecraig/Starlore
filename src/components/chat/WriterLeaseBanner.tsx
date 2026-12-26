/**
 * 跨标签页只读提示横幅（v0.7.4 M1）。
 *
 * 同一个应用开着两个窗口时，只有拿到写租约的窗口负责落盘（见 utils/writerLease.ts），
 * 其余窗口这里提示「本窗口已暂停自动保存」，并给一个二次确认的「在这里接管」。
 */

import React, { useState, useSyncExternalStore } from 'react';
import { CopyX } from 'lucide-react';
import { browserWriterLease } from '../../utils/writerLease.ts';
import { Alert, Button } from '../ui/index.ts';

const subscribe = (fn: () => void) => browserWriterLease.subscribe(fn);
const getRole = () => browserWriterLease.role();

export const WriterLeaseBanner: React.FC = () => {
  const role = useSyncExternalStore(subscribe, getRole, getRole);
  const [confirming, setConfirming] = useState(false);

  if (role !== 'follower') return null;

  return (
    <div className="relative z-10 px-3 pt-2">
      <Alert
        tone="warn"
        icon={<CopyX className="mt-px h-3.5 w-3.5 shrink-0" />}
        title="另一个窗口正在使用这份存档"
        action={
          confirming ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                size="xs"
                variant="warn"
                onClick={() => {
                  void browserWriterLease.takeOver().then(() => setConfirming(false));
                }}
              >
                确认接管
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
                取消
              </Button>
            </div>
          ) : (
            <Button size="xs" onClick={() => setConfirming(true)}>
              在这里接管
            </Button>
          )
        }
      >
        本窗口已暂停自动保存，避免两个窗口互相覆盖存档。关闭另一个窗口后刷新页面即可恢复，或者直接接管它。
      </Alert>
    </div>
  );
};