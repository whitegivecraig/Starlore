import React from 'react';
import { AlertTriangle, Download, ExternalLink, Sparkles } from 'lucide-react';
import { snoozeUpdate, type UpdateInfo } from '../utils/appUpdater.ts';
import { Badge, Button, Modal } from './ui/index.ts';

interface UpdateModalProps {
  info: UpdateInfo | null;
  onClose: () => void;
  /** 手动检查更新时允许关闭强迫提示：用户是主动来看的，关掉后主界面横幅仍在提醒 */
  dismissible?: boolean;
}

const PLATFORM_LABEL: Record<UpdateInfo['platform'], string> = {
  windows: 'Windows 桌面版',
  android: 'Android 手机版',
  web: 'Web 网页版',
};

interface AndroidUpdateBridge {
  downloadAndInstallApk?: (url: string) => void;
  openUrl?: (url: string) => void;
}

function triggerDownload(url: string) {
  const bridge = (window as unknown as { StarloreAndroid?: AndroidUpdateBridge }).StarloreAndroid;
  if (bridge?.downloadAndInstallApk && /\.apk(\?|$)/i.test(url)) {
    bridge.downloadAndInstallApk(url);
    return;
  }
  if (bridge?.openUrl) {
    bridge.openUrl(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export const UpdateModal: React.FC<UpdateModalProps> = ({ info, onClose, dismissible = false }) => {
  if (!info) return null;

  // forced 才锁弹窗；手动检查（dismissible）时降级为可关闭，避免设置面板被卡住
  const forced = info.level === 'forced' && !dismissible;
  const downloadLabel = info.platform === 'android' ? '下载并安装更新' : '前往下载';

  return (
    <Modal
      open
      onClose={onClose}
      closable={!forced}
      title={forced ? '需要更新后才能继续使用' : `发现新版本 v${info.latestVersion}`}
      subtitle={
        forced
          ? `当前 v${info.currentVersion} · 最低支持 v${info.latestVersion}`
          : `当前版本 v${info.currentVersion} · 适配 ${PLATFORM_LABEL[info.platform]}`
      }
      icon={
        forced ? (
          <AlertTriangle className="h-4 w-4 text-danger" />
        ) : (
          <Sparkles className="h-4 w-4 text-accent" />
        )
      }
      maxWidthClass="max-w-md"
      z={70}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <Badge tone={forced ? 'danger' : 'success'}>v{info.latestVersion}</Badge>
          <span>
            来源：
            {info.source === 'mirror'
              ? '镜像站'
              : info.source === 'cdn'
                ? 'jsDelivr 版本清单'
                : 'GitHub Releases'}
          </span>
        </div>

        {forced && info.forceHint.trim() !== '' && (
          <div className="rounded-xl border border-danger-line bg-danger-soft/40 p-3 text-xs leading-relaxed text-fg">
            {info.forceHint.trim()}
          </div>
        )}

        {info.notes.trim() !== '' && (
          <div className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-xl border border-line bg-inset p-3 text-xs leading-relaxed text-fg">
            {info.notes.trim()}
          </div>
        )}

        <p className="text-[11px] leading-relaxed text-fg-muted">
          {forced
            ? '更新不会静默覆盖安装；角色卡、世界书与存档都保存在本地，不受升级影响。'
            : '不会在后台静默覆盖安装；此提示仅在首次检测到该版本时弹出一次，关闭后不会再次打扰。'}
        </p>

        <div className="flex flex-wrap justify-end gap-2">
          {forced ? (
            <>
              <Button
                size="sm"
                onClick={() => {
                  snoozeUpdate(24);
                  onClose();
                }}
              >
                暂时无法更新
              </Button>
              <Button
                variant="danger"
                size="sm"
                icon={<Download className="h-3.5 w-3.5" />}
                onClick={() => {
                  triggerDownload(info.downloadUrl);
                  onClose();
                }}
              >
                {downloadLabel}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" onClick={onClose}>
                知道了，暂不更新
              </Button>
              {info.releaseUrl !== info.downloadUrl && (
                <Button
                  size="sm"
                  icon={<ExternalLink className="h-3.5 w-3.5" />}
                  onClick={() => triggerDownload(info.releaseUrl)}
                >
                  查看发布页
                </Button>
              )}
              <Button
                variant="primary"
                size="sm"
                icon={<Download className="h-3.5 w-3.5" />}
                onClick={() => {
                  triggerDownload(info.downloadUrl);
                  onClose();
                }}
              >
                {downloadLabel}
              </Button>
            </>
          )}
        </div>

        {forced && (
          <p className="text-[11px] leading-relaxed text-fg-subtle">
            选择「暂时无法更新」后延后 24 小时再提醒，期间主界面顶部保留提示条。
          </p>
        )}
      </div>
    </Modal>
  );
};
