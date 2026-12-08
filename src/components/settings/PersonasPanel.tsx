import React, { useState } from 'react';
import { Check, Plus, Save, Trash2, Users } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { uid } from '../../utils/id';
import { AvatarInline } from '../Avatar';
import { Button, Field, IconButton, Input, SectionCard, Textarea } from '../ui';
import { cn } from '../ui/cn';
import type { UserPersona } from '../../types';

const SCENE_MODES = [
  {
    key: 'multi' as const,
    label: '多人同场',
    desc: '所有面具的发言都进上下文，按发言人区分',
  },
  {
    key: 'solo' as const,
    label: '单线隔离',
    desc: '只有当前面具的发言进上下文，旧发言只显示',
  },
];

export const PersonasPanel: React.FC = () => {
  const { personas, activeSession, upsertPersona, deletePersona, updateSessionMeta } =
    useAppStore();

  const [editing, setEditing] = useState<UserPersona | null>(null);
  const sceneMode = activeSession.sceneMode ?? 'multi';

  const startNew = () => {
    setEditing({
      id: uid('persona'),
      name: '新身份',
      avatar: '🎭',
      description: '',
    });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || !editing.name.trim()) return;
    upsertPersona(editing);
    setEditing(null);
  };

  if (editing) {
    return (
      <form onSubmit={handleSave} className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-fg">编辑用户身份面具</h3>
          <Button variant="ghost" size="xs" onClick={() => setEditing(null)}>
            返回列表
          </Button>
        </div>

        <div className="grid grid-cols-4 gap-2">
          <Field label="头像" className="col-span-1">
            <Input
              type="text"
              value={editing.avatar}
              onChange={(e) => setEditing({ ...editing, avatar: e.target.value })}
              className="text-center text-base"
            />
          </Field>
          <Field label="我的名称 / 称呼 *" className="col-span-3">
            <Input
              required
              type="text"
              value={editing.name}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            />
          </Field>
        </div>

        <Field label="身份设定（外貌、职业、性格、背景等）">
          <Textarea
            rows={4}
            value={editing.description}
            onChange={(e) => setEditing({ ...editing, description: e.target.value })}
            placeholder="例如：一名刚来到星港的独立机械师，性格沉稳，随身带着一只机械修补箱..."
          />
        </Field>

        <div className="flex justify-end gap-2 pt-2">
          <Button size="md" onClick={() => setEditing(null)}>
            取消
          </Button>
          <Button type="submit" variant="primary" size="md" icon={<Save className="h-3.5 w-3.5" />}>
            保存面具
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 text-xs leading-relaxed text-fg-muted">
          定义「我」在剧情中的名称与身份，AI 会据此调整称呼与互动方式
        </p>
        <Button
          variant="primary"
          size="sm"
          icon={<Plus className="h-3.5 w-3.5" />}
          onClick={startNew}
          className="self-start sm:shrink-0"
        >
          新建面具
        </Button>
      </div>

      <SectionCard
        title="本存档的场景模式"
        icon={<Users className="h-3.5 w-3.5 text-accent" />}
        aside={
          <span className="text-[11px] text-fg-subtle">
            {sceneMode === 'multi' ? '适合多人在场' : '适合单人时间线'}
          </span>
        }
        bodyClassName="grid gap-2 sm:grid-cols-2"
      >
        {SCENE_MODES.map((opt) => {
          const active = sceneMode === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              onClick={() => updateSessionMeta(activeSession.id, { sceneMode: opt.key })}
              aria-pressed={active}
              className={cn(
                'rounded-[var(--radius-control)] border p-2.5 text-left transition-colors cursor-pointer',
                active
                  ? 'border-accent-line bg-accent-soft'
                  : 'border-line bg-inset hover:border-line-strong'
              )}
            >
              <div className="flex items-center gap-1 text-xs font-medium text-fg">
                {active && <Check className="h-3 w-3 text-accent" />}
                {opt.label}
              </div>
              <div className="mt-1 text-[11px] leading-snug text-fg-muted">{opt.desc}</div>
            </button>
          );
        })}
      </SectionCard>

      <div className="space-y-2">
        {personas.map((p) => {
          const isActive = activeSession.personaId === p.id;
          return (
            <div
              key={p.id}
              className={cn(
                'flex items-center justify-between gap-3 rounded-xl border p-3 transition-colors',
                isActive ? 'border-accent-line bg-accent-soft' : 'border-line bg-raised'
              )}
            >
              <div
                onClick={() => setEditing(p)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setEditing(p);
                  }
                }}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3"
              >
                <AvatarInline
                  value={p.avatar || '🎭'}
                  className="flex h-8 w-8 shrink-0 items-center justify-center text-xl leading-none"
                />
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-fg">{p.name}</div>
                  <div className="truncate text-xs text-fg-muted">
                    {p.description || '点击编辑身份描述'}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="xs"
                  variant={isActive ? 'primary' : 'secondary'}
                  icon={isActive ? <Check className="h-3.5 w-3.5" /> : undefined}
                  onClick={() => updateSessionMeta(activeSession.id, { personaId: p.id })}
                >
                  {isActive ? '当前使用' : '切换'}
                </Button>
                {personas.length > 1 && (
                  <IconButton label="删除面具" onClick={() => deletePersona(p.id)}>
                    <Trash2 className="h-4 w-4" />
                  </IconButton>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
