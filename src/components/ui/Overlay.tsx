import React, { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from './cn.ts';
import { IconButton } from './Button.tsx';
import { getFocusableElements, nextFocusIndex } from '../../utils/focusTrap.ts';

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

/** 焦点圈闭与归还：打开时聚焦浮层，Tab 循环不出浮层，关闭时归还打开前焦点 */
const useFocusTrap = (
  open: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  active = true
) => {
  const prevFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    if (!prevFocusRef.current && document.activeElement instanceof HTMLElement) {
      prevFocusRef.current = document.activeElement;
    }
    if (!active) return;
    const container = containerRef.current;
    if (container && !container.contains(document.activeElement)) {
      const focusables = getFocusableElements(container);
      (focusables[0] ?? container).focus({ preventScroll: true });
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !containerRef.current) return;
      const list = getFocusableElements(containerRef.current);
      if (list.length === 0) {
        e.preventDefault();
        containerRef.current.focus({ preventScroll: true });
        return;
      }
      const idx = list.indexOf(document.activeElement as HTMLElement);
      const next = nextFocusIndex(idx, list.length, e.shiftKey);
      if (next >= 0) {
        e.preventDefault();
        list[next].focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, active, containerRef]);

  useEffect(() => {
    if (open) return;
    const prev = prevFocusRef.current;
    prevFocusRef.current = null;
    if (prev && prev.isConnected) {
      prev.focus({ preventScroll: true });
    }
  }, [open]);
};

/**
 * 弹窗栈：设置里再开同步/模组包这类嵌套弹窗时，底下那层必须整层隐藏。
 * 手机 WebView 上两个带 transform/contain/backdrop-blur 的全屏层叠在一起，
 * 绘制顺序会错乱（上层弹窗的页头被下层的搜索栏盖住、遮罩不显示），
 * 所以不靠 z-index 赌运气：被盖住的弹窗直接 visibility:hidden，同时只有最上层响应 Esc。
 */
interface StackEntry {
  id: string;
  z: number;
}
let modalStack: StackEntry[] = [];
const stackListeners = new Set<() => void>();
const emitStack = () => stackListeners.forEach((l) => l());
const subscribeStack = (l: () => void) => {
  stackListeners.add(l);
  return () => {
    stackListeners.delete(l);
  };
};

function useModalStack(open: boolean, z: number): { covered: boolean; isTop: boolean } {
  const id = useId();
  useEffect(() => {
    if (!open) return;
    modalStack = [...modalStack, { id, z }];
    emitStack();
    return () => {
      modalStack = modalStack.filter((e) => e.id !== id);
      emitStack();
    };
  }, [open, id, z]);
  const covered = useSyncExternalStore(
    subscribeStack,
    () => {
      const at = modalStack.findIndex((e) => e.id === id);
      return at >= 0 && modalStack.slice(at + 1).some((e) => e.z >= z);
    },
    () => false
  );
  const isTop = useSyncExternalStore(
    subscribeStack,
    () => {
      const at = modalStack.findIndex((e) => e.id === id);
      return at < 0 || at === modalStack.length - 1;
    },
    () => true
  );
  return { covered, isTop };
}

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
  const { covered, isTop } = useModalStack(open, z);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useEscape(open, onClose, closable && isTop);
  useFocusTrap(open, dialogRef, isTop && !covered);
  if (!open) return null;

  return mountOverlay(
    <div
      className="fixed inset-x-0 top-0 flex items-end justify-center sm:items-center"
      aria-hidden={covered || undefined}
      // 按可视视口定位：软键盘弹出时整体抬到键盘之上，桌面端变量等于窗口高度
      style={{
        zIndex: z,
        visibility: covered ? 'hidden' : 'visible',
        top: 'var(--app-vv-top, 0px)',
        height: 'var(--app-vv-h, 100dvh)',
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
    >
      <div
        className="fixed inset-0 bg-overlay backdrop-blur-xs transition-opacity"
        style={{ transform: 'translateZ(0)' }}
        onClick={closable ? onClose : undefined}
      />
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={cn(
          'relative z-10 flex max-h-[94%] sm:max-h-[90%] w-full flex-col overflow-hidden outline-none',
          'bg-surface border border-line rounded-t-2xl sm:rounded-2xl shadow-pop',
          maxWidthClass
        )}
        style={{ contain: 'layout paint', transform: 'translateZ(0)' }}
      >
        {(title || closable) && (
          <header className="flex shrink-0 items-start justify-between gap-2 border-b border-line px-3.5 py-2.5 sm:px-4 sm:py-3">
            <div className="min-w-0">
              {title && (
                <h2 id={titleId} className="flex items-center gap-1.5 text-sm font-semibold text-fg">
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
            style={{ paddingBottom: 'max(0.75rem, var(--safe-bottom, env(safe-area-inset-bottom, 0px)))' }}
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
  const titleId = useId();
  const drawerRef = useRef<HTMLElement | null>(null);
  useEscape(open, onClose);
  useFocusTrap(open, drawerRef, true);
  if (!open) return null;

  return mountOverlay(
    <div
      className="fixed inset-x-0 top-0 z-50 flex"
      // 抽屉同样跟随可视视口：编辑世界账本时软键盘不会把底部字段顶出屏幕
      style={{ top: 'var(--app-vv-top, 0px)', height: 'var(--app-vv-h, 100dvh)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={!hideHeader && title ? titleId : undefined}
    >
      <div
        className="fixed inset-0 bg-overlay backdrop-blur-xs"
        style={{ transform: 'translateZ(0)' }}
        onClick={onClose}
      />
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className={cn(
          'relative z-10 flex h-full min-h-0 flex-col bg-surface border-r border-line shadow-pop outline-none',
          widthClass
        )}
        style={{ contain: 'layout paint', transform: 'translateZ(0)' }}
      >
        {!hideHeader && (
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
            <h2 id={titleId} className="text-sm font-semibold text-fg">{title}</h2>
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
          style={{ paddingBottom: 'max(1rem, var(--safe-bottom, env(safe-area-inset-bottom, 0px)))' }}
        >
          {children}
        </div>
      </aside>
    </div>
  );
};
