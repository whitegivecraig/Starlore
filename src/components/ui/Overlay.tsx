import React, { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from './cn.ts';
import { IconButton } from './Button.tsx';
import { getFocusableElements, nextFocusIndex } from '../../utils/focusTrap.ts';
import { BACK_PRIORITY_DRAWER } from '../../utils/androidBackStack.ts';
import { useAndroidBack } from '../../hooks/useAndroidBack.ts';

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

/** 移动端断点：与 Tailwind 的 md（768px）保持一致，桌面端保持居中弹窗不变 */
const MOBILE_SHEET_QUERY = '(max-width: 767px)';
const BASE_TRANSFORM = 'translateZ(0)';
/** 下拉超过该距离（原始手指位移，px）松手即关闭，形成「轻度下拉」手感 */
const SHEET_CLOSE_DISTANCE = 72;
/** 下拉阻尼：手指移动 1px，面板跟 0.55px */
const SHEET_DRAG_DAMPING = 0.55;

const isMobileSheetViewport = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia(MOBILE_SHEET_QUERY).matches;

/**
 * 内部滚动容器是否已离开顶部：不仅查主滚动区，也查弹窗内嵌套的滚动区
 * （设置面板 / 管家对话区这类 body 本身 overflow-hidden、内部另有滚动容器的结构）。
 */
const hasScrolledContent = (root: HTMLElement | null, scrollRef: React.RefObject<HTMLElement | null>) => {
  if (scrollRef.current && scrollRef.current.scrollTop > 0) return true;
  if (!root) return false;
  const nodes = root.querySelectorAll<HTMLElement>('*');
  for (const el of nodes) {
    if (el.scrollTop > 0) return true;
  }
  return false;
};

/**
 * 顶部区域轻度下拉手势关闭：
 * - 仅移动端（< md）生效，桌面端鼠标/触控板完全不介入；
 * - 仅当内部滚动容器 scrollTop === 0 时接管，避免和内容滚动抢手势；
 * - 只挂在拖拽指示条 + 页头区域，不干扰正文滚动。
 */
const useSheetDrag = (
  open: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  scrollRef: React.RefObject<HTMLElement | null>,
  onClose?: () => void
) => {
  const dragRef = useRef<{ id: number; startY: number; dy: number } | null>(null);

  const resetTransform = (animate: boolean) => {
    const el = containerRef.current;
    if (!el) return;
    el.style.transition = animate ? 'transform 180ms ease-out' : '';
    el.style.transform = BASE_TRANSFORM;
  };

  useEffect(() => {
    if (open) return;
    dragRef.current = null;
    resetTransform(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (!onClose || !isMobileSheetViewport()) return;
    if (e.pointerType === 'mouse' || !e.isPrimary || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea, select, [role="button"]')) return;
    if (hasScrolledContent(containerRef.current, scrollRef)) return;
    dragRef.current = { id: e.pointerId, startY: e.clientY, dy: 0 };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 某些 WebView 不支持指针捕获：仍可通过冒泡接收移动事件
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    // 拖拽区已禁用 touch-action，正文不会在本次手势中滚动；仍兜底检查主滚动容器
    if (scrollRef.current && scrollRef.current.scrollTop > 0) {
      dragRef.current = null;
      resetTransform(true);
      return;
    }
    const dy = e.clientY - drag.startY;
    drag.dy = dy;
    const el = containerRef.current;
    if (!el) return;
    if (dy <= 0) {
      el.style.transition = 'none';
      el.style.transform = BASE_TRANSFORM;
      return;
    }
    el.style.transition = 'none';
    el.style.transform = `translate3d(0, ${Math.min(dy * SHEET_DRAG_DAMPING, 240)}px, 0)`;
  };

  const finish = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // 指针捕获已释放时忽略
    }
    if (drag.dy >= SHEET_CLOSE_DISTANCE) {
      const el = containerRef.current;
      if (el) {
        el.style.transition = 'transform 140ms ease-in';
        el.style.transform = 'translate3d(0, 100%, 0)';
      }
      window.setTimeout(() => {
        onClose?.();
        // 若父级未真正关闭弹窗，稍后把面板复位，避免停留在屏外
        window.setTimeout(() => {
          if (containerRef.current?.isConnected) resetTransform(false);
        }, 180);
      }, 130);
      return;
    }
    resetTransform(true);
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: finish,
    onPointerCancel: finish,
  };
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
      // 打开时把焦点放到浮层容器本身（tabIndex=-1，outline-none），而不是第一个按钮：
      // 既保留键盘可达性（Tab 仍循环在浮层内），又不会一打开就出现粗蓝焦点环抢视线。
      container.focus({ preventScroll: true });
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
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const dragHandlers = useSheetDrag(open, dialogRef, bodyRef, closable ? onClose : undefined);
  useEscape(open, onClose, closable && isTop);
  useAndroidBack(open, onClose, closable && isTop);
  useFocusTrap(open, dialogRef, isTop && !covered);
  if (!open) return null;

  return mountOverlay(
    <div
      className="fixed inset-x-0 top-0 flex items-end justify-center md:items-center"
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
          'starlore-modal-panel relative z-10 flex max-h-[92%] md:max-h-[90%] w-full flex-col overflow-hidden outline-none',
          'bg-surface border border-line rounded-t-2xl md:rounded-2xl shadow-pop',
          maxWidthClass
        )}
        style={{ contain: 'layout paint', transform: BASE_TRANSFORM }}
      >
        <div
          className="shrink-0 touch-none md:touch-auto"
          {...dragHandlers}
        >
          {/* 移动端贴底 sheet 的拖拽指示条：桌面端隐藏，不改变居中弹窗外观 */}
          <div className="flex justify-center pb-0.5 pt-2 md:hidden" aria-hidden="true">
            <span className="h-1.5 w-10 rounded-full bg-fg-subtle/50" />
          </div>
          {(title || closable) && (
            <header className="starlore-sheet-header flex shrink-0 items-start justify-between gap-2 border-b border-line px-4 py-2.5 md:px-4 md:py-3">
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
        </div>

        <div
          ref={bodyRef}
          className={cn(
            'min-h-0 flex-1 overflow-y-auto overscroll-y-contain p-4',
            !footer && 'starlore-sheet-safe-pb',
            bodyClassName
          )}
          style={{ contain: 'layout paint', willChange: 'scroll-position' }}
        >
          {children}
        </div>

        {footer && (
          <footer
            className="starlore-sheet-footer flex shrink-0 items-center justify-between gap-2 border-t border-line bg-raised px-4 pt-3"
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
  const drawerBodyRef = useRef<HTMLDivElement | null>(null);
  const dragHandlers = useSheetDrag(open, drawerRef, drawerBodyRef, onClose);
  useEscape(open, onClose);
  useAndroidBack(open, onClose, true, BACK_PRIORITY_DRAWER);
  useFocusTrap(open, drawerRef, true);
  if (!open) return null;

  return mountOverlay(
    <div
      className="fixed inset-x-0 top-0 z-50 flex items-end justify-center md:items-stretch md:justify-start"
      // 抽屉同样跟随可视视口：编辑世界账本时软键盘不会把底部字段顶出屏幕
      style={{ top: 'var(--app-vv-top, 0px)', height: 'var(--app-vv-h, 100dvh)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={!hideHeader && title ? titleId : undefined}
    >
      <div
        className="fixed inset-0 bg-overlay backdrop-blur-xs"
        style={{ transform: BASE_TRANSFORM }}
        onClick={onClose}
      />
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className={cn(
          'starlore-drawer-panel relative z-10 flex min-h-0 max-h-[92%] flex-col overflow-hidden rounded-t-2xl border-t border-line bg-surface shadow-pop outline-none',
          'md:h-full md:max-h-none md:rounded-none md:border-r md:border-t-0',
          widthClass
        )}
        style={{ contain: 'layout paint', transform: BASE_TRANSFORM }}
      >
        <div className="shrink-0 touch-none md:touch-auto" {...dragHandlers}>
          <div className="flex justify-center pb-0.5 pt-2 md:hidden" aria-hidden="true">
            <span className="h-1.5 w-10 rounded-full bg-fg-subtle/50" />
          </div>
          {!hideHeader && (
            <header className="starlore-sheet-header flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
              <h2 id={titleId} className="text-sm font-semibold text-fg">{title}</h2>
              <div className="flex items-center gap-1">
                {actions}
                <IconButton label={closeLabel} onClick={onClose}>
                  <X className="w-4 h-4" />
                </IconButton>
              </div>
            </header>
          )}
        </div>
        {/* min-h-0 + overflow-y-auto：内容比屏幕高时抽屉主体自己滚，底部的按钮才拖得出来 */}
        <div
          ref={drawerBodyRef}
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
