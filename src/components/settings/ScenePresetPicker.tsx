import React, { useState } from 'react';
import { Cpu, Server, Swords } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import {
  HARDWARE_PRESETS,
  HARDWARE_PRESET_GROUPS,
  buildHardwarePresetPatch,
  buildHardwarePresetPlotPatch,
  type DiscoverHardwarePreset,
  type HardwarePresetId,
} from '../../utils/discoverFeed.ts';
import { Alert, Button } from '../ui/index.ts';

interface ScenePresetPickerProps {
  /** 紧凑排版：AI 管家面板里用 */
  compact?: boolean;
  /** 套用成功后的回调，供调用方接管提示 */
  onApplied?: (message: string) => void;
}

const GROUP_ICON: Record<DiscoverHardwarePreset['group'], React.ReactNode> = {
  hardware: <Cpu className="h-3 w-3" />,
  cloud: <Server className="h-3 w-3" />,
  trpg: <Swords className="h-3 w-3" />,
};

/**
 * 场景与硬件一键预设：把采样、超时、后台任务与旁路策略一次配齐。
 * 绝不改动接口地址与密钥；跑团预设只写入当前存档的跑团规则。
 */
export const ScenePresetPicker: React.FC<ScenePresetPickerProps> = ({
  compact = false,
  onApplied,
}) => {
  const { apiConfig, updateApiConfig, activeSession, updateSessionMeta } = useAppStore();
  const [notice, setNotice] = useState<string | null>(null);

  const apply = (id: HardwarePresetId) => {
    const preset = HARDWARE_PRESETS.find((p) => p.id === id);
    const patch = buildHardwarePresetPatch(id, apiConfig);
    if (!preset || !patch) return;

    updateApiConfig(patch);
    const plot = activeSession ? buildHardwarePresetPlotPatch(id, activeSession.plot) : null;
    if (plot && activeSession) updateSessionMeta(activeSession.id, { plot });

    const message = [
      `已套用「${preset.label}」`,
      plot ? '跑团规则已写入当前存档' : '',
      patch.model ? `模型 ${patch.model}` : '模型名保持不变',
      '采样 / 超时 / 旁路策略已配齐',
    ]
      .filter(Boolean)
      .join('：');
    setNotice(message);
    onApplied?.(message);
  };

  return (
    <div className={compact ? 'space-y-2' : 'space-y-2.5'}>
      {!compact && (
        <p className="text-[11px] leading-relaxed text-fg-muted">
          按机器与玩法一键对齐采样、超时和旁路策略；接口地址与密钥一律不动，套用后仍可逐项微调。
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        {HARDWARE_PRESET_GROUPS.map(({ group, label }) => {
          const presets = HARDWARE_PRESETS.filter((p) => p.group === group);
          if (presets.length === 0) return null;
          return (
            <div key={group} className="space-y-1.5 rounded-xl border border-line/70 bg-inset/40 p-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-fg-muted">
                {GROUP_ICON[group]}
                <span>{label}</span>
              </div>
              <div className="flex flex-col gap-1.5">
                {presets.map((preset) => (
                  <Button
                    key={preset.id}
                    size="xs"
                    variant="secondary"
                    title={preset.description}
                    onClick={() => apply(preset.id)}
                    className="justify-start text-left"
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {notice && (
        <Alert tone="success" icon={false}>
          {notice}
        </Alert>
      )}
    </div>
  );
};

export default ScenePresetPicker;
