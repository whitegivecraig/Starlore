import React, { Suspense, useEffect, useRef, useState } from 'react';
import {
  Cloud,
  CornerDownLeft,
  Database,
  Download,
  FolderCheck,
  FolderOpen,
  ImageOff,
  Loader2,
  Package,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { ModulePackMode } from './ModulePackModal.tsx';
import type { SyncModalMode } from '../SyncModal.tsx';
import { useEnterBehavior } from '../../hooks/useEnterBehavior.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import { checkForAppUpdate, getAppVersion, type UpdateInfo } from '../../utils/appUpdater.ts';
import {
  exportStateAsBlob,
  getBrowserPersistenceStatus,
  getLastBackupTs,
  getLinkedBackupDirectoryName,
  getNativeVaultInfo,
  isTauriVaultAvailable,
  markBackupDone,
  pickBackupDirectory,
  requestBrowserPersistence,
  restoreFromBackupDirectory,
  supportsDirectoryBackup,
  unlinkBackupDirectory,
  type BrowserPersistenceStatus,
  type NativeVaultInfo,
} from '../../utils/localVault.ts';
import { getOpfsVaultInfo, type OpfsVaultInfo } from '../../utils/opfsVault.ts';
import { readImportFile } from '../../utils/importAssets.ts';
import { lazyWithRetry } from '../../utils/lazyRetry.ts';
import { Alert, Badge, Button, SectionCard } from '../ui/index.ts';

const SyncModal = lazyWithRetry(() =>
  import('../SyncModal.tsx').then((m) => ({ default: m.SyncModal }))
);
const UpdateModal = lazyWithRetry(() =>
  import('../UpdateModal.tsx').then((m) => ({ default: m.UpdateModal }))
);
const ModulePackModal = lazyWithRetry(() =>
  import('./ModulePackModal.tsx').then((m) => ({ default: m.ModulePackModal }))
);

export const SyncAndAboutPanel: React.FC = () => {
  const {
    sessions,
    characters,
    worldbooks,
    personas,
    summaries,
    activeSessionId,
    apiConfig,
    mediaConfig,
    balance,
    textRules,
    importAllData,
    clearAllImages,
  } = useAppStore();
  const [syncModalMode, setSyncModalMode] = useState<SyncModalMode | null>(null);
  const [modulePackMode, setModulePackMode] = useState<ModulePackMode | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [importingBackup, setImportingBackup] = useState(false);
  const [pendingBackup, setPendingBackup] = useState<{ name: string; json: string } | null>(null);
  const [confirmClearImages, setConfirmClearImages] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [manualUpdateInfo, setManualUpdateInfo] = useState<UpdateInfo | null>(null);
  const [vaultInfo, setVaultInfo] = useState<NativeVaultInfo | null>(null);
  const [persistStatus, setPersistStatus] = useState<BrowserPersistenceStatus>('unsupported');
  const [opfsInfo, setOpfsInfo] = useState<OpfsVaultInfo | null>(null);
  const [linkedDir, setLinkedDir] = useState<string | null>(null);
  const [lastBackupTs, setLastBackupTs] = useState<number>(() => getLastBackupTs());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { enterKeyMode, setEnterKeyMode } = useEnterBehavior();

  const inTauri = isTauriVaultAvailable();
  const canPickDir = !inTauri && supportsDirectoryBackup();

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (inTauri) {
        const info = await getNativeVaultInfo();
        if (alive) setVaultInfo(info);
      } else {
        const [st, dir, opfs] = await Promise.all([
          getBrowserPersistenceStatus(),
          getLinkedBackupDirectoryName(),
          getOpfsVaultInfo(),
        ]);
        if (alive) {
          setPersistStatus(st);
          setLinkedDir(dir);
          setOpfsInfo(opfs);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [inTauri]);

  const buildCurrentState = () => ({
    characters,
    worldbooks,
    personas,
    sessions,
    summaries,
    activeSessionId,
    apiConfig,
    mediaConfig,
    balance,
    textRules,
  });

  const handleExport = () => {
    const blob = exportStateAsBlob(buildCurrentState());
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `starlore-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    const now = Date.now();
    markBackupDone(now);
    setLastBackupTs(now);
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportingBackup(true);
    setStatusMsg(null);
    setPendingBackup(null);
    try {
      const json = await readImportFile(file, 50 * 1024 * 1024);
      setPendingBackup({ name: file.name, json });
    } catch (err) {
      setStatusMsg(`导入失败：${err instanceof Error ? err.message : '读取备份文件失败'}`);
    } finally {
      setImportingBackup(false);
    }
  };

  const confirmImportBackup = async () => {
    if (!pendingBackup) return;
    const res = await importAllData(pendingBackup.json);
    setPendingBackup(null);
    setStatusMsg(res.ok ? '数据导入成功！' : `导入失败：${res.error}`);
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateMsg(null);
    try {
      const info = await checkForAppUpdate();
      if (!info) {
        setUpdateMsg('暂时连不上更新服务，请稍后再试或前往 GitHub Releases 查看。');
        return;
      }
      if (!info.hasUpdate) {
        setUpdateMsg(`当前已是最新版本（v${info.currentVersion}）`);
        return;
      }
      setManualUpdateInfo(info);
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <div className="space-y-3">
      <SectionCard
        title="多端同步（手机 ↔ 电脑）"
        icon={<Cloud className="h-3.5 w-3.5 text-accent" />}
        aside={<Badge tone="neutral">端到端加密 / 局域网免配置</Badge>}
        bodyClassName="space-y-2.5"
      >
        <p className="text-xs leading-relaxed text-fg-muted">
          支持 ChaCha20 加密短码、同 Wi-Fi 局域网免配置互传以及离线压缩码，合并时可保留本机模型接口配置。
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="primary"
            icon={<Cloud className="h-3.5 w-3.5" />}
            onClick={() => setSyncModalMode('export')}
          >
            生成同步码
          </Button>
          <Button
            size="sm"
            icon={<Download className="h-3.5 w-3.5" />}
            onClick={() => setSyncModalMode('import')}
          >
            导入同步码
          </Button>
        </div>
      </SectionCard>

      <SectionCard
        title="模组包（.starlorepack）"
        icon={<Package className="h-3.5 w-3.5 text-accent" />}
        aside={<Badge tone="neutral">角色 / 世界书 / 规则 / 皮肤一键带走</Badge>}
        bodyClassName="space-y-2.5"
      >
        <p className="text-xs leading-relaxed text-fg-muted">
          把多个角色卡、世界书、替换规则与扩展打成一个包，媒体按内容哈希去重；导入前先看清单，再决定是否一并还原皮肤与 TRPG 规则。
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            icon={<Package className="h-3.5 w-3.5" />}
            onClick={() => setModulePackMode('export')}
          >
            导出完整模组包
          </Button>
          <Button
            size="sm"
            icon={<Upload className="h-3.5 w-3.5" />}
            onClick={() => setModulePackMode('import')}
          >
            导入模组包
          </Button>
        </div>
      </SectionCard>

      <SectionCard
        title="整包数据备份"
        icon={<Database className="h-3.5 w-3.5 text-accent" />}
        aside={
          <Badge tone="neutral">
            {sessions.length} 存档 · {characters.length} 角色 · {worldbooks.length} 世界书
          </Badge>
        }
        bodyClassName="space-y-2.5"
      >
        <p className="text-xs leading-relaxed text-fg-muted">
          所有角色卡、世界书、剧情与配图均保存在本地。换设备或清理浏览器缓存前建议导出一份 JSON 备份。
        </p>

        {/* ── 本机持久化与独立保险库状态 ───────────────────────── */}
        <div className="space-y-1.5 rounded-xl border border-line bg-inset/60 p-2.5 text-xs">
          {inTauri ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="inline-flex items-center gap-1 font-medium text-fg">
                  <ShieldCheck className="h-3.5 w-3.5 text-success" />
                  独立文件保险库已开启
                </span>
                <Badge tone="success">
                  {vaultInfo?.exists
                    ? `${(vaultInfo.sizeBytes / 1024).toFixed(1)} KB`
                    : '等待首次同步'}
                </Badge>
              </div>
              <p className="text-[11px] leading-relaxed text-fg-muted">
                存档会同步写入系统应用数据目录，脱离 WebView 缓存；清理缓存后重启 App 会自动恢复。
              </p>
              {vaultInfo?.path && (
                <p className="truncate font-mono text-[10px] text-fg-subtle" title={vaultInfo.path}>
                  {vaultInfo.path}
                </p>
              )}
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="inline-flex items-center gap-1 font-medium text-fg">
                  <ShieldCheck className="h-3.5 w-3.5 text-accent" />
                  浏览器持久存储状态
                </span>
                <div className="flex items-center gap-1.5">
                  <Badge
                    tone={
                      persistStatus === 'persisted'
                        ? 'success'
                        : persistStatus === 'best-effort'
                          ? 'warn'
                          : 'neutral'
                    }
                  >
                    {persistStatus === 'persisted'
                      ? '已锁定持久配额'
                      : persistStatus === 'best-effort'
                        ? '普通配额（清缓存会清空）'
                        : '浏览器不支持查询'}
                  </Badge>
                  {persistStatus === 'best-effort' && (
                    <button
                      type="button"
                      onClick={() =>
                        void requestBrowserPersistence().then((next) => setPersistStatus(next))
                      }
                      className="text-[11px] text-accent hover:underline cursor-pointer"
                    >
                      申请锁定
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-fg-muted">
                上次手动/自动备份：
                {lastBackupTs > 0
                  ? new Date(lastBackupTs).toLocaleString('zh-CN', { hour12: false })
                  : '尚未备份（建议导出或绑定本地文件夹）'}
              </p>
              {opfsInfo && (
                <p className="text-[11px] text-fg-muted">
                  OPFS 私有镜像：
                  {!opfsInfo.supported
                    ? '当前浏览器不支持'
                    : opfsInfo.exists
                      ? `已开启（${opfsInfo.sessionCount} 个存档分片）`
                      : '已就绪（等待首次自动镜像）'}
                </p>
              )}
              {canPickDir && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    size="sm"
                    icon={
                      linkedDir ? (
                        <FolderCheck className="h-3.5 w-3.5 text-success" />
                      ) : (
                        <FolderOpen className="h-3.5 w-3.5" />
                      )
                    }
                    onClick={() =>
                      void pickBackupDirectory(buildCurrentState()).then((res) => {
                        if (res.ok && res.name) {
                          setLinkedDir(res.name);
                          setLastBackupTs(Date.now());
                          setStatusMsg(
                            `已绑定本地自动备份文件夹「${res.name}」，对话时会自动镜像写入。`
                          );
                        } else if (res.error) {
                          setStatusMsg(res.error);
                        }
                      })
                    }
                  >
                    {linkedDir ? `自动备份：${linkedDir}` : '绑定本地自动备份文件夹'}
                  </Button>
                  {linkedDir && (
                    <Button
                      size="sm"
                      onClick={() =>
                        void unlinkBackupDirectory().then(() => {
                          setLinkedDir(null);
                          setStatusMsg('已解除本地文件夹自动备份绑定。');
                        })
                      }
                    >
                      解除绑定
                    </Button>
                  )}
                  <Button
                    size="sm"
                    icon={<Upload className="h-3.5 w-3.5" />}
                    onClick={() =>
                      void restoreFromBackupDirectory().then(async (res) => {
                        if (res.ok && res.json) {
                          const imported = await importAllData(res.json);
                          if (imported.ok) {
                            if (res.folderName) setLinkedDir(res.folderName);
                            setStatusMsg(`已从「${res.folderName}」恢复全部存档并重新绑定自动备份！`);
                          } else {
                            setStatusMsg(`恢复失败：${imported.error}`);
                          }
                        } else if (res.error) {
                          setStatusMsg(res.error);
                        }
                      })
                    }
                  >
                    从文件夹恢复
                  </Button>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon={<Download className="h-3.5 w-3.5" />} onClick={handleExport}>
            导出 JSON 备份
          </Button>
          <Button
            size="sm"
            loading={importingBackup}
            icon={importingBackup ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            onClick={() => fileInputRef.current?.click()}
          >
            {importingBackup ? '读取中…' : '导入 JSON 备份'}
          </Button>
          <Button
            size="sm"
            variant={confirmClearImages ? 'danger' : undefined}
            icon={<ImageOff className="h-3.5 w-3.5" />}
            onClick={() => {
              if (!confirmClearImages) {
                setConfirmClearImages(true);
                return;
              }
              clearAllImages();
              setConfirmClearImages(false);
              setStatusMsg('已清空所有剧情配图（角色头像保留），本地空间已释放。');
            }}
          >
            {confirmClearImages ? '确认清空所有剧情配图？' : '清空剧情配图'}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleImport(e)}
            className="hidden"
          />
        </div>
        {pendingBackup && (
          <Alert
            tone="warn"
            action={
              <div className="flex shrink-0 items-center gap-1.5">
                <Button size="xs" onClick={() => setPendingBackup(null)}>
                  取消
                </Button>
                <Button size="xs" variant="danger" onClick={confirmImportBackup}>
                  确认覆盖本机数据
                </Button>
              </div>
            }
          >
            已读取「{pendingBackup.name}」，导入将覆盖当前本地全部存档、角色与配置，是否继续？
          </Alert>
        )}
        {statusMsg && <Alert tone="info">{statusMsg}</Alert>}
      </SectionCard>

      <div data-setting-anchor="enter-key">
        <SectionCard
          title="输入与快捷键"
          icon={<CornerDownLeft className="h-3.5 w-3.5 text-accent" />}
          aside={<Badge tone="neutral">{enterKeyMode === 'send' ? 'Enter 发送' : 'Enter 换行'}</Badge>}
          bodyClassName="space-y-2.5"
        >
          <p className="text-xs leading-relaxed text-fg-muted">
            设置聊天输入框按下回车键（Enter）时的默认行为，仅保存在当前设备。
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setEnterKeyMode('send')}
              aria-pressed={enterKeyMode === 'send'}
              className={`rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
                enterKeyMode === 'send'
                  ? 'border-accent-line bg-accent-soft text-fg'
                  : 'border-line bg-inset text-fg-muted hover:text-fg'
              }`}
            >
              <div className="text-xs font-medium">Enter 发送消息</div>
              <div className="mt-0.5 text-[11px] text-fg-subtle">Shift + Enter 换行</div>
            </button>
            <button
              type="button"
              onClick={() => setEnterKeyMode('newline')}
              aria-pressed={enterKeyMode === 'newline'}
              className={`rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
                enterKeyMode === 'newline'
                  ? 'border-accent-line bg-accent-soft text-fg'
                  : 'border-line bg-inset text-fg-muted hover:text-fg'
              }`}
            >
              <div className="text-xs font-medium">Enter 插入换行</div>
              <div className="mt-0.5 text-[11px] text-fg-subtle">Ctrl / Cmd + Enter 或点按钮发送</div>
            </button>
          </div>
        </SectionCard>
      </div>

      <SectionCard
        title="版本与更新"
        icon={<Sparkles className="h-3.5 w-3.5 text-accent" />}
        aside={<Badge tone="neutral">v{getAppVersion()}</Badge>}
        bodyClassName="space-y-2.5"
      >
        <p className="text-xs leading-relaxed text-fg-muted">
          星语剧场（Starlore）采用本地优先架构，数据只存在你自己的设备中。发现新版本时仅提示一次，不会静默覆盖。
        </p>
        <Button
          size="sm"
          icon={<RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />}
          disabled={checkingUpdate}
          onClick={() => void handleCheckUpdate()}
        >
          {checkingUpdate ? '正在检查…' : `检查更新（当前 v${getAppVersion()}）`}
        </Button>
        {updateMsg && <Alert tone="info">{updateMsg}</Alert>}
      </SectionCard>

      {syncModalMode && (
        <Suspense fallback={null}>
          <SyncModal
            open
            initialMode={syncModalMode}
            onClose={() => setSyncModalMode(null)}
          />
        </Suspense>
      )}
      {modulePackMode && (
        <Suspense fallback={null}>
          <ModulePackModal
            open
            initialMode={modulePackMode}
            onClose={() => setModulePackMode(null)}
          />
        </Suspense>
      )}
      {manualUpdateInfo && (
        <Suspense fallback={null}>
          <UpdateModal
            info={manualUpdateInfo}
            onClose={() => setManualUpdateInfo(null)}
            dismissible
          />
        </Suspense>
      )}
    </div>
  );
};
