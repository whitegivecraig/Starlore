import { Suspense, useEffect, useState } from 'react';
import { AlertTriangle, Undo2, X } from 'lucide-react';
import { useAppStore } from './store/useAppStore.ts';
import { AppStoreProvider } from './store/AppStoreProvider.tsx';
import { ChatView } from './components/ChatView.tsx';
import { SessionsDrawer } from './components/SessionsDrawer.tsx';
import { SessionsPanel } from './components/SessionsDrawer.tsx';
import { Button, IconButton } from './components/ui/index.ts';
import { AppErrorBoundary } from './components/ErrorBoundary.tsx';
import { lazyWithRetry } from './utils/lazyRetry.ts';
// 更新检查在启动 2 秒后才跑，实现按需加载（只留类型在主包）
import type { UpdateInfo } from './utils/appUpdater.ts';
import type { SettingsTab } from './components/chat/types.ts';
import { TOGGLE_VIEW_EVENT } from './utils/workbenchEvents.ts';
import { extractSyncCodeFromUrl } from './utils/syncUrl.ts';
import { useViewportInsets } from './hooks/useViewportInsets.ts';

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
const RoomModal = lazyWithRetry(() =>
  import('./components/RoomModal.tsx').then((m) => ({ default: m.RoomModal }))
);

/** 删除消息/存档后的撤销条：6 秒内可反悔，避免误触丢剧情 */
const UndoToast = () => {
  const { pendingDelete, undoDelete, dismissUndo } = useAppStore();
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
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('characters');
  const [urlSyncCode, setUrlSyncCode] = useState<string | null>(() => {
    return extractSyncCodeFromUrl(window.location.href);
  });
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  /** forced 档被用户延后后，改用顶部横幅持续提示，而不是把人锁在弹窗外 */
  const [updateBanner, setUpdateBanner] = useState<UpdateInfo | null>(null);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [roomOpen, setRoomOpen] = useState(false);

  // Ctrl/Cmd + K 全局唤起 AI 管家；Composer 只占 Enter/Shift+Enter，不冲突
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      setWorkbenchOpen((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        const { checkForAppUpdate, isUpdateSnoozed, shouldAutoShowUpdate } = await import(
          './utils/appUpdater.ts'
        );
        const info = await checkForAppUpdate();
        if (!alive || !info || info.level === 'none') return;
        // 静默版：不主动推送，只在「设置 → 关于」手动检查时才出现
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

  const handleOpenSettings = (tab: SettingsTab = 'characters') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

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
    // 动态引入，避免把 appUpdater 拉进首屏包；模块此前已加载，这里命中缓存
    void import('./utils/appUpdater.ts').then((m) => m.markUpdateSeen(info.latestVersion));
  };

  return (
    <AppErrorBoundary>
      <AppStoreProvider>
        <div className="flex h-dvh w-full flex-col overflow-x-clip bg-app">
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
            {/* 宽屏：存档列表常驻左侧，不用每次开抽屉 */}
            <aside className="hidden w-80 shrink-0 border-r border-line bg-surface lg:block">
              <SessionsPanel />
            </aside>

            {/* 聊天列：窄屏占满，宽屏与侧栏一起居中限宽；min-w-0 防止内部 flex 子项把列撑破 */}
            <div className="flex w-full min-w-0 max-w-3xl flex-col lg:border-x lg:border-line">
              <ChatView
                onOpenSessions={() => setSessionsOpen(true)}
                onOpenSettings={handleOpenSettings}
                onOpenWorkbench={() => setWorkbenchOpen(true)}
                onOpenRoom={() => setRoomOpen(true)}
                paused={settingsOpen || sessionsOpen}
              />
            </div>

            {/* 窄屏：存档列表走抽屉 */}
            <SessionsDrawer open={sessionsOpen} onClose={() => setSessionsOpen(false)} />

            {settingsOpen && (
              <Suspense fallback={null}>
                <SettingsModal
                  open={settingsOpen}
                  activeTab={settingsTab}
                  onChangeTab={setSettingsTab}
                  onClose={() => setSettingsOpen(false)}
                />
              </Suspense>
            )}
            {urlSyncCode && (
              <Suspense fallback={null}>
                <SyncModal
                  open
                  initialMode="import"
                  initialCode={urlSyncCode}
                  onClose={() => setUrlSyncCode(null)}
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
            {roomOpen && (
              <Suspense fallback={null}>
                <RoomModal open={roomOpen} onClose={() => setRoomOpen(false)} />
              </Suspense>
            )}
            <UndoToast />
          </div>
        </div>
      </AppStoreProvider>
    </AppErrorBoundary>
  );
}

export default App;
