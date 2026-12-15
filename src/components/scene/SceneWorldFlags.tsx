/**
 * 世界标记：默认折叠展示前 5 条，支持展开筛选、拖拽排序、新增 / 单删 / 清空。
 *
 * 从 SceneStatusDrawer 抽出的 memo 区块，拖拽状态由 useEntryDrag 提供。
 */
import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, GripVertical, Plus, Search, Trash2, X } from 'lucide-react';
import type { WorldLedger } from '../../types/index.ts';
import { Button, IconButton, Input, cn } from '../ui/index.ts';
import { useEntryDrag } from './sceneEntryDrag.ts';

const COLLAPSED_FLAG_LIMIT = 5;

interface SceneWorldFlagsProps {
  worldState: WorldLedger;
  flagKeys: string[];
  onMoveFlag: (fromId: string, toId: string) => void;
  onAddFlag: (key: string, rawValue: string) => void;
  onRemoveFlag: (key: string) => void;
  onClearFlags?: () => void;
}

export const SceneWorldFlags: React.FC<SceneWorldFlagsProps> = React.memo(({
  worldState,
  flagKeys,
  onMoveFlag,
  onAddFlag,
  onRemoveFlag,
  onClearFlags,
}) => {
  const [newFlagKey, setNewFlagKey] = useState('');
  const [newFlagValue, setNewFlagValue] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const { draggingEntry, dropEntry, entryDragSource, entryDropTarget } = useEntryDrag();

  const addFlag = () => {
    const key = newFlagKey.trim();
    if (!key) return;
    onAddFlag(key, newFlagValue);
    setNewFlagKey('');
    setNewFlagValue('');
  };

  const normalizedQuery = filterText.trim().toLowerCase();
  const filteredKeys = useMemo(() => {
    if (!normalizedQuery) return flagKeys;
    return flagKeys.filter((key) => {
      const val = String(worldState.flags?.[key] ?? '').toLowerCase();
      return key.toLowerCase().includes(normalizedQuery) || val.includes(normalizedQuery);
    });
  }, [flagKeys, normalizedQuery, worldState.flags]);

  const collapsible = !normalizedQuery && filteredKeys.length > COLLAPSED_FLAG_LIMIT;
  const visibleKeys =
    collapsible && !expanded ? filteredKeys.slice(0, COLLAPSED_FLAG_LIMIT) : filteredKeys;
  const hiddenCount = collapsible && !expanded ? filteredKeys.length - COLLAPSED_FLAG_LIMIT : 0;

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] text-fg-muted">
          <span>世界标记</span>
          {flagKeys.length > 0 && (
            <span className="rounded bg-inset px-1.5 py-0.5 text-[10px] tabular-nums text-fg-subtle">
              {flagKeys.length}
            </span>
          )}
        </div>
        {flagKeys.length > 0 && onClearFlags && (
          confirmClear ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  onClearFlags();
                  setConfirmClear(false);
                  setFilterText('');
                  setExpanded(false);
                }}
                className="rounded bg-danger-soft px-1.5 py-0.5 text-[10px] font-medium text-danger hover:opacity-90"
              >
                确认清空
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="rounded px-1.5 py-0.5 text-[10px] text-fg-subtle hover:text-fg"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-fg-subtle transition-colors hover:bg-surface-hover hover:text-danger"
              title="清空全部世界标记"
            >
              <Trash2 className="h-3 w-3" />
              清空
            </button>
          )
        )}
      </div>

      {expanded && flagKeys.length > COLLAPSED_FLAG_LIMIT && (
        <div className="relative mb-1.5">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-fg-subtle"
            aria-hidden="true"
          />
          <Input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="筛选标记名或值…"
            aria-label="筛选世界标记"
            className="h-7 pl-6 pr-6 text-[11px]"
          />
          {filterText && (
            <button
              type="button"
              onClick={() => setFilterText('')}
              aria-label="清除标记筛选"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-fg-subtle hover:text-fg"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {flagKeys.length === 0 ? (
        <p className="text-[11px] text-fg-subtle">暂无标记，例如 雾港封锁=true。</p>
      ) : visibleKeys.length === 0 ? (
        <p className="py-1 text-[11px] text-fg-subtle">没有匹配「{filterText.trim()}」的世界标记。</p>
      ) : (
        <div className="space-y-1">
          {visibleKeys.map((key) => {
            const value = worldState.flags?.[key];
            const valText = String(value);
            const entryId = `flag:${key}`;
            return (
              <div
                key={key}
                {...entryDragSource(entryId)}
                {...entryDropTarget(entryId, 'flag:', onMoveFlag)}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg border bg-inset/60 px-2 py-0.5 transition-colors',
                  dropEntry === entryId && draggingEntry !== entryId
                    ? 'border-accent bg-accent-soft/30'
                    : 'border-line',
                  draggingEntry === entryId && 'opacity-50'
                )}
              >
                <GripVertical
                  className="h-3 w-3 shrink-0 cursor-grab text-fg-subtle active:cursor-grabbing"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate text-[11px] text-fg-muted" title={key}>
                  {key}
                </span>
                <span
                  className="max-w-[44%] shrink-0 truncate text-[11px] font-medium text-fg tabular-nums"
                  title={valText}
                >
                  {valText}
                </span>
                <IconButton
                  size="icon-sm"
                  label={`删除标记 ${key}`}
                  onClick={() => onRemoveFlag(key)}
                  className="h-7 w-7"
                >
                  <X className="h-3 w-3" />
                </IconButton>
              </div>
            );
          })}
        </div>
      )}

      {collapsible && (
        <button
          type="button"
          onClick={() => {
            if (expanded) setFilterText('');
            setExpanded((v) => !v);
          }}
          className="mt-1.5 inline-flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-line py-1 text-[11px] text-fg-muted transition-colors hover:border-line-strong hover:bg-surface-hover hover:text-fg"
        >
          {expanded ? (
            <>
              <ChevronUp className="h-3 w-3" />
              收起部分标记（保留前 {COLLAPSED_FLAG_LIMIT} 条）
            </>
          ) : (
            <>
              <ChevronDown className="h-3 w-3" />
              展开其余 {hiddenCount} 条世界标记
            </>
          )}
        </button>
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
