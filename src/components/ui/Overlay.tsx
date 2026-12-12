import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from './cn.ts';
import { IconButton } from './Button.tsx';

/**
 * 浮层统一挂到 body：设置里再开「模组包」这类嵌套弹窗时，
 * 不会被外层 Modal 的 contain/overflow 裁掉，也不会出现两层内容互相透出。
 */
const overlayRoot = () => {
  if (typeof document === 'undefined') return null;
  let root = document.getElementById('overlay-root') as HTMLDivElement | null;
  if (!root) {
    root = document.createElement('div');
    root.id = 'overlay-root';
    document.body.appendChild(root);
  }
  return root;
};

/** 把浮层节点挂到 body 下的公共根节点；非浏览器环境（单测）直接不渲染 */
const mountOverlay = (node: React.ReactNode) => {
  const root = overlayRoot();
  return root ? createPortal(node, root) : null;
};

/** Esc 关闭：所有浮层共用，避免每个弹窗各写一遍 */
const useEscape = (open: boolean, onClose: () => void, enabled = true) => {
  useEffect(() => {
    if (!open || !enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, enabled]);
};

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  /** 浮层层级：聊天里的弹窗要比设置弹窗高 */
  z?: number;
  maxWidthClass?: string;
  /** 关闭按钮的无障碍名称 */
  closeLabel?: string;
  /** 生成中等场景下禁止 Esc / 点遮罩关闭 */
  closable?: boolean;
  footer?: React.ReactNode;
  bodyClassName?: string;
  children: React.ReactNode;
}

/**
 * 弹窗：手机上是底部抽屉，桌面上是居中卡片。
 * 内容区自己滚动，头尾固定，长表单不会把按钮顶出屏幕。
 */
export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  icon,
  z = 50,
  maxWidthClass = 'max-w-xl',
  closeLabel = '关闭',
  closable = true,
  footer,
  bodyClassName,
  children,
}) => {
  useEscape(open, onClose, closable);
  if (!open) return null;

  return mountOverlay(
    <div
      className="fixed inset-x-0 top-0 flex items-end justify-center sm:items-center"
      // 按可视视口定位：软键盘弹出时整体抬到键盘之上，桌面端变量等于窗口高度
      style={{
        zIndex: z,
        top: 'var(--app-vv-top, 0px)',
        height: 'var(--app-vv-h, 100dvh)',
      }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="fixed inset-0 bg-overlay backdrop-blur-xs transition-opacity"
        style={{ transform: 'translateZ(0)' }}
        onClick={closable ? onClose : undefined}
      />
      <div
        className={cn(
          'relative z-10 flex max-h-[94%] sm:max-h-[90%] w-full flex-col overflow-hidden',
          'bg-surface border border-line rounded-t-2xl sm:rounded-2xl shadow-pop',
          maxWidthClass
        )}
        style={{ contain: 'layout paint', transform: 'translateZ(0)' }}
      >
        {(title || closable) && (
          <header className="flex shrink-0 items-start justify-between gap-2 border-b border-line px-3.5 py-2.5 sm:px-4 sm:py-3">
            <div className="min-w-0">
              {title && (
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                  {icon}
                  {title}
                </h2>
              )}
              {subtitle && (
                <p className="mt-0.5 text-[11px] leading-relaxed text-fg-subtle">{subtitle}</p>
              )}
            </div>
            {closable && (
              <IconButton label={closeLabel} onClick={onClose} className="-mr-1 -mt-1">
                <X className="w-4 h-4" />
              </IconButton>
            )}
          </header>
        )}

        <div
          className={cn('min-h-0 flex-1 overflow-y-auto overscroll-y-contain p-4', bodyClassName)}
          style={{ contain: 'layout paint', willChange: 'scroll-position' }}
        >
          {children}
        </div>

        {footer && (
          <footer
            className="flex shrink-0 items-center justify-between gap-2 border-t border-line bg-raised px-4 pt-3"
            style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
          >
            {footer}
          </footer>
        )}
      </div>
    </div>
  );
};

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  widthClass?: string;
  closeLabel?: string;
  /** 内容自带页头时关掉内置页头，避免出现两条标题栏 */
  hideHeader?: boolean;
  /** 抽屉主体容器的样式；默认带内边距与纵向滚动，内容自带滚动区时可改为 flex 布局 */
  bodyClassName?: string;
}

/** 侧边抽屉：存档列表这类「临时看一眼」的面板 */
export const Drawer: React.FC<DrawerProps> = ({
  open,
  onClose,
  title,
  actions,
  children,
  widthClass = 'w-[86vw] max-w-xs',
  closeLabel = '关闭',
  hideHeader = false,
  bodyClassName = 'p-4',
}) => {
  useEscape(open, onClose);
  if (!open) return null;

  return mountOverlay(
    <div
      className="fixed inset-x-0 top-0 z-50 flex"
      // 抽屉同样跟随可视视口：编辑世界账本时软键盘不会把底部字段顶出屏幕
      style={{ top: 'var(--app-vv-top, 0px)', height: 'var(--app-vv-h, 100dvh)' }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="fixed inset-0 bg-overlay backdrop-blur-xs"
        style={{ transform: 'translateZ(0)' }}
        onClick={onClose}
      />
      <aside
        className={cn(
          'relative z-10 flex h-full min-h-0 flex-col bg-surface border-r border-line shadow-pop',
          widthClass
        )}
        style={{ contain: 'layout paint', transform: 'translateZ(0)' }}
      >
        {!hideHeader && (
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
            <h2 className="text-sm font-semibold text-fg">{title}</h2>
            <div className="flex items-center gap-1">
              {actions}
              <IconButton label={closeLabel} onClick={onClose}>
                <X className="w-4 h-4" />
              </IconButton>
            </div>
          </header>
        )}
        {/* min-h-0 + overflow-y-auto：内容比屏幕高时抽屉主体自己滚，底部的按钮才拖得出来 */}
        <div
          className={cn(
            'min-h-0 flex-1 overflow-y-auto overscroll-y-contain',
            bodyClassName
          )}
          // 底部留出 Home 条 / 手势区，最后一行按钮不会被遮住
          style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
        >
          {children}
        </div>
      </aside>
    </div>
  );
};
