/**
 * 条目拖拽排序：世界标记 / 物品持有者 / 物品 chip 共用一套视觉状态。
 *
 * 原实现内联在 SceneStatusDrawer 里；抽成 hook 后 flags 与 inventory
 * 两个区块各自持有独立拖拽状态——作用域前缀（flag: / holder: / item:）
 * 本来就禁止跨类目拖放，行为完全等价。
 */
import { useCallback, useState } from 'react';
import type { DragEvent } from 'react';

export interface EntryDragSourceProps {
  draggable: boolean;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
}

export interface EntryDropTargetProps {
  onDragOver: (e: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: DragEvent) => void;
}

export function useEntryDrag() {
  const [draggingEntry, setDraggingEntry] = useState<string | null>(null);
  const [dropEntry, setDropEntry] = useState<string | null>(null);

  /** 条目拖拽源：id 带类目前缀（flag: / holder: / item:），跨类目不串拖 */
  const entryDragSource = useCallback(
    (id: string): EntryDragSourceProps => ({
      draggable: true,
      onDragStart: (e: DragEvent) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
        setDraggingEntry(id);
      },
      onDragEnd: () => {
        setDraggingEntry(null);
        setDropEntry(null);
      },
    }),
    []
  );

  const entryDropTarget = useCallback(
    (
      id: string,
      scope: string,
      onMove: (from: string, to: string) => void
    ): EntryDropTargetProps => ({
      onDragOver: (e: DragEvent) => {
        e.stopPropagation();
        if (!draggingEntry || draggingEntry === id || !draggingEntry.startsWith(scope)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDropEntry(id);
      },
      onDragLeave: () => setDropEntry((prev) => (prev === id ? null : prev)),
      onDrop: (e: DragEvent) => {
        e.stopPropagation();
        e.preventDefault();
        const from = draggingEntry;
        setDraggingEntry(null);
        setDropEntry(null);
        if (from && from !== id) onMove(from, id);
      },
    }),
    [draggingEntry]
  );

  return { draggingEntry, dropEntry, entryDragSource, entryDropTarget };
}
