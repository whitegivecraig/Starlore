import React, { useState } from 'react';
import type { ContextDiagnostic } from '../utils/contextDiagnostics.ts';

/**
 * 诊断卡片的快捷操作区：
 * - 带 `applyContextWindow` 载荷的卡片（本地小上下文模型防爆）：一键把窗口收紧到安全值，
 *   应用后按钮转为成功态并回显参数；
 * - 其余卡片沿用「跳转设置页」的既有行为。
 *
 * 「已应用」状态放在组件内部：它只服务于这一颗按钮的反馈，不值得上提到整个透视面板。
 */
interface ContextDiagnosticActionProps {
  diagnostic: ContextDiagnostic;
  onClose: () => void;
  onOpenSettings: (tab: 'api' | 'worldbooks' | 'memory') => void;
  onApplyPreset: (preset: { contextWindow: number; maxTokens: number }) => void;
}

export const ContextDiagnosticAction: React.FC<ContextDiagnosticActionProps> = ({
  diagnostic,
  onClose,
  onOpenSettings,
  onApplyPreset,
}) => {
  const preset = diagnostic.applyContextWindow;
  const [applied, setApplied] = useState<{ contextWindow: number; maxTokens: number } | null>(
    null
  );

  if (!preset) {
    return diagnostic.actionLabel && diagnostic.settingsTab ? (
      <button
        type="button"
        onClick={() => {
          onClose();
          onOpenSettings(diagnostic.settingsTab!);
        }}
        className="cursor-pointer whitespace-nowrap text-[11px] underline"
      >
        {diagnostic.actionLabel}
      </button>
    ) : undefined;
  }

  const appliedThis = applied !== null;

  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <button
        type="button"
        onClick={() => {
          onApplyPreset(preset);
          setApplied(preset);
        }}
        disabled={appliedThis}
        className={`whitespace-nowrap text-[11px] underline ${
          appliedThis ? 'cursor-default text-success-fg no-underline' : 'cursor-pointer'
        }`}
      >
        {appliedThis
          ? `已收紧为 ${applied.contextWindow} 轮 · ${applied.maxTokens} token`
          : diagnostic.actionLabel}
      </button>
      {!appliedThis && <span className="text-[11px] text-fg-subtle">立即生效，可在「接口与模型」改回</span>}
    </span>
  );
};
