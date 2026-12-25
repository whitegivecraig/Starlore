import React, { useEffect, useRef } from 'react';
import {
  Check, Copy, Edit3, Eye, EyeOff, GitBranch, ImagePlus,
  Loader2, MessageSquarePlus, Play, RefreshCw, Square, Trash2, Volume2,
} from 'lucide-react';
import type { MessageActionId } from '../../utils/messageActionBar.ts';

export interface MessageMoreMenuPopupProps {
  onClose: () => void;
  items: MessageActionId[];
  copied: boolean;
  speakState: 'idle' | 'loading' | 'speaking';
  isPrivate: boolean;
  confirmDelete: boolean;
  actionsDisabled?: boolean;
  onAction: (id: MessageActionId) => void;
}

const ITEM_ICON_CLASS = 'h-3.5 w-3.5 shrink-0';

function renderMenuEntry(
  id: MessageActionId,
  props: Pick<MessageMoreMenuPopupProps, 'copied' | 'speakState' | 'isPrivate' | 'confirmDelete'>
): { icon: React.ReactNode; label: string; danger?: boolean } | null {
  switch (id) {
    case 'regenerate': return { icon: <RefreshCw className={ITEM_ICON_CLASS} />, label: '重新生成回复' };
    case 'continue': return { icon: <Play className={ITEM_ICON_CLASS} />, label: '继续写下去' };
    case 'replySuggest': return { icon: <MessageSquarePlus className={ITEM_ICON_CLASS} />, label: '帮我想几条接话' };
    case 'speak':
      return {
        icon: props.speakState === 'loading'
          ? <Loader2 className={`${ITEM_ICON_CLASS} animate-spin`} />
          : props.speakState === 'speaking'
            ? <Square className={`${ITEM_ICON_CLASS} fill-current text-info`} />
            : <Volume2 className={ITEM_ICON_CLASS} />,
        label: props.speakState === 'speaking' ? '停止朗读' : '朗读这段回复',
      };
    case 'image': return { icon: <ImagePlus className={ITEM_ICON_CLASS} />, label: '为这段剧情配图' };
    case 'visibility':
      return {
        icon: props.isPrivate ? <EyeOff className={`${ITEM_ICON_CLASS} text-cast-fg`} /> : <Eye className={ITEM_ICON_CLASS} />,
        label: props.isPrivate ? '调整知情角色' : '仅对在场角色可见',
      };
    case 'edit': return { icon: <Edit3 className={ITEM_ICON_CLASS} />, label: '编辑消息' };
    case 'copy':
      return {
        icon: props.copied ? <Check className={`${ITEM_ICON_CLASS} text-success`} /> : <Copy className={ITEM_ICON_CLASS} />,
        label: props.copied ? '已复制' : '复制正文',
      };
    case 'branch': return { icon: <GitBranch className={ITEM_ICON_CLASS} />, label: '从此处分叉新剧情线' };
    case 'delete':
      return {
        icon: <Trash2 className={ITEM_ICON_CLASS} />,
        label: props.confirmDelete ? '再次点击确认删除' : '删除消息',
        danger: true,
      };
    default: return null;
  }
}

export const MessageMoreMenuPopup: React.FC<MessageMoreMenuPopupProps> = ({
  onClose, items, copied, speakState, isPrivate, confirmDelete, actionsDisabled, onAction,
}) => {
  const popupRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (popupRef.current && !popupRef.current.parentElement?.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        const menuItems = Array.from(
          popupRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? []
        );
        if (menuItems.length === 0) return;
        e.preventDefault();
        const current = menuItems.indexOf(document.activeElement as HTMLButtonElement);
        let nextIdx = 0;
        if (e.key === 'ArrowDown') nextIdx = current < 0 ? 0 : (current + 1) % menuItems.length;
        else if (e.key === 'ArrowUp') nextIdx = current <= 0 ? menuItems.length - 1 : current - 1;
        else if (e.key === 'End') nextIdx = menuItems.length - 1;
        menuItems[nextIdx]?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  return (
    <div
      ref={popupRef}
      role="menu"
      className="absolute bottom-full right-0 z-30 mb-1.5 min-w-[176px] rounded-xl border border-line bg-raised p-1 shadow-pop ring-1 ring-ink/[0.04]"
    >
      {items.map((id) => {
        const entry = renderMenuEntry(id, { copied, speakState, isPrivate, confirmDelete });
        if (!entry) return null;
        const disabled = actionsDisabled && (id === 'regenerate' || id === 'continue' || id === 'replySuggest');
        const dangerConfirm = id === 'delete' && confirmDelete;
        return (
          <button
            key={id}
            type="button"
            role="menuitem"
            disabled={disabled}
            onClick={() => onAction(id)}
            className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/45 disabled:pointer-events-none disabled:opacity-45 sm:py-1.5 ${
              dangerConfirm
                ? 'bg-danger/10 font-medium text-danger-fg'
                : entry.danger
                  ? 'text-danger-fg'
                  : 'text-fg'
            }`}
          >
            {entry.icon}
            <span className="truncate">{entry.label}</span>
          </button>
        );
      })}
    </div>
  );
};
