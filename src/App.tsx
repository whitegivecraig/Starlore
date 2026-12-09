import { Suspense, useEffect, useState } from 'react';
import { Undo2, X } from 'lucide-react';
import { useAppStore } from './store/useAppStore';
import { AppStoreProvider } from './store/AppStoreProvider';
import { ChatView } from './components/ChatView';
import { SessionsDrawer } from './components/SessionsDrawer';
import { SessionsPanel } from './components/SessionsDrawer';
import { Button, IconButton } from './components/ui';
import { AppErrorBoundary } from './components/ErrorBoundary';
import { lazyWithRetry } from './utils/lazyRetry';
// 更新检查在启动 2 秒后才跑，实现按需加载（只留类型在主包）
import type { UpdateInfo } from './utils/appUpdater';
import type { SettingsTab } from './components/chat/types';
import { TOGGLE_VIEW_EVENT } from './utils/workbenchEvents.ts';

const SettingsModal = lazyWithRetry(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const SyncModal = lazyWithRetry(() =>
  import('./components/SyncModal').then((m) => ({ default: m.SyncModal }))
);
const UpdateModal = lazyWithRetry(() =>
  import('./components/UpdateModal').then((m) => ({ default: m.UpdateModal }))
);
const AgentWorkbenchModal = lazyWithRetry(() =>
  import('./components/AgentWorkbenchModal').then((m) => ({
    default: m.AgentWorkbenchModal,
  }))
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
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('characters');
  const [urlSyncCode, setUrlSyncCode] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('sync')?.trim() || null;
  });
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);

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
        const { checkForAppUpdate, markUpdateSeen, shouldAutoShowUpdate } = await import(
          './utils/appUpdater'
        );
        const info = await checkForAppUpdate();
        if (!alive || !info?.hasUpdate) return;
        if (!shouldAutoShowUpdate(info.latestVersion)) return;
        // 首次检测到新版本即记录，关闭后不再重复弹出
        markUpdateSeen(info.latestVersion);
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
    if (url.searchParams.has('sync')) {
      url.searchParams.delete('sync');
      window.history.replaceState({}, '', url.toString());
    }
  }, [urlSyncCode]);

  const handleOpenSettings = (tab: SettingsTab = 'characters') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  return (
    <AppErrorBoundary>
      <AppStoreProvider>
      <div className="flex h-dvh w-full justify-center bg-app">
        {/* 宽屏：存档列表常驻左侧，不用每次开抽屉 */}
        <aside className="hidden w-80 shrink-0 border-r border-line bg-surface lg:block">
          <SessionsPanel />
        </aside>

        {/* 聊天列：窄屏占满，宽屏与侧栏一起居中限宽 */}
        <div className="flex w-full max-w-3xl flex-col lg:border-x lg:border-line">
          <ChatView
            onOpenSessions={() => setSessionsOpen(true)}
            onOpenSettings={handleOpenSettings}
            onOpenWorkbench={() => setWorkbenchOpen(true)}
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
            <UpdateModal info={updateInfo} onClose={() => setUpdateInfo(null)} />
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
        <UndoToast />
      </div>
    </AppStoreProvider>
    </AppErrorBoundary>
  );
}

export default App;
