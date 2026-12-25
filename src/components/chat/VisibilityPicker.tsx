import React from 'react';
import { X } from 'lucide-react';
import { Button } from '../ui/index.ts';

interface VisibilityPickerProps {
  candidates: Array<{ id: string; name: string }>;
  draft: string[];
  onChangeDraft: (updater: (prev: string[]) => string[]) => void;
  onSave: () => void;
  onClose: () => void;
}

/** 战争迷雾：知情范围勾选面板（一个都不勾 = 全场公开） */
export const VisibilityPicker: React.FC<VisibilityPickerProps> = ({
  candidates,
  draft,
  onChangeDraft,
  onSave,
  onClose,
}) => (
  <div className="mt-1 w-full max-w-sm rounded-xl border border-line bg-raised/95 p-2 shadow-lg">
    <div className="mb-1 flex items-center justify-between gap-2">
      <span className="text-[11px] text-fg-subtle">谁知道这条消息（都不勾 = 全场公开）</span>
      <button
        type="button"
        onClick={onClose}
        className="shrink-0 cursor-pointer rounded p-1.5 text-fg-subtle transition-colors hover:text-fg"
        aria-label="关闭知情范围面板"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
    <div className="grid max-h-40 gap-1 overflow-y-auto sm:grid-cols-2">
      {candidates.map((c) => {
        const checked = draft.includes(c.id);
        return (
          <label
            key={c.id}
            className="flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-[11px] text-fg hover:bg-hover/50"
          >
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) =>
                onChangeDraft((prev) =>
                  e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id)
                )
              }
              className="accent-accent"
            />
            <span className="truncate">{c.name}</span>
          </label>
        );
      })}
    </div>
    <div className="mt-1.5 flex items-center justify-end gap-1.5">
      <Button size="xs" variant="ghost" onClick={() => onChangeDraft(() => [])}>
        全场公开
      </Button>
      <Button size="xs" variant="primary" onClick={onSave}>
        保存
      </Button>
    </div>
  </div>
);
