import React, { Suspense } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { IconButton } from '../ui/index.ts';
import { lazyWithRetry } from '../ui/lazyRetry.ts';
import type { MessageMoreMenuPopupProps } from './MessageMoreMenuPopup.tsx';
import { recordPanelOpen } from '../../utils/prefetchHabits.ts';

const MessageMoreMenuPopup = lazyWithRetry(() =>
  import('./MessageMoreMenuPopup.tsx').then((m) => ({ default: m.MessageMoreMenuPopup }))
);

interface MessageMoreMenuProps extends MessageMoreMenuPopupProps {
  open: boolean;
  onToggle: () => void;
}

/** 消息操作条的「更多」触发器，菜单主体按需加载不占首屏体积 */
export const MessageMoreMenu: React.FC<MessageMoreMenuProps> = ({ open, onToggle, items, ...rest }) => {
  if (items.length === 0) return null;
  return (
    <div className="relative inline-flex">
      <IconButton
        size="icon-sm"
        label="更多消息操作"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (!open) recordPanelOpen('moreMenu');
          onToggle();
        }}
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </IconButton>
      {open && (
        <Suspense fallback={null}>
          <MessageMoreMenuPopup items={items} {...rest} />
        </Suspense>
      )}
    </div>
  );
};
