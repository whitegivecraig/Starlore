import React from 'react';
import { Check, Copy, Download, Link2, ShieldCheck } from 'lucide-react';
import { Badge, Button, Textarea } from '../ui/index.ts';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface SyncExportResultProps {
  code: string;
  sizeBytes: number | null;
  kind: 'delta' | 'bundle' | null;
  changed: number;
  usedLanUpload: boolean;
  copiedType: 'code' | 'link' | null;
  shareUrl: string;
  onCopy: (text: string, type: 'code' | 'link') => void;
  onDownload: () => void;
}

/** 同步码生成结果卡片：展示端到端加密状态、增量信息与复制 / 存文件 / 直达链接动作 */
export const SyncExportResult: React.FC<SyncExportResultProps> = ({
  code,
  sizeBytes,
  kind,
  changed,
  usedLanUpload,
  copiedType,
  shareUrl,
  onCopy,
  onDownload,
}) => (
  <div className="space-y-2 rounded-xl border border-line bg-surface p-3">
    <div className="flex items-center justify-between text-[11px] text-fg-muted">
      <span className="inline-flex items-center gap-1 text-success-fg">
        <ShieldCheck className="h-3.5 w-3.5" />
        {code.startsWith('SL-')
          ? usedLanUpload
            ? '已加密暂存至局域网中转（24 小时有效）'
            : '已端到端加密上传（7 天有效）'
          : '已生成离线压缩码'}
      </span>
      {sizeBytes !== null && <span>{formatBytes(sizeBytes)}</span>}
    </div>
    {kind && (
      <div className="flex flex-wrap items-center gap-1.5">
        {kind === 'delta' ? (
          <Badge tone="success">增量同步 · 仅传 {changed} 个变更会话</Badge>
        ) : (
          <Badge tone="neutral">全量同步</Badge>
        )}
        {kind === 'delta' && (
          <span className="text-[11px] text-fg-muted">
            接收端会按会话 updatedAt 合并，未改动的存档与 API 设置不受影响
          </span>
        )}
      </div>
    )}
    <Textarea
      rows={code.length > 120 ? 4 : 2}
      readOnly
      value={code}
      className="font-mono text-xs"
      onFocus={(e) => e.currentTarget.select()}
    />
    <div className="flex flex-wrap gap-2">
      <Button
        size="xs"
        variant="primary"
        icon={
          copiedType === 'code' ? (
            <Check className="h-3.5 w-3.5" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )
        }
        onClick={() => onCopy(code, 'code')}
      >
        {copiedType === 'code' ? '已复制' : '复制同步码'}
      </Button>
      <Button
        size="xs"
        variant={code.length > 2900 && !code.startsWith('SL-') ? 'primary' : undefined}
        icon={<Download className="h-3.5 w-3.5" />}
        onClick={onDownload}
      >
        {code.length > 2900 && !code.startsWith('SL-') ? '存为文件（推荐）' : '存为文件'}
      </Button>
      {shareUrl && (
        <Button
          size="xs"
          icon={
            copiedType === 'link' ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <Link2 className="h-3.5 w-3.5" />
            )
          }
          onClick={() => onCopy(shareUrl, 'link')}
        >
          {copiedType === 'link' ? '已复制链接' : '复制直达链接'}
        </Button>
      )}
    </div>
    {code.length > 2900 && !code.startsWith('SL-') && (
      <p className="text-[11px] leading-relaxed text-fg-subtle">
        提示：当前离线压缩码共 {code.length} 字符，已超出二维码物理容量上限（约 2900 字节），跨设备建议直接点「存为文件」发送文件或改用云端加密短码。
      </p>
    )}
  </div>
);