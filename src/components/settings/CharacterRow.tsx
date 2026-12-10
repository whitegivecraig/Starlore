import React, { useEffect, useState } from 'react';
import { Check, Download, MessageSquare, Sparkles, Trash2 } from 'lucide-react';
import { AvatarInline } from '../Avatar.tsx';
import { Badge, Button, IconButton } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';
import type { Character } from '../../types/index.ts';

interface CharacterRowProps {
  character: Character;
  busy: boolean;
  canDelete: boolean;
  onEdit: (c: Character) => void;
  onComplete: (c: Character) => void;
  onStartChat: (c: Character) => void;
  onExportPng: (c: Character) => void;
  onDelete: (id: string) => void;
}

export const CharacterRow: React.FC<CharacterRowProps> = ({
  character: c,
  busy,
  canDelete,
  onEdit,
  onComplete,
  onStartChat,
  onExportPng,
  onDelete,
}) => {
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!confirmDelete) return;
    const t = window.setTimeout(() => setConfirmDelete(false), 3000);
    return () => window.clearTimeout(t);
  }, [confirmDelete]);

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-raised p-3 transition-colors hover:border-line-strong sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      <div
        onClick={() => onEdit(c)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onEdit(c);
          }
        }}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3"
      >
        <span
          className={cn(
            'flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border text-xl',
            c.origin === 'story'
              ? 'border-success-line bg-success-soft'
              : 'border-accent-line bg-accent-soft'
          )}
        >
          <AvatarInline
            value={c.avatar}
            className="flex h-full w-full items-center justify-center text-xl object-cover"
          />
        </span>
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 truncate text-sm font-medium text-fg">
            {c.name}
            {c.origin === 'story' && <Badge tone="success">剧情登场</Badge>}
            {c.cardRefine?.source?.startsWith('auto') && <Badge tone="info">已自动优化</Badge>}
          </span>
          <span className="block truncate text-xs text-fg-muted">
            {c.tagline || '点击编辑角色设定'}
          </span>
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-1.5 sm:shrink-0">
        <Button
          size="xs"
          variant="success"
          icon={<Sparkles className="h-3.5 w-3.5" />}
          loading={busy}
          onClick={() => onComplete(c)}
          title="按角色卡与最近剧情优化这张角色卡（也可在设置里开启自动优化）"
        >
          {busy ? '生成中' : '优化'}
        </Button>
        <Button
          size="xs"
          variant="accent-soft"
          icon={<MessageSquare className="h-3.5 w-3.5" />}
          onClick={() => onStartChat(c)}
          title="使用此角色开启新对话"
        >
          开聊
        </Button>
        <IconButton label="导出酒馆 PNG 卡" onClick={() => onExportPng(c)}>
          <Download className="h-4 w-4" />
        </IconButton>
        {canDelete && (
          <IconButton
            variant={confirmDelete ? 'danger' : 'ghost'}
            label={confirmDelete ? '再点一次确认删除角色' : '删除角色'}
            onClick={() => {
              if (confirmDelete) {
                setConfirmDelete(false);
                onDelete(c.id);
              } else {
                setConfirmDelete(true);
              }
            }}
          >
            {confirmDelete ? <Check className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
          </IconButton>
        )}
      </div>
    </div>
  );
};
