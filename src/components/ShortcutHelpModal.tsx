import React, { useMemo } from 'react';
import { Keyboard } from 'lucide-react';
import { Modal } from './ui/index.ts';
import {
  SHORTCUT_DEFS,
  detectShortcutPlatform,
  formatShortcutKeys,
} from '../utils/shortcuts.ts';

interface ShortcutHelpModalProps {
  open: boolean;
  onClose: () => void;
}

/** 全局快捷键速查弹窗（按平台显示 Ctrl / ⌘） */
export const ShortcutHelpModal: React.FC<ShortcutHelpModalProps> = ({ open, onClose }) => {
  const platform = useMemo(() => detectShortcutPlatform(), []);
  const groups = useMemo(() => {
    const map = new Map<string, typeof SHORTCUT_DEFS[number][]>();
    for (const def of SHORTCUT_DEFS) {
      const list = map.get(def.group) ?? [];
      list.push(def);
      map.set(def.group, list);
    }
    return Array.from(map.entries());
  }, []);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="快捷键速查"
      subtitle="在输入框内编辑文字时，除 Esc 外全局快捷键会自动抑制。"
      icon={<Keyboard className="h-4 w-4 text-accent" />}
      maxWidthClass="max-w-md"
      closeLabel="关闭快捷键速查"
      z={70}
    >
      <div className="space-y-4">
        {groups.map(([group, defs]) => (
          <section key={group}>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
              {group}
            </h3>
            <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-inset/50">
              {defs.map((def) => (
                <li
                  key={def.id}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-xs transition-colors hover:bg-hover/45"
                >
                  <span className="text-fg">{def.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {formatShortcutKeys(def, platform).map((k) => (
                      <kbd
                        key={k}
                        className="inline-flex min-w-[1.5rem] items-center justify-center rounded-md border border-line-strong bg-raised px-1.5 py-0.5 font-mono text-[11px] leading-tight text-fg-muted shadow-[0_1px_0_0_var(--line-strong)]"
                      >
                        {k}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
};
