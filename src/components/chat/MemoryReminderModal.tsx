/**
 * 记忆引擎轻量提醒（v0.6.0 P6）：把「要不要开自动记忆」的决定权交给用户。
 *
 * 只在 ChatOverlays 里按 reminderPolicy 的条件挂载，并整体走 lazyWithRetry，
 * 首屏主包 0 字节。三个出口分别对应：完整引擎（幕志 + 事实）、零费事实兜底、
 * 明确忽略（写 localStorage，之后不再弹）。
 */

import React from 'react';
import { Brain, ShieldCheck } from 'lucide-react';
import { useAppActions } from '../../store/useAppStore.ts';
import { MEMORY_REMINDER_STORAGE_KEY } from '../../utils/memory/reminderPolicy.ts';
import { Button, Modal } from '../ui/index.ts';

interface MemoryReminderModalProps {
  open: boolean;
  onClose: () => void;
}

export const MemoryReminderModal: React.FC<MemoryReminderModalProps> = ({ open, onClose }) => {
  const { updateApiConfig } = useAppActions();

  /** 开开关的出口顺手把忽略标记写上：用户已做选择，不必下次再问 */
  const choose = (patch: { autoSummary?: boolean; autoFactGuard?: boolean }) => {
    updateApiConfig(patch);
    try {
      localStorage.setItem(MEMORY_REMINDER_STORAGE_KEY, '1');
    } catch {
      /* 隐私模式等场景写不进本地存储，不影响本次选择 */
    }
    onClose();
  };

  const dismiss = () => {
    try {
      localStorage.setItem(MEMORY_REMINDER_STORAGE_KEY, '1');
    } catch {
      /* 同上：写不进也只影响本机会不会再弹 */
    }
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="给这段剧情开一个长期记忆？"
      subtitle="对话变长后，模型只能看到最近若干条消息；早期的关键事件与人设细节容易被冲淡。"
      icon={<Brain className="h-4 w-4 text-accent" />}
      maxWidthClass="max-w-md"
      closeLabel="稍后再说"
      footer={
        <div className="flex flex-col gap-2">
          <Button variant="primary" onClick={() => choose({ autoSummary: true })}>
            开启完整记忆引擎（幕志 + 事实）
          </Button>
          <Button
            variant="accent-soft"
            icon={<ShieldCheck className="h-3.5 w-3.5" />}
            onClick={() => choose({ autoFactGuard: true })}
          >
            仅开零费事实捕捉（不调模型）
          </Button>
          <Button variant="ghost" size="sm" onClick={dismiss}>
            暂不需要，不再提醒
          </Button>
        </div>
      }
    >
      <ul className="list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-fg-muted">
        <li>完整引擎：攒够阈值自动封存「不可变幕志」，并抽取常驻事实索引（会调用模型）。</li>
        <li>零费事实捕捉：只用确定性规则扫描新消息里的锚点词，不花任何 Token。</li>
        <li>随时可以在「设置 → 剧情记忆」里改主意，或继续用手动总结。</li>
      </ul>
    </Modal>
  );
};
