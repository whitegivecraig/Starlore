import React, { lazy, Suspense, useRef, useState } from 'react';
import { Cloud, Database, Download, ImageOff, RefreshCw, Sparkles, Upload } from 'lucide-react';
import type { SyncModalMode } from '../SyncModal';
import { useAppStore } from '../../store/useAppStore';
import { checkForAppUpdate, getAppVersion, type UpdateInfo } from '../../utils/appUpdater';
import { Alert, Badge, Button, SectionCard } from '../ui';

const SyncModal = lazy(() =>
  import('../SyncModal').then((m) => ({ default: m.SyncModal }))
);
const UpdateModal = lazy(() =>
  import('../UpdateModal').then((m) => ({ default: m.UpdateModal }))
);

export const SyncAndAboutPanel: React.FC = () => {
  const { sessions, characters, worldbooks, exportAllData, importAllData, clearAllImages } =
    useAppStore();
  const [syncModalMode, setSyncModalMode] = useState<SyncModalMode | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [confirmClearImages, setConfirmClearImages] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [manualUpdateInfo, setManualUpdateInfo] = useState<UpdateInfo | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleExport = () => {
    const json = exportAllData();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `starlore-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const res = importAllData(String(reader.result || ''));
      setStatusMsg(res.ok ? '数据导入成功！' : `导入失败：${res.error}`);
    };
    reader.readAsText(file);
    e.target.value = '';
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
        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon={<Download className="h-3.5 w-3.5" />} onClick={handleExport}>
            导出 JSON 备份
          </Button>
          <Button
            size="sm"
            icon={<Upload className="h-3.5 w-3.5" />}
            onClick={() => fileInputRef.current?.click()}
          >
            导入 JSON 备份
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
            onChange={handleImport}
            className="hidden"
          />
        </div>
        {statusMsg && <Alert tone="info">{statusMsg}</Alert>}
      </SectionCard>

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
      {manualUpdateInfo && (
        <Suspense fallback={null}>
          <UpdateModal info={manualUpdateInfo} onClose={() => setManualUpdateInfo(null)} />
        </Suspense>
      )}
    </div>
  );
};
