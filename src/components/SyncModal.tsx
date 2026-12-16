import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Download,
  FileArchive,
  Link2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Unlink,
  Upload,
  Wifi,
} from 'lucide-react';
import {
  useAutoSyncActions,
  useAutoSyncPair,
  useAutoSyncRuntime,
} from '../hooks/useAutoSync.ts';
import { buildPairShareUrl, isTauriOrigin } from '../utils/syncUrl.ts';
import { useAppActions, useAppConfig } from '../store/useAppStore.ts';
import {
  encodeOfflineSyncCode,
  isSyncDeltaPayload,
  saveSyncBaseline,
  summarizeSyncBundle,
  type SyncBundle,
  type SyncImportMode,
  type SyncPayload,
} from '../utils/syncBundle.ts';
import {
  pingRelay,
  probeLanRelay,
  resolveSyncInput,
  uploadSyncPayload,
} from '../utils/syncClient.ts';
import { summarizeSyncDelta } from '../utils/syncDelta.ts';
import { copyText } from '../utils/clipboard.ts';
import { downloadTextFile } from '../utils/fileDownload.ts';
import { buildSyncShareUrl } from '../utils/syncUrl.ts';
import { SelfHostRelayGuide } from './sync/SelfHostRelayGuide.tsx';
import { Alert, Badge, Button, Field, Input, Modal, Switch, Textarea } from './ui/index.ts';

export type SyncModalMode = 'export' | 'import';

interface SyncModalProps {
  open: boolean;
  initialMode?: SyncModalMode;
  initialCode?: string;
  initialSyncRelay?: string;
  initialPairInvite?: { code: string; relayUrl?: string } | null;
  onConsumeInitialPair?: () => void;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const SyncModal: React.FC<SyncModalProps> = ({
  open,
  initialMode = 'export',
  initialCode = '',
  initialSyncRelay = '',
  initialPairInvite = null,
  onConsumeInitialPair,
  onClose,
}) => {
  const config = useAppConfig();
  const actions = useAppActions();
  const apiConfig = config.apiConfig;
  const updateApiConfig = actions.updateApiConfig;
  const exportSyncBundle = actions.exportSyncBundle;
  const prepareSyncPayload = actions.prepareSyncPayload;
  const applySyncBundle = actions.applySyncBundle;
  const applySyncDeltaToStore = actions.applySyncDeltaToStore;

  const [mode, setMode] = useState<SyncModalMode>(initialMode);
  const [relayUrl, setRelayUrl] = useState(
    () => initialPairInvite?.relayUrl || initialSyncRelay || apiConfig.syncRelayUrl || ''
  );
  const [includeImages, setIncludeImages] = useState(true);
  const [forceFull, setForceFull] = useState(false);

  // 导出状态
  const [exporting, setExporting] = useState(false);
  const [exportedCode, setExportedCode] = useState('');
  const [exportedSize, setExportedSize] = useState<number | null>(null);
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);
  const [exportedKind, setExportedKind] = useState<'delta' | 'bundle' | null>(null);
  const [exportedChanged, setExportedChanged] = useState(0);

  // 导入状态
  const [importInput, setImportInput] = useState(initialCode);
  const [resolving, setResolving] = useState(false);
  const [previewPayload, setPreviewPayload] = useState<SyncPayload | null>(null);
  const [importMode, setImportMode] = useState<SyncImportMode>('merge');
  const [keepLocalConfig, setKeepLocalConfig] = useState(true);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const syncFileInputRef = useRef<HTMLInputElement | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(() =>
    initialPairInvite ? '已通过配对链接绑定设备，正在后台自动同步…' : null
  );

  // 多端一次配对 · 自动异步/准实时同步
  const pair = useAutoSyncPair();
  const autoRuntime = useAutoSyncRuntime();
  const { startPairHost, joinPair, setEnabled: setPairEnabled, unpair, syncNow } =
    useAutoSyncActions();
  const [pairInput, setPairInput] = useState('');
  const [pairCopied, setPairCopied] = useState<'code' | 'link' | null>(null);

  useEffect(() => {
    if (!initialPairInvite) return;
    try {
      const full = initialPairInvite.relayUrl
        ? `${initialPairInvite.code}@${initialPairInvite.relayUrl}`
        : initialPairInvite.code;
      joinPair(full, includeImages);
      if (initialPairInvite.relayUrl) {
        updateApiConfig({ syncRelayUrl: initialPairInvite.relayUrl });
      }
      void syncNow();
    } finally {
      onConsumeInitialPair?.();
    }
  }, [initialPairInvite, includeImages, joinPair, onConsumeInitialPair, syncNow, updateApiConfig]);

  // 中转服务连通性 & 局域网自动探测
  const [pinging, setPinging] = useState(false);
  const [pingState, setPingState] = useState<{ ok: boolean; detail: string } | null>(null);
  const [lanInfo, setLanInfo] = useState<{ ok: boolean; lanHosts: string[]; url: string }>({
    ok: false,
    lanHosts: [],
    url: '',
  });
  const [usedLanUpload, setUsedLanUpload] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void probeLanRelay().then((info) => {
      if (alive) setLanInfo(info);
    });
    return () => {
      alive = false;
    };
  }, [open]);

  const handleRelayChange = (val: string) => {
    setRelayUrl(val);
    updateApiConfig({ syncRelayUrl: val.trim() });
  };

  const handleCloudExport = async () => {
    setExporting(true);
    setErrorMsg(null);
    setDoneMsg(null);
    try {
      const prepared = await prepareSyncPayload({ relayUrl, includeImages, forceFull });
      const res = await uploadSyncPayload(prepared.payload, relayUrl);
      // 只有上传成功才推进基准，失败下次仍按旧基准重算（宁可多传也不丢改动）
      saveSyncBaseline(relayUrl, prepared.nextManifest);
      setExportedCode(res.code);
      setExportedSize(res.sizeBytes);
      setUsedLanUpload(Boolean(res.usedLanRelay));
      setExportedKind(prepared.kind);
      setExportedChanged(prepared.changedSessions);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成云端同步码失败');
    } finally {
      setExporting(false);
    }
  };

  const handleOfflineExport = async () => {
    setExporting(true);
    setErrorMsg(null);
    setDoneMsg(null);
    try {
      // 离线码是一锤子粘贴，接收端不一定有基准，始终走全量
      const bundle = await exportSyncBundle(includeImages);
      const code = await encodeOfflineSyncCode(bundle);
      setExportedCode(code);
      setExportedSize(code.length);
      setExportedKind('bundle');
      setExportedChanged(bundle.state.sessions.length);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成离线压缩码失败');
    } finally {
      setExporting(false);
    }
  };

  const copyWithFeedback = async (text: string, type: 'code' | 'link') => {
    // 线上是 http，navigator.clipboard 不存在，必须走 execCommand 兜底
    const ok = await copyText(text);
    if (ok) {
      setCopiedType(type);
      setTimeout(() => setCopiedType(null), 1500);
    } else {
      setErrorMsg('复制失败，请手动选中文本复制');
    }
  };

  const handleResolveImport = async () => {
    const raw = importInput.trim();
    if (!raw) {
      setErrorMsg('请先输入或粘贴同步码');
      return;
    }
    setResolving(true);
    setErrorMsg(null);
    setDoneMsg(null);
    setPreviewPayload(null);
    try {
      const payload = await resolveSyncInput(raw, relayUrl);
      setPreviewPayload(payload);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '解析同步码失败');
    } finally {
      setResolving(false);
    }
  };

  // 通过 URL #sync=XXXX 打开时自动尝试解析；旧 ?sync= 链接仅保留兼容读取。
  useEffect(() => {
    if (!open || initialMode !== 'import' || !initialCode) return;
    let cancelled = false;
    resolveSyncInput(initialCode, relayUrl)
      .then((payload) => {
        if (!cancelled) setPreviewPayload(payload);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : '解析同步码失败');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, initialMode, initialCode, relayUrl]);

  const handleDownloadExportedCode = () => {
    if (!exportedCode) return;
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    downloadTextFile(
      exportedCode,
      `starlore-sync-${stamp}.txt`,
      'text/plain;charset=utf-8'
    );
    setDoneMsg('已将同步码保存为本地文本文件，跨端传文件后可直接「从文件读取」导入。');
  };

  const handleImportSyncFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = (await file.text()).trim();
      if (!text) {
        setErrorMsg('所选文件内容为空');
        return;
      }
      setImportInput(text);
      setPreviewPayload(null);
      setConfirmOverwrite(false);
      setErrorMsg(null);
      setDoneMsg(`已读取文件「${file.name}」，点击「解析并预览内容」即可继续。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '读取同步文件失败');
    }
  };

  const handleConfirmImport = async () => {
    if (!previewPayload) return;
    if (!isSyncDeltaPayload(previewPayload) && importMode === 'overwrite' && !confirmOverwrite) {
      setConfirmOverwrite(true);
      return;
    }
    if (isSyncDeltaPayload(previewPayload)) {
      await applySyncDeltaToStore(previewPayload);
      setDoneMsg('增量变更已合并到本机，本地未改动的存档与 API 设置保持不变。');
    } else {
      await applySyncBundle(previewPayload as SyncBundle, {
        mode: importMode,
        keepLocalConfig: importMode === 'merge' ? keepLocalConfig : false,
      });
      setDoneMsg('全部设置与剧情已成功导入！');
    }
    setPreviewPayload(null);
    setConfirmOverwrite(false);
  };

  const previewBundle =
    previewPayload && !isSyncDeltaPayload(previewPayload) ? previewPayload : null;
  const previewDelta =
    previewPayload && isSyncDeltaPayload(previewPayload) ? previewPayload : null;
  const summary = previewBundle ? summarizeSyncBundle(previewBundle) : null;
  const deltaSummary = previewDelta ? summarizeSyncDelta(previewDelta) : null;
  const shareUrl = (() => {
    if (!exportedCode || !exportedCode.startsWith('SL-') || typeof window === 'undefined') {
      return '';
    }
    let origin = window.location.origin;
    const host = window.location.hostname;
    if ((host === 'localhost' || host === '127.0.0.1') && lanInfo.lanHosts.length > 0) {
      const portPart = window.location.port ? `:${window.location.port}` : '';
      origin = `${window.location.protocol}//${lanInfo.lanHosts[0]}${portPart}`;
    }
    return buildSyncShareUrl(origin, window.location.pathname, exportedCode, relayUrl);
  })();

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="多端数据互通（设置与剧情同步）"
      subtitle="支持端到端加密短码跨 APP / Web 一键同步全部设置、角色、世界书与剧情存档"
      icon={<Cloud className="h-4 w-4 text-accent" />}
      maxWidthClass="max-w-lg"
      z={60}
    >
      <div className="space-y-4">
        {/* 模式切换 */}
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-hover p-1">
          <button
            type="button"
            onClick={() => {
              setMode('export');
              setErrorMsg(null);
              setDoneMsg(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
              mode === 'export' ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            导出同步码
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('import');
              setErrorMsg(null);
              setDoneMsg(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
              mode === 'import' ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            导入同步码
          </button>
        </div>

        {/* 中转服务地址 */}
        <Field
          label="同步中转服务地址"
          hint={
            lanInfo.ok
              ? '留空或点「局域网中转」即可直接同 Wi-Fi 互传（密文仅在本地内存暂存 24 小时）；也支持自建 sync-relay.py 或 Cloudflare Worker。'
              : '密钥只写在同步码里，中转端只存密文。可用仓库内 server/sync-relay.py（自托管）或 workers/sync-worker.js（Cloudflare）。'
          }
          action={
            <div className="flex items-center gap-1.5">
              {lanInfo.ok && (
                <Button
                  size="xs"
                  icon={<Wifi className="h-3 w-3" />}
                  onClick={() => {
                    handleRelayChange(lanInfo.url);
                    setPingState({ ok: true, detail: '星语剧场 · 局域网同步中转，保留 1 天' });
                  }}
                >
                  局域网中转
                </Button>
              )}
              <Button
                size="xs"
                disabled={pinging || (!relayUrl.trim() && !lanInfo.ok)}
                onClick={() => {
                  setPinging(true);
                  void pingRelay(relayUrl).then((r) => {
                    setPingState(r);
                    setPinging(false);
                  });
                }}
              >
                {pinging ? '检测中…' : '测试连接'}
              </Button>
            </div>
          }
        >
          <Input
            type="url"
            value={relayUrl}
            onChange={(e) => {
              handleRelayChange(e.target.value);
              setPingState(null);
            }}
            placeholder={lanInfo.ok ? '留空则自动使用本机局域网同步中转' : 'https://your-sync-worker.workers.dev'}
          />
          {pingState && (
            <span
              className={`mt-1 block text-[11px] ${
                pingState.ok ? 'text-success-fg' : 'text-danger-fg'
              }`}
            >
              {pingState.ok ? `已连通：${pingState.detail}` : `连不上：${pingState.detail}`}
            </span>
          )}
        </Field>

        <SelfHostRelayGuide />

        {errorMsg && <Alert tone="danger">{errorMsg}</Alert>}
        {doneMsg && <Alert tone="success">{doneMsg}</Alert>}

        {/* 多端一次配对 · 独立槽位自动异步/准实时同步 */}
        <div className="space-y-2.5 rounded-xl border border-accent-line bg-accent-soft/25 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                <RefreshCw className={`h-3.5 w-3.5 text-accent ${autoRuntime.syncing ? 'animate-spin' : ''}`} />
                设备配对 · 自动同步（免每次粘贴）
              </div>
              <p className="mt-0.5 text-[11px] text-fg-subtle">
                一次配对后各写各的独立槽位：双方在线 12s 内准实时同步，离线时 7 天内异步接力，自动保留各自本机 API 与语音设置。
              </p>
            </div>
            {pair && (
              <Badge tone={pair.enabled ? 'success' : 'neutral'}>
                {pair.enabled ? `已配对 · ${pair.pairId}` : `已暂停 · ${pair.pairId}`}
              </Badge>
            )}
          </div>

          {!pair ? (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <Button
                  size="xs"
                  variant="primary"
                  onClick={() => {
                    startPairHost(includeImages);
                    void syncNow();
                  }}
                >
                  生成本组配对码
                </Button>
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <Input
                    value={pairInput}
                    onChange={(e) => setPairInput(e.target.value)}
                    placeholder="粘贴 SLP-XXXX.密钥 或配对链接…"
                    className="font-mono text-[11px]"
                  />
                  <Button
                    size="xs"
                    variant="accent-soft"
                    disabled={!pairInput.trim()}
                    onClick={() => {
                      try {
                        const rec = joinPair(pairInput, includeImages);
                        if (rec.relayUrl) setRelayUrl(rec.relayUrl);
                        setPairInput('');
                        setErrorMsg(null);
                        void syncNow();
                      } catch (e) {
                        setErrorMsg(e instanceof Error ? e.message : String(e));
                      }
                    }}
                  >
                    绑定
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-fg-muted">
                <span>
                  本机：{pair.deviceName} · 已发现对端 {autoRuntime.peerCount} 台
                  {pair.lastPullAt
                    ? ` · 最近同步 ${new Date(pair.lastPullAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
                    : ''}
                </span>
                <Switch
                  checked={pair.enabled}
                  onChange={(v) => setPairEnabled(v)}
                  label={pair.enabled ? '自动同步已开启' : '自动同步已暂停'}
                />
              </div>
              {autoRuntime.error && (
                <p className="text-[11px] text-danger-fg">{autoRuntime.error}</p>
              )}
              {autoRuntime.lastNotice && !autoRuntime.error && (
                <p className="text-[11px] text-success-fg">{autoRuntime.lastNotice}</p>
              )}
              <div className="flex flex-wrap gap-1.5">
                <Button
                  size="xs"
                  variant="primary"
                  disabled={autoRuntime.syncing}
                  icon={<RefreshCw className={`h-3 w-3 ${autoRuntime.syncing ? 'animate-spin' : ''}`} />}
                  onClick={() => void syncNow()}
                >
                  {autoRuntime.syncing ? '同步中…' : '立即同步'}
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  icon={pairCopied === 'code' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  onClick={async () => {
                    const code = `SLP-${pair.pairId}.${pair.keyStr}`;
                    const full =
                      pair.relayUrl && !isTauriOrigin(pair.relayUrl)
                        ? `${code}@${pair.relayUrl}`
                        : code;
                    if (await copyText(full)) {
                      setPairCopied('code');
                      setTimeout(() => setPairCopied(null), 1500);
                    }
                  }}
                >
                  {pairCopied === 'code' ? '已复制口令' : '复制配对口令'}
                </Button>
                {typeof window !== 'undefined' && !isTauriOrigin(window.location.origin) && (
                  <Button
                    size="xs"
                    variant="secondary"
                    icon={pairCopied === 'link' ? <Check className="h-3 w-3" /> : <Link2 className="h-3 w-3" />}
                    onClick={async () => {
                      const code = `SLP-${pair.pairId}.${pair.keyStr}`;
                      const effectiveRelay =
                        pair.relayUrl || relayUrl.trim() || `${window.location.origin}/sync-relay`;
                      const url = buildPairShareUrl(
                        window.location.origin,
                        window.location.pathname,
                        code,
                        effectiveRelay
                      );
                      if (await copyText(url)) {
                        setPairCopied('link');
                        setTimeout(() => setPairCopied(null), 1500);
                      }
                    }}
                  >
                    {pairCopied === 'link' ? '已复制链接' : '复制配对链接'}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  icon={<Unlink className="h-3 w-3" />}
                  onClick={unpair}
                >
                  解除配对
                </Button>
              </div>
            </div>
          )}
        </div>

        {mode === 'export' ? (
          <div className="space-y-3">
            <Switch
              checked={includeImages}
              onChange={setIncludeImages}
              label="包含剧情配图"
              description="关闭后仅同步设置、角色卡、世界书与文字剧情，体积大幅减小（推荐纯文字迁移时关闭）。"
            />

            <Switch
              checked={forceFull}
              onChange={setForceFull}
              label="强制全量同步"
              description="默认会在本机已有同步基准时只传变化的会话；勾选后忽略基准，重新上传整包（换设备排障时用）。"
            />

            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                size="sm"
                icon={
                  exporting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Cloud className="h-3.5 w-3.5" />
                  )
                }
                disabled={exporting}
                onClick={() => void handleCloudExport()}
              >
                生成云端加密短码
              </Button>
              <Button
                size="sm"
                icon={<FileArchive className="h-3.5 w-3.5" />}
                disabled={exporting}
                onClick={() => void handleOfflineExport()}
                title="不经过任何服务器，直接把数据压缩成一串长文本码"
              >
                生成离线压缩码
              </Button>
            </div>

            {exportedCode && (
              <div className="space-y-2 rounded-xl border border-line bg-surface p-3">
                <div className="flex items-center justify-between text-[11px] text-fg-muted">
                  <span className="inline-flex items-center gap-1 text-success-fg">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {exportedCode.startsWith('SL-')
                      ? usedLanUpload
                        ? '已加密暂存至局域网中转（24 小时有效）'
                        : '已端到端加密上传（7 天有效）'
                      : '已生成离线压缩码'}
                  </span>
                  {exportedSize !== null && <span>{formatBytes(exportedSize)}</span>}
                </div>
                {exportedKind && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {exportedKind === 'delta' ? (
                      <Badge tone="success">
                        增量同步 · 仅传 {exportedChanged} 个变更会话
                      </Badge>
                    ) : (
                      <Badge tone="neutral">全量同步</Badge>
                    )}
                    {exportedKind === 'delta' && (
                      <span className="text-[11px] text-fg-muted">
                        接收端会按会话 updatedAt 合并，未改动的存档与 API 设置不受影响
                      </span>
                    )}
                  </div>
                )}
                <Textarea
                  rows={exportedCode.length > 120 ? 4 : 2}
                  readOnly
                  value={exportedCode}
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
                    onClick={() => void copyWithFeedback(exportedCode, 'code')}
                  >
                    {copiedType === 'code' ? '已复制' : '复制同步码'}
                  </Button>
                  <Button
                    size="xs"
                    variant={exportedCode.length > 2900 && !exportedCode.startsWith('SL-') ? 'primary' : undefined}
                    icon={<Download className="h-3.5 w-3.5" />}
                    onClick={handleDownloadExportedCode}
                  >
                    {exportedCode.length > 2900 && !exportedCode.startsWith('SL-') ? '存为文件（推荐）' : '存为文件'}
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
                      onClick={() => void copyWithFeedback(shareUrl, 'link')}
                    >
                      {copiedType === 'link' ? '已复制链接' : '复制直达链接'}
                    </Button>
                  )}
                </div>
                {exportedCode.length > 2900 && !exportedCode.startsWith('SL-') && (
                  <p className="text-[11px] leading-relaxed text-fg-subtle">
                    提示：当前离线压缩码共 {exportedCode.length} 字符，已超出二维码物理容量上限（约 2900 字节），跨设备建议直接点「存为文件」发送文件或改用云端加密短码。
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="粘贴同步码 / 直达链接 / 离线压缩码">
              <Textarea
                rows={3}
                value={importInput}
                onChange={(e) => {
                  setImportInput(e.target.value);
                  setPreviewPayload(null);
                  setConfirmOverwrite(false);
                }}
                placeholder="支持 SL-XXXX.YYYY 短码、包含 #sync= 的链接、SL1:... 离线码或 JSON"
                className="font-mono text-xs"
              />
            </Field>

            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                size="sm"
                icon={
                  resolving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )
                }
                disabled={resolving || !importInput.trim()}
                onClick={() => void handleResolveImport()}
              >
                {resolving ? '正在拉取并解密…' : '解析并预览内容'}
              </Button>
              <Button
                size="sm"
                icon={<Upload className="h-3.5 w-3.5" />}
                onClick={() => syncFileInputRef.current?.click()}
              >
                从文件读取
              </Button>
              <input
                ref={syncFileInputRef}
                type="file"
                accept=".txt,.json,.starlore,text/plain,application/json"
                onChange={(e) => void handleImportSyncFile(e)}
                className="hidden"
              />
            </div>

            {deltaSummary && previewDelta && (
              <div className="space-y-3 rounded-xl border border-line-strong bg-surface p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-fg">这是一份增量同步包</span>
                  <Badge tone="success">增量 · {deltaSummary.sessions} 个变更会话</Badge>
                </div>

                <div className="grid grid-cols-4 gap-2 text-center text-[11px]">
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{deltaSummary.sessions}</div>
                    <div className="text-fg-muted">变更会话</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{deltaSummary.characters}</div>
                    <div className="text-fg-muted">角色卡</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{deltaSummary.worldbooks}</div>
                    <div className="text-fg-muted">世界书</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{deltaSummary.deleted}</div>
                    <div className="text-fg-muted">删除项</div>
                  </div>
                </div>

                <p className="text-[11px] leading-relaxed text-fg-muted">
                  增量包按会话 <code>updatedAt</code>{' '}
                  合并：本地未改动的存档、本机 API 与生图/语音设置保持原样；删除项只在对端确实删除且本地未再修改时生效。
                </p>

                <div className="flex justify-end gap-2 pt-1">
                  <Button size="sm" onClick={() => setPreviewPayload(null)}>
                    取消
                  </Button>
                  <Button size="sm" variant="primary" onClick={handleConfirmImport}>
                    合并增量
                  </Button>
                </div>
              </div>
            )}

            {summary && previewBundle && (
              <div className="space-y-3 rounded-xl border border-line-strong bg-surface p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-fg">将要导入的数据内容</span>
                  <Badge tone="neutral">
                    {summary.includesImages ? `含 ${summary.images} 张配图` : '不含配图'}
                  </Badge>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center text-[11px]">
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{summary.characters}</div>
                    <div className="text-fg-muted">角色卡</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{summary.worldbooks}</div>
                    <div className="text-fg-muted">世界书</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{summary.personas}</div>
                    <div className="text-fg-muted">面具</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{summary.sessions}</div>
                    <div className="text-fg-muted">剧情存档</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{summary.messages}</div>
                    <div className="text-fg-muted">对话消息</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{summary.summaries}</div>
                    <div className="text-fg-muted">长期记忆</div>
                  </div>
                </div>

                {summary.isLocalApi && (
                  <Alert tone="warn">
                    原设备使用的是本地模型地址（<code>{summary.apiBaseUrl}</code>
                    ）。如果当前是手机端或另一台设备，导入后请按需改为局域网 IP 或云端 API。
                  </Alert>
                )}

                <div className="space-y-2 border-t border-line pt-2.5">
                  <div className="text-xs font-medium text-fg">导入方式</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setImportMode('merge');
                        setConfirmOverwrite(false);
                      }}
                      className={`rounded-lg border px-2.5 py-2 text-left text-xs transition ${
                        importMode === 'merge'
                          ? 'border-accent bg-accent/10 text-fg'
                          : 'border-line text-fg-muted hover:border-line-strong'
                      }`}
                    >
                      <div className="font-medium">智能合并（默认推荐）</div>
                      <div className="mt-0.5 text-[11px] opacity-80">
                        按 ID 合并，有分歧的存档自动保留副本
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setImportMode('overwrite');
                        setConfirmOverwrite(false);
                      }}
                      className={`rounded-lg border px-2.5 py-2 text-left text-xs transition ${
                        importMode === 'overwrite'
                          ? 'border-danger bg-danger/10 text-fg'
                          : 'border-line text-fg-muted hover:border-line-strong'
                      }`}
                    >
                      <div className="font-medium">全量覆盖（新设备引继）</div>
                      <div className="mt-0.5 text-[11px] opacity-80">
                        用同步包完整替换本机设置、API 与剧情
                      </div>
                    </button>
                  </div>

                  {importMode === 'merge' ? (
                    <Switch
                      checked={keepLocalConfig}
                      onChange={setKeepLocalConfig}
                      label="保留本机 API 与生图/语音设置"
                      description="适合电脑用本地模型、手机用云端接口的多端日常同步。"
                    />
                  ) : (
                    <Alert tone="warn">
                      全量覆盖会替换本机所有剧情存档、API Key 与生图/语音配置，且无法自动撤销。如只想同步剧情，请改选「智能合并」。
                    </Alert>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <Button
                    size="sm"
                    onClick={() => {
                      setPreviewPayload(null);
                      setConfirmOverwrite(false);
                    }}
                  >
                    取消
                  </Button>
                  <Button
                    size="sm"
                    variant={importMode === 'overwrite' && confirmOverwrite ? 'danger' : 'primary'}
                    onClick={handleConfirmImport}
                  >
                    {importMode === 'overwrite'
                      ? confirmOverwrite
                        ? '再点一次确认覆盖本机数据'
                        : '确认全量覆盖'
                      : '确认智能合并'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};
