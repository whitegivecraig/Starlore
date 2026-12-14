/**
 * 世界标记：拖拽排序 + 新增 / 删除。
 *
 * 从 SceneStatusDrawer 抽出的 memo 区块，拖拽状态由 useEntryDrag 提供。
 */
import React, { useState } from 'react';
import { GripVertical, Plus, X } from 'lucide-react';
import type { WorldLedger } from '../../types/index.ts';
import { Button, IconButton, Input, cn } from '../ui/index.ts';
import { useEntryDrag } from './sceneEntryDrag.ts';

interface SceneWorldFlagsProps {
  worldState: WorldLedger;
  flagKeys: string[];
  onMoveFlag: (fromId: string, toId: string) => void;
  onAddFlag: (key: string, rawValue: string) => void;
  onRemoveFlag: (key: string) => void;
}

export const SceneWorldFlags: React.FC<SceneWorldFlagsProps> = React.memo(({
  worldState,
  flagKeys,
  onMoveFlag,
  onAddFlag,
  onRemoveFlag,
}) => {
  const [newFlagKey, setNewFlagKey] = useState('');
  const [newFlagValue, setNewFlagValue] = useState('');
  const { draggingEntry, dropEntry, entryDragSource, entryDropTarget } = useEntryDrag();

  const addFlag = () => {
    const key = newFlagKey.trim();
    if (!key) return;
    onAddFlag(key, newFlagValue);
    setNewFlagKey('');
    setNewFlagValue('');
  };

  return (
    <div>
      <div className="mb-1 text-[11px] text-fg-muted">世界标记</div>
      {flagKeys.length === 0 ? (
        <p className="text-[11px] text-fg-subtle">暂无标记，例如 metBoss=true。</p>
      ) : (
        <div className="space-y-1">
          {flagKeys.map((key) => {
            const value = worldState.flags?.[key];
            const entryId = `flag:${key}`;
            return (
              <div
                key={key}
                {...entryDragSource(entryId)}
                {...entryDropTarget(entryId, 'flag:', onMoveFlag)}
                className={cn(
                  'flex items-center gap-2 rounded-lg border bg-inset/60 px-2 py-1 transition-colors',
                  dropEntry === entryId && draggingEntry !== entryId
                    ? 'border-accent bg-accent-soft/30'
                    : 'border-line',
                  draggingEntry === entryId && 'opacity-50'
                )}
              >
                <GripVertical
                  className="h-3.5 w-3.5 shrink-0 cursor-grab text-fg-subtle active:cursor-grabbing"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate text-[11px] text-fg-muted">{key}</span>
                <span className="shrink-0 text-[11px] font-medium text-fg tabular-nums">
                  {String(value)}
                </span>
                <IconButton
                  size="icon-sm"
                  label={`删除标记 ${key}`}
                  onClick={() => onRemoveFlag(key)}
                  className="h-8 w-8"
                >
                  <X className="h-3 w-3" />
                </IconButton>
              </div>
            );
          })}
        </div>
      )}
      {/* 用网格分配列宽：Input 自带 w-full，靠 flex + 固定宽度会在窄屏把行撑出卡片 */}
      <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_4.5rem_auto] items-center gap-1.5">
        <Input
          value={newFlagKey}
          onChange={(e) => setNewFlagKey(e.target.value)}
          placeholder="标记名"
          aria-label="新增世界标记的名称"
          className="h-9 min-w-0"
        />
        <Input
          value={newFlagValue}
          onChange={(e) => setNewFlagValue(e.target.value)}
          placeholder="值"
          aria-label="新增世界标记的值"
          className="h-9"
        />
        <Button
          size="xs"
          variant="secondary"
          icon={<Plus className="h-3 w-3" />}
          onClick={addFlag}
          disabled={!newFlagKey.trim()}
          className="min-h-9 shrink-0 px-2.5"
        >
          添加
        </Button>
      </div>
    </div>
  );
});
