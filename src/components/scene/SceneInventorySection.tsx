/**
 * 关键物品：按持有者分组，持有者可整组拖拽、组内物品可拖拽排序。
 *
 * 从 SceneStatusDrawer 抽出的 memo 区块；新增表单状态内聚在本组件。
 */
import React, { useState } from 'react';
import { GripVertical, Plus, X } from 'lucide-react';
import type { Character, WorldLedger } from '../../types/index.ts';
import { Button, Input, cn } from '../ui/index.ts';
import { useEntryDrag } from './sceneEntryDrag.ts';

interface SceneInventorySectionProps {
  worldState: WorldLedger;
  inventoryHolders: string[];
  people: Character[];
  filterQuery?: string;
  onMoveHolder: (fromId: string, toId: string) => void;
  onMoveInventoryItem: (fromId: string, toId: string) => void;
  onAddItem: (holder: string, item: string) => void;
  onRemoveItem: (holder: string, item: string) => void;
}

export const SceneInventorySection: React.FC<SceneInventorySectionProps> = React.memo(({
  worldState,
  inventoryHolders,
  people,
  filterQuery = '',
  onMoveHolder,
  onMoveInventoryItem,
  onAddItem,
  onRemoveItem,
}) => {
  const [newItemHolder, setNewItemHolder] = useState('player');
  const [newItemName, setNewItemName] = useState('');
  const { draggingEntry, dropEntry, entryDragSource, entryDropTarget } = useEntryDrag();

  const addItem = () => {
    const holder = newItemHolder.trim() || 'player';
    const item = newItemName.trim();
    if (!item) return;
    onAddItem(holder, item);
    setNewItemName('');
  };

  return (
    <div>
      <div className="mb-1 text-[11px] text-fg-muted">关键物品</div>
      {inventoryHolders.length === 0 ? (
        <p className="text-[11px] text-fg-subtle">暂无记录，按持有者登记关键物品。</p>
      ) : (
        <div className="space-y-1.5">
          {inventoryHolders.map((holder) => {
            const rawItems = worldState.inventory?.[holder] ?? [];
            const holderName =
              holder === 'player'
                ? '我（player）'
                : people.find((p) => p.id === holder || p.name === holder)?.name ?? holder;
            const holderHit = !filterQuery || holderName.toLowerCase().includes(filterQuery);
            const items = holderHit
              ? rawItems
              : rawItems.filter((it) => it.toLowerCase().includes(filterQuery));
            if (filterQuery && !holderHit && items.length === 0) return null;
            const holderId = `holder:${holder}`;
            return (
              <div
                key={holder}
                {...entryDragSource(holderId)}
                {...entryDropTarget(holderId, 'holder:', onMoveHolder)}
                className={cn(
                  'rounded-lg border bg-inset/60 px-2 py-1.5 transition-colors',
                  dropEntry === holderId && draggingEntry !== holderId
                    ? 'border-accent bg-accent-soft/30'
                    : 'border-line',
                  draggingEntry === holderId && 'opacity-50'
                )}
              >
                <div className="mb-1 flex items-center gap-1 text-[11px] text-fg-subtle">
                  <GripVertical
                    className="h-3 w-3 shrink-0 cursor-grab active:cursor-grabbing"
                    aria-hidden="true"
                  />
                  {holderName}
                </div>
                <div className="flex flex-wrap gap-1">
                  {items.map((item) => {
                    const itemId = `item:${holder}∥${item}`;
                    return (
                      <span
                        key={item}
                        {...entryDragSource(itemId)}
                        {...entryDropTarget(itemId, 'item:', onMoveInventoryItem)}
                        className={cn(
                          'inline-flex max-w-full cursor-grab items-center gap-1 rounded-full border bg-raised px-1.5 py-px text-[11px] break-words text-fg-muted active:cursor-grabbing',
                          dropEntry === itemId && draggingEntry !== itemId
                            ? 'border-accent bg-accent-soft/40'
                            : 'border-line',
                          draggingEntry === itemId && 'opacity-50'
                        )}
                      >
                        <GripVertical
                          className="h-2.5 w-2.5 shrink-0 text-fg-subtle"
                          aria-hidden="true"
                        />
                        {item}
                        <button
                          type="button"
                          onClick={() => onRemoveItem(holder, item)}
                          title={`删除物品 ${item}`}
                          aria-label={`删除物品 ${item}`}
                          className="-m-1 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-fg-subtle transition-colors hover:text-danger-fg"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-1.5 grid grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-1.5">
        <Input
          value={newItemHolder}
          onChange={(e) => setNewItemHolder(e.target.value)}
          placeholder="持有者"
          aria-label="物品持有者（角色 id 或 player）"
          className="h-9"
        />
        <Input
          value={newItemName}
          onChange={(e) => setNewItemName(e.target.value)}
          placeholder="物品名"
          aria-label="新增关键物品名称"
          className="h-9 min-w-0"
        />
        <Button
          size="xs"
          variant="secondary"
          icon={<Plus className="h-3 w-3" />}
          onClick={addItem}
          disabled={!newItemName.trim()}
          className="min-h-9 shrink-0 px-2.5"
        >
          添加
        </Button>
      </div>
    </div>
  );
});
