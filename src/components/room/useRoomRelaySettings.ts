/**
 * 自建中转设置的本地状态：编辑态、草稿、探测结果，以及保存测速 / 恢复默认。
 */

import { useState } from 'react';
import { pingRelay } from '../../utils/syncClient.ts';
import type { RelayProbeState } from './RoomRelaySettings.tsx';

export function useRoomRelaySettings(
  initialRelayUrl: string | undefined,
  storedRelayUrl: string | undefined,
  updateApiConfig: (patch: { syncRelayUrl: string }) => void
): {
  editing: boolean;
  draft: string;
  probe: RelayProbeState | null;
  toggleEdit: () => void;
  changeDraft: (value: string) => void;
  save: () => Promise<void>;
  reset: () => void;
} {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => initialRelayUrl || storedRelayUrl || '');
  const [probe, setProbe] = useState<RelayProbeState | null>(null);

  const save = async () => {
    const trimmed = draft.trim().replace(/\/+$/, '');
    updateApiConfig({ syncRelayUrl: trimmed });
    if (!trimmed) {
      setProbe({ ok: true, msg: '已恢复站点默认中转。' });
      return;
    }
    setProbe({ testing: true, msg: '正在探测中转连通性…' });
    const res = await pingRelay(trimmed);
    setProbe({
      ok: res.ok,
      msg: res.ok ? `中转可用：${trimmed}` : `连通失败：${res.detail}`,
    });
  };

  const toggleEdit = () => {
    setDraft(storedRelayUrl || '');
    setProbe(null);
    setEditing((v) => !v);
  };

  const reset = () => {
    setDraft('');
    updateApiConfig({ syncRelayUrl: '' });
    setProbe({ ok: true, msg: '已恢复站点默认中转。' });
  };

  return { editing, draft, probe, toggleEdit, changeDraft: setDraft, save, reset };
}
