import React, { useState } from 'react';
import { Check, Layers3, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { ApiConfig } from '../../types/index.ts';
import { activeProfileOf, suggestProfileName } from '../../utils/apiProfiles.ts';
import { Button, Input, Select } from '../ui/index.ts';

interface ApiProfileBarProps {
  config: ApiConfig;
  onSwitch: (id: string) => void;
  onCreate: (name?: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

/**
 * 接口配置档切换条：同一台机器上可以并存多套 DeepSeek / OpenAI 兼容接口
 * （不同中转、不同 Key、不同模型），一键切换，不必反复改 Base URL。
 */
export const ApiProfileBar: React.FC<ApiProfileBarProps> = ({
  config,
  onSwitch,
  onCreate,
  onRename,
  onDelete,
}) => {
  const profiles = config.profiles ?? [];
  const active = activeProfileOf(config);
  const [mode, setMode] = useState<'idle' | 'create' | 'rename'>('idle');
  const [draft, setDraft] = useState('');

  const startCreate = () => {
    setDraft(suggestProfileName(config));
    setMode('create');
  };
  const startRename = () => {
    if (!active) return;
    setDraft(active.name);
    setMode('rename');
  };
  const commit = () => {
    const name = draft.trim();
    if (name) {
      if (mode === 'create') onCreate(name);
      if (mode === 'rename' && active) onRename(active.id, name);
    }
    setMode('idle');
    setDraft('');
  };

  return (
    <div className="rounded-[var(--radius-control)] border border-line bg-inset p-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] text-fg-muted">
          <Layers3 className="h-3.5 w-3.5 text-accent" />
          接口配置档
          <span className="text-fg-subtle">· {profiles.length} 套</span>
        </span>
        {mode === 'idle' && (
          <span className="text-[10px] text-fg-subtle">切换时自动保存当前修改</span>
        )}
      </div>

      {mode === 'idle' ? (
        <>
          <Select
            value={active?.id ?? ''}
            onChange={(e) => onSwitch(e.target.value)}
            aria-label="切换接口配置档"
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Button size="xs" icon={<Plus className="h-3 w-3" />} onClick={startCreate}>
              另存为新档
            </Button>
            <Button size="xs" variant="ghost" icon={<Pencil className="h-3 w-3" />} onClick={startRename}>
              重命名
            </Button>
            <Button
              size="xs"
              variant="ghost"
              icon={<Trash2 className="h-3 w-3" />}
              disabled={profiles.length <= 1}
              title={profiles.length <= 1 ? '至少保留一个配置档' : '删除当前配置档'}
              onClick={() => active && onDelete(active.id)}
            >
              删除
            </Button>
          </div>
          <p className="mt-1.5 text-[10px] leading-relaxed text-fg-subtle">
            可为多个 DeepSeek / OpenAI 中转各存一档，含各自的 Key、模型与参数；全部只存在本机。
          </p>
        </>
      ) : (
        <div className="flex items-center gap-1.5">
          <Input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') setMode('idle');
            }}
            placeholder={mode === 'create' ? '新档位名称' : '档位名称'}
            aria-label={mode === 'create' ? '新档位名称' : '档位名称'}
          />
          <Button
            size="icon-sm"
            variant="success"
            title="保存"
            aria-label="保存"
            onClick={commit}
          >
            <Check className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            title="取消"
            aria-label="取消"
            onClick={() => setMode('idle')}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
    </div>
  );
};
