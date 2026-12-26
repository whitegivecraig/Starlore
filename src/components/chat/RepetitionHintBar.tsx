/**
 * 长线复读轻提醒条（v0.7.4 M3）。
 *
 * 生成结束后只对最新一条 assistant 回复做一次检测（纯函数见 utils/repetitionHint.ts）。
 * 命中时在输入框上方给一条不挡路的小提示：可以一键把「防复读强度」切到 strong，
 * 也可以直接重生成，或者忽略这条消息。不做强行截断、不弹模态窗、不打扰流式输出。
 */

import React, { useMemo, useState } from 'react';
import { RefreshCw, Repeat } from 'lucide-react';
import { useAppActions, useAppConfig, useAppSessions } from '../../store/useAppStore.ts';
import { detectRepetition } from '../../utils/repetitionHint.ts';
import { readUiPref, writeUiPref } from '../../utils/uiPrefs.ts';
import { Button } from '../ui/index.ts';

const DISMISS_KEY = 'starlore.repetitionHint.dismissed';
const MAX_DISMISSED = 20;

function readDismissed(): string[] {
  try {
    const parsed = JSON.parse(readUiPref(DISMISS_KEY, '[]')) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const RepetitionHintBar: React.FC<{
  isStreaming: boolean;
  onRegenerate: (messageId: string) => void;
}> = ({ isStreaming, onRegenerate }) => {
  const { activeSession } = useAppSessions();
  const { apiConfig } = useAppConfig();
  const { updateApiConfig } = useAppActions();
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);

  const { lastId, hint } = useMemo(() => {
    const msgs = activeSession.messages;
    let lastIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].role === 'assistant' && msgs[i].content.trim().length > 0) {
        lastIdx = i;
        break;
      }
    }
    if (lastIdx < 0) return { lastId: '', hint: null };
    let prevContent = '';
    for (let i = lastIdx - 1; i >= 0; i -= 1) {
      if (msgs[i].role === 'assistant' && msgs[i].content.trim().length > 0) {
        prevContent = msgs[i].content;
        break;
      }
    }
    return { lastId: msgs[lastIdx].id, hint: detectRepetition(msgs[lastIdx].content, prevContent) };
  }, [activeSession.messages]);

  if (isStreaming || !hint || hint.level === 'none' || !lastId) return null;
  if (dismissed.includes(lastId)) return null;

  const percent = Math.round(hint.overlapRatio * 100);
  const alreadyStrong = apiConfig.antiRepeat === 'strong';
  const dismiss = () => {
    const next = [lastId, ...dismissed.filter((x) => x !== lastId)].slice(0, MAX_DISMISSED);
    setDismissed(next);
    writeUiPref(DISMISS_KEY, JSON.stringify(next));
  };

  return (
    <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-t border-line bg-warn-soft px-3 py-1.5 text-[11px] text-warn-fg">
      <span className="flex min-w-0 items-center gap-1.5">
        <Repeat className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">
          {hint.level === 'strong'
            ? `这条回复有约 ${percent}% 与上一条重复，像是复读了`
            : `这条回复有约 ${percent}% 和前面重复，注意别让它绕圈`}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        {!alreadyStrong && (
          <Button size="xs" variant="warn" onClick={() => updateApiConfig({ antiRepeat: 'strong' })}>
            开启强防复读
          </Button>
        )}
        <Button
          size="xs"
          icon={<RefreshCw className="h-3 w-3" />}
          disabled={isStreaming}
          onClick={() => onRegenerate(lastId)}
        >
          重新生成
        </Button>
        <Button size="xs" variant="ghost" onClick={dismiss}>
          忽略
        </Button>
      </span>
    </div>
  );
};