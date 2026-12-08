import React from 'react';
import { Download, ExternalLink, Sparkles } from 'lucide-react';
import type { UpdateInfo } from '../utils/appUpdater';
import { Badge, Button, Modal } from './ui';

interface UpdateModalProps {
  info: UpdateInfo | null;
  onClose: () => void;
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

export const UpdateModal: React.FC<UpdateModalProps> = ({ info, onClose }) => {
  if (!info) return null;

  return (
    <Modal
      open
      onClose={onClose}
      title={`发现新版本 v${info.latestVersion}`}
      subtitle={`当前版本 v${info.currentVersion} · 适配 ${PLATFORM_LABEL[info.platform]}`}
      icon={<Sparkles className="h-4 w-4 text-accent" />}
      maxWidthClass="max-w-md"
      z={70}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <Badge tone="success">v{info.latestVersion}</Badge>
          <span>来源：{info.source === 'mirror' ? '镜像站' : 'GitHub Releases'}</span>
        </div>

        {info.notes.trim() && (
          <div className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-xl border border-line bg-inset p-3 text-xs leading-relaxed text-fg">
            {info.notes.trim()}
          </div>
        )}

        <p className="text-[11px] leading-relaxed text-fg-muted">
          不会在后台静默覆盖安装；此提示仅在首次检测到该版本时弹出一次，关闭后不会再次打扰。
        </p>

        <div className="flex flex-wrap justify-end gap-2">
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
            {info.platform === 'android' ? '下载并安装更新' : '前往下载'}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
