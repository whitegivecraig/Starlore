import { useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import type { MessageActionId } from '../../utils/messageActionBar.ts';
import { splitActionBar, splitCompactActionBar } from '../../utils/messageActionLayout.ts';
import { useMediaQuery } from '../../hooks/useMediaQuery.ts';
import { useAndroidBack, BACK_PRIORITY_SUBMENU } from '../../hooks/useAndroidBack.ts';
import {
  LONG_PRESS_MS,
  exceededPressMoveThreshold,
  hasActiveTextSelection,
  shouldSuppressPressGesture,
  tryHapticTick,
} from '../../utils/pressGesture.ts';

interface UseMessageMoreMenuOptions {
  actionOrder: MessageActionId[];
  isUser: boolean;
  isPending?: boolean;
  isEditing: boolean;
  swipeCount: number;
  canRegenerate?: boolean;
  canDelete?: boolean;
  canVisibility: boolean;
  onDelete: () => void;
  onRunAction: (id: MessageActionId) => void;
}

/** 与 Tailwind sm 断点对齐：更窄的竖屏手机启用精简操作条 + 底部 Action Sheet */
export const COMPACT_ACTION_BAR_QUERY = '(max-width: 639px)';

/** 消息操作条分层 + 触屏长按 / 桌面右键唤起「更多」菜单 */
export function useMessageMoreMenu(opts: UseMessageMoreMenuOptions) {
  const {
    actionOrder, isUser, isPending, isEditing,
    swipeCount, canRegenerate, canDelete, canVisibility,
    onDelete, onRunAction,
  } = opts;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  useAndroidBack(moreOpen, () => setMoreOpen(false), true, BACK_PRIORITY_SUBMENU);
  // 窄屏手机：条上只留 2 个最常用动作 + 更多；更多菜单改为底部 Action Sheet
  const compact = useMediaQuery(COMPACT_ACTION_BAR_QUERY);
  const pressRef = useRef<{ timer: number | null; x: number; y: number }>({ timer: null, x: 0, y: 0 });

  useEffect(() => {
    if (!confirmDelete) return;
    const t = window.setTimeout(() => setConfirmDelete(false), 3000);
    return () => window.clearTimeout(t);
  }, [confirmDelete]);

  const applicableActions = useMemo(() => {
    return actionOrder.filter((id) => {
      if (id === 'swipe') return !isUser && swipeCount > 1;
      if (id === 'regenerate') return !isUser && !!canRegenerate;
      if (id === 'continue' || id === 'replySuggest' || id === 'speak' || id === 'image') {
        return !isUser && !isPending;
      }
      if (id === 'visibility') return canVisibility;
      if (id === 'delete') return !!canDelete;
      return true;
    });
  }, [actionOrder, isUser, swipeCount, canRegenerate, isPending, canVisibility, canDelete]);

  const { primary: primaryActions, overflow: overflowActions } = useMemo(
    () =>
      compact
        ? splitCompactActionBar(applicableActions)
        : splitActionBar(applicableActions, { maxPrimary: 5 }),
    [applicableActions, compact]
  );

  const handleMenuAction = (id: MessageActionId) => {
    if (id === 'delete') {
      if (confirmDelete) {
        setConfirmDelete(false);
        setMoreOpen(false);
        onDelete();
      } else {
        setConfirmDelete(true);
      }
      return;
    }
    setMoreOpen(false);
    onRunAction(id);
  };

  const clearPressTimer = () => {
    if (pressRef.current.timer !== null) {
      window.clearTimeout(pressRef.current.timer);
      pressRef.current.timer = null;
    }
  };

  const gestureHandlers = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'touch' || isEditing || overflowActions.length === 0) return;
      const target = e.target as HTMLElement | null;
      if (shouldSuppressPressGesture({
        hasSelection: hasActiveTextSelection(),
        targetTag: target?.tagName,
        isEditable: target?.isContentEditable,
        multiTouch: !e.isPrimary,
      })) return;
      clearPressTimer();
      pressRef.current = { timer: window.setTimeout(() => {
        pressRef.current.timer = null;
        if (hasActiveTextSelection()) return;
        tryHapticTick(10);
        setMoreOpen(true);
      }, LONG_PRESS_MS), x: e.clientX, y: e.clientY };
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      if (pressRef.current.timer === null) return;
      if (exceededPressMoveThreshold({ x: pressRef.current.x, y: pressRef.current.y }, { x: e.clientX, y: e.clientY })) {
        clearPressTimer();
      }
    },
    onPointerUp: clearPressTimer,
    onPointerCancel: clearPressTimer,
    onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => {
      if (isEditing || overflowActions.length === 0) return;
      const target = e.target as HTMLElement | null;
      if (shouldSuppressPressGesture({
        hasSelection: hasActiveTextSelection(),
        targetTag: target?.tagName,
        isEditable: target?.isContentEditable,
      })) return;
      e.preventDefault();
      setMoreOpen(true);
    },
  };

  useEffect(() => clearPressTimer, []);

  return {
    compact,
    menuVariant: compact ? ('sheet' as const) : ('popup' as const),
    confirmDelete,
    setConfirmDelete,
    moreOpen,
    setMoreOpen,
    primaryActions,
    overflowActions,
    handleMenuAction,
    gestureHandlers,
  };
}
