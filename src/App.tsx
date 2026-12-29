import { Fragment, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { recordPanelOpen } from './utils/prefetchHabits.ts';
import { AlertTriangle, GripVertical, Undo2, X } from 'lucide-react';
import { useAppActions, useAppSessions } from './store/useAppStore.ts';
import { AppStoreProvider } from './store/AppStoreProvider.tsx';
import { ChatView } from './components/ChatView.tsx';
import { Button, IconButton, LiveRegion, cn } from './components/ui/index.ts';
import { AppErrorBoundary } from './components/ErrorBoundary.tsx';
import { BalancePoller } from './components/BalancePoller.tsx';
import { lazyWithRetry } from './components/ui/lazyRetry.ts';
const OnboardingTour = lazyWithRetry(() => import('./components/OnboardingTour.tsx').then((m) => ({ default: m.OnboardingTour })));
// 存档列表（含导入预览 / 批量导出等只在用得着时才碰的逻辑）不进首屏主包，进页面后空闲预取
const SessionsDrawer = lazyWithRetry(() => import('./components/SessionsDrawer.tsx').then((m) => ({ default: m.SessionsDrawer })));
const SessionsPanel = lazyWithRetry(() => import('./components/SessionsDrawer.tsx').then((m) => ({ default: m.SessionsPanel })));
import {
  hasSeenOnboarding,
  ONBOARDING_REPLAY_EVENT,
  shouldAutoOpenOnboarding,
} from './utils/onboarding.ts';
// 更新检查在启动 2 秒后才跑；appUpdater 已被 feedback/UpdateModal 静态引用，必然在主包内
import {
  checkForAppUpdate,
  isUpdateSnoozed,
  markUpdateSeen,
  shouldAutoShowUpdate,
  type UpdateInfo,
} from './utils/appUpdater.ts';
import type { SettingsTab } from './components/chat/types.ts';
import { CHAT_FIND_REQUEST_EVENT, TOGGLE_VIEW_EVENT } from './utils/workbenchEvents.ts';
import { detectShortcutPlatform, isEditableElement, matchShortcut } from './utils/shortcuts.ts';
import {
  extractPairInviteFromUrl,
  extractRoomInviteFromUrl,
  extractSyncInviteFromUrl,
} from './utils/syncUrl.ts';
import { useAutoSyncRunner } from './hooks/useAutoSync.ts';
import { useViewportInsets } from './hooks/useViewportInsets.ts';
import { useMediaQuery } from './hooks/useMediaQuery.ts';
import { readUiPrefBool, readUiPrefJson, readUiPrefNumber, writeUiPref } from './utils/uiPrefs.ts';

/** PC 右侧「本场档案」停靠栏：开关与拖出来的宽度都记在本机 */
const SCENE_DOCK_OPEN_KEY = 'starlore-scene-dock-open';
const SCENE_DOCK_WIDTH_KEY = 'starlore-scene-dock-width';
const SCENE_DOCK_DEFAULT_WIDTH = 400;
const SCENE_DOCK_MIN_WIDTH = 300;
const SCENE_DOCK_MAX_WIDTH = 720;

/** PC 左侧「剧情存档与分支」常驻列：拖出来的宽度记在本机 */
const SESSIONS_WIDTH_KEY = 'starlore-sessions-width';
const SESSIONS_MIN_WIDTH = 240;
const SESSIONS_MAX_WIDTH = 560;

/** 两列布局默认「存档:聊天」= 1:4，按视口五分之一给并夹在拖拽范围内 */
function defaultSessionsWidth(): number {
  const vw = typeof window === 'undefined' ? 1280 : window.innerWidth;
  return Math.min(
    SESSIONS_MAX_WIDTH,
    Math.max(SESSIONS_MIN_WIDTH, Math.round(vw / 5))
  );
}

function readSceneDockOpen(): boolean {
  return readUiPrefBool(SCENE_DOCK_OPEN_KEY, false);
}

function readSceneDockWidth(): number {
  return readUiPrefNumber(SCENE_DOCK_WIDTH_KEY, {
    fallback: SCENE_DOCK_DEFAULT_WIDTH,
    min: SCENE_DOCK_MIN_WIDTH,
    max: SCENE_DOCK_MAX_WIDTH,
  });
}

function readSessionsWidth(): number {
  return readUiPrefNumber(SESSIONS_WIDTH_KEY, {
    fallback: defaultSessionsWidth(),
    min: SESSIONS_MIN_WIDTH,
    max: SESSIONS_MAX_WIDTH,
  });
}

/** 主布局三列：存档 | 聊天 | 本场档案，顺序可被用户拖拽调整并记忆 */
const COLUMN_ORDER_KEY = 'starlore-column-order';
type ColumnId = 'sessions' | 'chat' | 'dock';
const DEFAULT_COLUMN_ORDER: readonly ColumnId[] = ['sessions', 'chat', 'dock'];

function readColumnOrder(): ColumnId[] {
  const parsed = readUiPrefJson<unknown>(COLUMN_ORDER_KEY, null);
  if (!Array.isArray(parsed)) return [...DEFAULT_COLUMN_ORDER];
    const valid = new Set<string>(DEFAULT_COLUMN_ORDER);
    const seen = new Set<ColumnId>();
    const out: ColumnId[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && valid.has(item) && !seen.has(item as ColumnId)) {
        seen.add(item as ColumnId);
        out.push(item as ColumnId);
      }
    }
    for (const id of DEFAULT_COLUMN_ORDER) {
      if (!seen.has(id)) out.push(id);
    }
    return out;
}

const SettingsModal = lazyWithRetry(() =>
  import('./components/SettingsModal.tsx').then((m) => ({ default: m.SettingsModal }))
);
const SyncModal = lazyWithRetry(() =>
  import('./components/SyncModal.tsx').then((m) => ({ default: m.SyncModal }))
);
const UpdateModal = lazyWithRetry(() =>
  import('./components/UpdateModal.tsx').then((m) => ({ default: m.UpdateModal }))
);
const AgentWorkbenchModal = lazyWithRetry(() =>
  import('./components/AgentWorkbenchModal.tsx').then((m) => ({
    default: m.AgentWorkbenchModal,
  }))
);
const ShortcutHelpModal = lazyWithRetry(() => import('./components/ShortcutHelpModal.tsx').then((m) => ({ default: m.ShortcutHelpModal })));
const RoomModal = lazyWithRetry(() =>
  import('./components/RoomModal.tsx').then((m) => ({ default: m.RoomModal }))
);

const AutoSyncRunner = () => {
  useAutoSyncRunner();
  return null;
};

/** 删除消息/存档后的撤销条：6 秒内可反悔，避免误触丢剧情 */
const UndoToast = () => {
  // 只订阅待撤销快照与两个动作：这个常驻组件不该跟着流式吐字一起重渲
  const { pendingDelete } = useAppSessions();
  const { undoDelete, dismissUndo } = useAppActions();
  if (!pendingDelete) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-24 left-1/2 z-[70] flex -translate-x-1/2 items-center gap-2 rounded-xl border border-line-strong bg-raised/95 px-3 py-2 text-xs text-fg shadow-pop backdrop-blur"
    >
      <span className="whitespace-nowrap">已删除{pendingDelete.label}</span>
      <Button size="xs" variant="primary" icon={<Undo2 className="h-3.5 w-3.5" />} onClick={undoDelete}>
        撤销
      </Button>
      <IconButton size="icon-sm" label="关闭提示" onClick={dismissUndo}>
        <X className="h-3.5 w-3.5" />
      </IconButton>
    </div>
  );
};

export function App() {
  useViewportInsets();
  // 阅读字号快捷键（Alt + = / -）：按需加载安装，不占首屏入口包
  useEffect(() => {
    let off: (() => void) | undefined;
    let cancelled = false;
    void import('./hooks/useReadingShortcuts.ts').then((m) => {
      if (cancelled) return;
      off = m.installReadingShortcuts();
    });
    return () => { cancelled = true; off?.(); };
  }, []);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('characters');
  /** 打开设置时要定位到的具体设置锚点（如 api-connection / api-generation / reading-prefs） */
  const [settingsAnchor, setSettingsAnchor] = useState<string | undefined>(undefined);
  /** 从报错卡片「检查接口连接」直达时，自动跑一次 16 token 真对话探测 */
  const [settingsAutoProbe, setSettingsAutoProbe] = useState(false);
  /** 从教程 / 横幅直达接口连接时，自动展开「快速接入向导」 */
  const [settingsAutoWizard, setSettingsAutoWizard] = useState(false);
  const [urlSyncInvite, setUrlSyncInvite] = useState<{ code: string; relayUrl?: string } | null>(() =>
    extractSyncInviteFromUrl(window.location.href)
  );
  const urlSyncCode = urlSyncInvite?.code ?? null;
  const [urlRoomInvite, setUrlRoomInvite] = useState<{ code: string; relayUrl?: string } | null>(() =>
    extractRoomInviteFromUrl(window.location.href)
  );
  const [urlPairInvite, setUrlPairInvite] = useState<{ code: string; relayUrl?: string } | null>(() =>
    extractPairInviteFromUrl(window.location.href)
  );
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  /** forced 档被用户延后后，改用顶部横幅持续提示，而不是把人锁在弹窗外 */
  const [updateBanner, setUpdateBanner] = useState<UpdateInfo | null>(null);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  /** 每次打开换一个 key，让教程组件重新挂载、回到第 1 步 */
  const [onboardingRun, setOnboardingRun] = useState(0);

  const openOnboarding = useCallback(() => {
    setOnboardingRun((v) => v + 1);
    setOnboardingOpen(true);
  }, []);
  const [roomOpen, setRoomOpen] = useState(() =>
    Boolean(extractRoomInviteFromUrl(window.location.href))
  );

  /**
   * 首启是否带联机 / 同步深链：必须在首次渲染时快照。
   * 挂载后的清理 effect 会立刻把 #room= / #sync= / #pair= 从地址栏抹掉，
   * 等到 600ms 再读 URL 就检测不到了。
   */
  const [bootHasDeepLink] = useState(() => /#(room|sync|pair)=/.test(window.location.href));
  /** 顶层弹窗快照：延迟触发时读「此刻」状态，而不是闭包里的旧值 */
  const overlayOpenRef = useRef({
    roomOpen,
    syncOpen: Boolean(urlSyncCode || urlPairInvite),
    settingsOpen,
    workbenchOpen,
    hasUpdate: Boolean(updateInfo),
  });
  useEffect(() => {
    overlayOpenRef.current = {
      roomOpen,
      syncOpen: Boolean(urlSyncCode || urlPairInvite),
      settingsOpen,
      workbenchOpen,
      hasUpdate: Boolean(updateInfo),
    };
  }, [roomOpen, urlSyncCode, urlPairInvite, settingsOpen, workbenchOpen, updateInfo]);

  useEffect(() => {
    if (!urlPairInvite) return;
    try {
      const clean = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState(null, '', clean);
    } catch {
      /* ignore */
    }
  }, [urlPairInvite]);

  useEffect(() => {
    if (!urlRoomInvite) return;
    try {
      const clean = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState(null, '', clean);
    } catch {
      /* ignore */
    }
  }, [urlRoomInvite]);
  // 本场档案：宽屏右侧常驻停靠；开关与宽度都记忆。窄屏仍走左侧抽屉。
  const sceneDockWide = useMediaQuery('(min-width: 1366px)');
  const [sceneDockOpen, setSceneDockOpen] = useState<boolean>(readSceneDockOpen);
  const [sceneDockWidth, setSceneDockWidth] = useState<number>(readSceneDockWidth);
  // ref 回调直接交出停靠列 DOM，ChatView 渲染 portal 时无需再等 effect 取节点
  const [sceneDockEl, setSceneDockEl] = useState<HTMLElement | null>(null);
  const [sessionsWidth, setSessionsWidth] = useState<number>(readSessionsWidth);
  // 三列拖拽排序：lg 以上（存档列常驻）才有意义，窄屏保持单列
  const sessionsWide = useMediaQuery('(min-width: 1024px)');
  const [columnOrder, setColumnOrder] = useState<ColumnId[]>(readColumnOrder);
  const [draggingColumn, setDraggingColumn] = useState<ColumnId | null>(null);
  const [dropTarget, setDropTarget] = useState<ColumnId | null>(null);
  const [mobileArchiveOpen, setMobileArchiveOpen] = useState(false);
  const sceneDockVisible = sceneDockWide && sceneDockOpen;

  useEffect(() => {
    writeUiPref(COLUMN_ORDER_KEY, JSON.stringify(columnOrder));
  }, [columnOrder]);

  // 首帧稳定后按本地使用习惯空闲预热各弹窗/面板分块（不占首屏同步字节）
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void import('./hooks/useIdlePrefetch.ts')
        .then((m) => m.startIdlePrefetch())
        .catch(() => {
          /* 离线时留到真正打开再加载 */
        });
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  // 本地记录面板打开习惯，供下次冷启动空闲预热排序（零上报）
  useEffect(() => { if (sessionsOpen) recordPanelOpen('sessions'); }, [sessionsOpen]);
  useEffect(() => { if (mobileArchiveOpen) recordPanelOpen('archive'); }, [mobileArchiveOpen]);
  useEffect(() => { if (workbenchOpen) recordPanelOpen('agent'); }, [workbenchOpen]);
  useEffect(() => { if (roomOpen) recordPanelOpen('room'); }, [roomOpen]);
  useEffect(() => {
    if (!settingsOpen) return;
    recordPanelOpen('settings');
    if (settingsTab === 'api') recordPanelOpen('apiPanel');
    else if (settingsTab === 'characters') recordPanelOpen('characters');
  }, [settingsOpen, settingsTab]);

  const moveColumn = useCallback((from: ColumnId, to: ColumnId) => {
    if (from === to) return;
    setColumnOrder((prev) => {
      const next = prev.filter((c) => c !== from);
      next.splice(next.indexOf(to), 0, from);
      return next;
    });
  }, []);

  /** 列把手：按住拖到目标列上松手即换位（复用设置页已有的 HTML5 拖放范式） */
  const columnDragHandle = (id: ColumnId, label: string): React.ReactNode =>
    sessionsWide ? (
      <span
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', id);
          setDraggingColumn(id);
        }}
        onDragEnd={() => {
          setDraggingColumn(null);
          setDropTarget(null);
        }}
        title="拖动调整板块顺序"
        aria-label={`拖动调整${label}的位置`}
        className="hidden h-6 w-5 shrink-0 cursor-grab items-center justify-center text-fg-subtle transition-colors hover:text-accent active:cursor-grabbing lg:inline-flex"
      >
        <GripVertical className="h-3.5 w-3.5" />
      </span>
    ) : null;

  const columnDropProps = (id: ColumnId) => ({
    onDragOver: (e: React.DragEvent<HTMLElement>) => {
      if (!draggingColumn || draggingColumn === id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropTarget(id);
    },
    onDragLeave: () => setDropTarget((prev) => (prev === id ? null : prev)),
    onDrop: (e: React.DragEvent<HTMLElement>) => {
      e.preventDefault();
      const from = draggingColumn;
      setDraggingColumn(null);
      setDropTarget(null);
      if (from && from !== id) moveColumn(from, id);
    },
  });

  useEffect(() => {
    writeUiPref(SCENE_DOCK_OPEN_KEY, String(sceneDockOpen));
  }, [sceneDockOpen]);

  const toggleArchive = useCallback(() => {
    if (sceneDockWide) setSceneDockOpen((v) => !v);
    else setMobileArchiveOpen((v) => !v);
  }, [sceneDockWide]);

  /** 拖动分隔条调停靠栏宽度：以右边界为基准，向左拖变宽 */
  const startSceneDockDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = sceneDockWidth;
      const apply = (next: number) => {
        const clamped = Math.min(
          SCENE_DOCK_MAX_WIDTH,
          Math.max(SCENE_DOCK_MIN_WIDTH, Math.round(next))
        );
        setSceneDockWidth(clamped);
        writeUiPref(SCENE_DOCK_WIDTH_KEY, String(clamped));
      };
      const onMove = (ev: PointerEvent) => apply(startWidth + (startX - ev.clientX));
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [sceneDockWidth]
  );

  /** 拖动分隔条调存档列宽度：以左列右边界为基准，向右拖变宽 */
  const startSessionsDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = sessionsWidth;
      const apply = (next: number) => {
        const clamped = Math.min(
          SESSIONS_MAX_WIDTH,
          Math.max(SESSIONS_MIN_WIDTH, Math.round(next))
        );
        setSessionsWidth(clamped);
        writeUiPref(SESSIONS_WIDTH_KEY, String(clamped));
      };
      const onMove = (ev: PointerEvent) => apply(startWidth + (ev.clientX - startX));
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [sessionsWidth]
  );

  useEffect(() => {
    const platform = detectShortcutPlatform();
    const onKeyDown = (e: KeyboardEvent) => {
      const modalOpen = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
      const matched = matchShortcut(e, { platform, editable: isEditableElement(e.target), modalOpen, composing: e.isComposing });
      if (matched === 'open-workbench') { e.preventDefault(); setWorkbenchOpen((v) => !v); }
      else if (matched === 'find-in-chat') { e.preventDefault(); window.dispatchEvent(new CustomEvent<string>(CHAT_FIND_REQUEST_EVENT, { detail: '' })); }
      else if (matched === 'show-shortcuts') { e.preventDefault(); setShortcutsOpen((v) => !v); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        const info = await checkForAppUpdate();
        if (!alive || !info || info.level === 'none') return;
        // 静默版：不主动推送，只在「设置 → 同步与关于」手动检查时才出现
        if (info.level === 'silent') return;
        if (info.level === 'forced') {
          // 强制档永不写入 seen，保证每次启动都拦；延后过的只保留横幅
          if (isUpdateSnoozed()) setUpdateBanner(info);
          else setUpdateInfo(info);
          return;
        }
        if (!shouldAutoShowUpdate(info.latestVersion)) return;
        setUpdateInfo(info);
      })();
    }, 2000);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!urlSyncCode) return;
    const url = new URL(window.location.href);
    let changed = false;
    const fragmentParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    if (fragmentParams.has('sync')) {
      fragmentParams.delete('sync');
      url.hash = fragmentParams.toString();
      changed = true;
    }
    // 兼容旧链接：读取后同样立即清理，避免密钥继续留在地址栏与浏览记录中。
    if (url.searchParams.has('sync')) {
      url.searchParams.delete('sync');
      changed = true;
    }
    if (changed) {
      window.history.replaceState({}, '', url.toString());
    }
  }, [urlSyncCode]);

  const handleOpenSettings = (
    tab: SettingsTab = 'characters',
    anchor?: string,
    opts?: { autoProbe?: boolean; openWizard?: boolean }
  ) => {
    setSettingsTab(tab);
    setSettingsAnchor(anchor);
    setSettingsAutoProbe(opts?.autoProbe === true);
    setSettingsAutoWizard(opts?.openWizard === true);
    setSettingsOpen(true);
  };

  // 新手教程：首次启动自动弹一次（延后 600ms）；若带了联机/同步深链或此刻已有
  // 顶层弹窗打开，则跳过本次，避免教程盖死用户正在处理的入房/同步流程。之后靠设置页按钮重看。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const snap = overlayOpenRef.current;
      if (
        !shouldAutoOpenOnboarding({
          seen: hasSeenOnboarding(),
          hasDeepLink: bootHasDeepLink,
          hasOpenOverlay:
            snap.roomOpen ||
            snap.syncOpen ||
            snap.settingsOpen ||
            snap.workbenchOpen ||
            snap.hasUpdate,
        })
      ) {
        return;
      }
      openOnboarding();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [bootHasDeepLink, openOnboarding]);

  useEffect(() => {
    const onReplay = () => openOnboarding();
    window.addEventListener(ONBOARDING_REPLAY_EVENT, onReplay);
    return () => window.removeEventListener(ONBOARDING_REPLAY_EVENT, onReplay);
  }, [openOnboarding]);

  /**
   * 关窗时才记账：notice 档关掉即不再打扰；forced 档不写 seen（下次启动继续拦），
   * 只把提示降级成顶部横幅，避免用户被彻底锁在门外。
   */
  const handleUpdateClose = () => {
    const info = updateInfo;
    setUpdateInfo(null);
    if (!info) return;
    if (info.level === 'forced') {
      setUpdateBanner(info);
      return;
    }
    // appUpdater 已被 feedback/UpdateModal 静态引用，必然在主包内；直接调用即可（命中缓存）
    markUpdateSeen(info.latestVersion);
  };

  return (
    <AppErrorBoundary>
      <AppStoreProvider>
        <div className="flex h-dvh w-full flex-col overflow-x-clip bg-app" style={{ height: 'var(--app-vv-h, 100dvh)' }}>
          {updateBanner && (
            <div
              role="alert"
              className="flex shrink-0 items-center gap-2 border-b border-danger-line bg-danger-soft/50 px-3 py-2 text-xs text-fg"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-danger" />
              <span className="min-w-0 flex-1">
                v{updateBanner.currentVersion} 已不再支持，请升级到 v{updateBanner.latestVersion}
              </span>
              <Button size="xs" variant="danger" onClick={() => setUpdateInfo(updateBanner)}>
                查看
              </Button>
            </div>
          )}

          <div className="flex min-h-0 w-full flex-1 justify-center">
            {/* 主布局三列：顺序由 columnOrder 决定，lg 以上可拖把手换位 */}
            {columnOrder.map((col) => {
              if (col === 'sessions') {
                return (
                  <Fragment key="sessions">
                    {/* 宽屏：存档列表常驻左侧，不用每次开抽屉；右缘分隔条可拖 */}
                    <aside
                      data-column="sessions"
                      {...columnDropProps('sessions')}
                      className={cn(
                        'hidden shrink-0 border-r border-line bg-surface lg:block',
                        dropTarget === 'sessions' && 'ring-1 ring-inset ring-accent/70'
                      )}
                      style={{ width: sessionsWidth }}
                    >
                      <Suspense
                        fallback={
                          <div className="flex h-full min-h-24 items-center justify-center p-3 text-xs text-fg-subtle">
                            正在展开存档列表…
                          </div>
                        }
                      >
                        <SessionsPanel
                          headerLeading={columnDragHandle('sessions', '剧情存档与分支')}
                        />
                      </Suspense>
                    </aside>

                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label="拖动调整存档列表宽度"
                      onPointerDown={startSessionsDrag}
                      className="group relative hidden w-2 shrink-0 cursor-col-resize touch-none select-none lg:block"
                    >
                      <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-line transition-colors group-hover:bg-accent" />
                    </div>
                  </Fragment>
                );
              }

              if (col === 'chat') {
                return (
                  <div
                    key="chat"
                    data-column="chat"
                    {...columnDropProps('chat')}
                    className={cn(
                      sceneDockVisible
                        ? 'flex min-w-0 flex-1 flex-col lg:border-l lg:border-line'
                        : 'flex min-w-0 flex-1 flex-col lg:border-x lg:border-line',
                      dropTarget === 'chat' && 'ring-1 ring-inset ring-accent/70'
                    )}
                  >
                    <ChatView
                      onOpenSessions={() => setSessionsOpen(true)}
                      onOpenSettings={handleOpenSettings}
                      onOpenWorkbench={() => setWorkbenchOpen(true)}
                      onOpenRoom={() => setRoomOpen(true)}
                      archiveOpen={sceneDockVisible || mobileArchiveOpen}
                      onToggleArchive={toggleArchive}
                      dockSlotEl={sceneDockVisible ? sceneDockEl : null}
                      contentFullWidth={!sceneDockVisible}
                      leadingExtra={columnDragHandle('chat', '聊天')}
                      dockHeaderExtra={columnDragHandle('dock', '本场剧场档案')}
                      paused={settingsOpen || sessionsOpen}
                    />
                  </div>
                );
              }

              /* dock 列：仅停靠栏打开时出现；拖分隔条调宽度，内容由 ChatView portal 进来 */
              if (!sceneDockVisible) return null;
              return (
                <Fragment key="dock">
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="拖动调整本场档案宽度"
                    onPointerDown={startSceneDockDrag}
                    className="group relative w-2 shrink-0 cursor-col-resize touch-none select-none"
                  >
                    <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-line transition-colors group-hover:bg-accent" />
                  </div>
                  <aside
                    id="scene-dock-slot"
                    data-column="dock"
                    {...columnDropProps('dock')}
                    ref={(el) => setSceneDockEl(el)}
                    style={{ width: sceneDockWidth }}
                    className={cn(
                      'min-h-0 shrink-0 overflow-hidden border-l border-line bg-surface',
                      dropTarget === 'dock' && 'ring-1 ring-inset ring-accent/70'
                    )}
                  />
                </Fragment>
              );
            })}

            {/* 窄屏：存档列表走抽屉（打开时才按需加载这个分块） */}
            {sessionsOpen && (
              <Suspense fallback={null}>
                <SessionsDrawer open={sessionsOpen} onClose={() => setSessionsOpen(false)} />
              </Suspense>
            )}

            {onboardingOpen && (
              <Suspense fallback={null}>
                <OnboardingTour
                  key={onboardingRun}
                  open={onboardingOpen}
                  onClose={() => setOnboardingOpen(false)}
                  onOpenSettings={(tab, anchor, opts) => {
                    setOnboardingOpen(false);
                    handleOpenSettings(tab as SettingsTab, anchor, opts);
                  }}
                  onOpenButler={() => {
                    setOnboardingOpen(false);
                    setWorkbenchOpen(true);
                  }}
                />
              </Suspense>
            )}

            {settingsOpen && (
              <Suspense fallback={null}>
                <SettingsModal
                  open={settingsOpen}
                  activeTab={settingsTab}
                  initialAnchor={settingsAnchor}
                  autoProbe={settingsAutoProbe}
                  autoWizard={settingsAutoWizard}
                  onChangeTab={setSettingsTab}
                  onClose={() => setSettingsOpen(false)}
                />
              </Suspense>
            )}
            {(urlSyncCode || urlPairInvite) && (
              <Suspense fallback={null}>
                <SyncModal
                  open={Boolean(urlSyncCode || urlPairInvite)}
                  initialMode="import"
                  initialCode={urlSyncCode ?? ''}
                  initialSyncRelay={urlSyncInvite?.relayUrl}
                  initialPairInvite={urlPairInvite}
                  onConsumeInitialPair={() => setUrlPairInvite(null)}
                  onClose={() => {
                    setUrlSyncInvite(null);
                    setUrlPairInvite(null);
                  }}
                />
              </Suspense>
            )}
            {updateInfo && (
              <Suspense fallback={null}>
                <UpdateModal info={updateInfo} onClose={handleUpdateClose} />
              </Suspense>
            )}
            {workbenchOpen && (
              <Suspense fallback={null}>
                <AgentWorkbenchModal
                  open={workbenchOpen}
                  onClose={() => setWorkbenchOpen(false)}
                  onOpenSettings={(tab) => {
                    setWorkbenchOpen(false);
                    handleOpenSettings(tab as SettingsTab);
                  }}
                  onToggleView={(view) => {
                    window.dispatchEvent(new CustomEvent<string>(TOGGLE_VIEW_EVENT, { detail: view }));
                  }}
                />
              </Suspense>
            )}
            {/* 始终挂载：面板收起（roomOpen=false）时房间仍保持在线，只有显式「关闭/离开房间」才结束 */}
            <Suspense fallback={null}>
              <RoomModal
                open={roomOpen}
                onClose={() => setRoomOpen(false)}
                initialInvite={urlRoomInvite}
                onConsumeInitialInvite={() => setUrlRoomInvite(null)}
              />
            </Suspense>
            {shortcutsOpen && (
              <Suspense fallback={null}>
                <ShortcutHelpModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
              </Suspense>
            )}
            <UndoToast />
            <LiveRegion />
            {/* 余额轮询：进场即查一次，之后每 5 分钟自动刷新顶栏余额 */}
            <BalancePoller />
            <AutoSyncRunner />
          </div>
        </div>
      </AppStoreProvider>
    </AppErrorBoundary>
  );
}

export default App;
