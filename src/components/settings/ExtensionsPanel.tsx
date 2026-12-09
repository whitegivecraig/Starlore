import React, { useRef, useState } from 'react';
import { Download, Puzzle, ShieldCheck, Sparkles, Trash2, Upload } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { StarloreExtension } from '../../types';
import {
  BUILTIN_SAMPLE_EXTENSIONS,
  exportExtensionJson,
  parseExtensionJson,
  PERMISSION_LABELS,
} from '../../utils/extensionRegistry';
import { Alert, Badge, Button, EmptyState, IconButton, Switch, Textarea } from '../ui';

export const ExtensionsPanel: React.FC = () => {
  const { extensions = [], upsertExtension, toggleExtension, deleteExtension } = useAppStore();
  const [rawJson, setRawJson] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const ext = parseExtensionJson(await file.text());
      upsertExtension(ext);
      setNotice(`已安装扩展「${ext.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入扩展失败');
    }
  };

  const handleInstallRaw = () => {
    const text = rawJson.trim();
    if (!text) return;
    setError(null);
    setNotice(null);
    try {
      const ext = parseExtensionJson(text);
      upsertExtension(ext);
      setRawJson('');
      setNotice(`已安装扩展「${ext.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '解析扩展 JSON 失败');
    }
  };

  const handleInstallSample = () => {
    setError(null);
    const sample = BUILTIN_SAMPLE_EXTENSIONS[0];
    if (!sample) return;
    upsertExtension({ ...sample, enabled: true, updatedAt: Date.now() });
    setNotice(`已安装并启用示范扩展「${sample.name}」`);
  };

  const handleExport = (ext: StarloreExtension) => {
    const blob = new Blob([exportExtensionJson(ext)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ext.id || 'extension'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 text-xs leading-relaxed text-fg-muted">
          在「本场档案」侧栏挂载自定义 HTML/JS 扩展面板（如行囊、属性表、地图）；所有扩展均在无同源权限的沙盒中运行。
        </p>
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            aria-label="导入扩展 JSON"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
          <Button
            size="sm"
            icon={<Sparkles className="h-3.5 w-3.5" />}
            onClick={handleInstallSample}
            title="安装内置 MIT 原创示范扩展（随身行囊）"
          >
            安装示范扩展
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Upload className="h-3.5 w-3.5" />}
            onClick={() => fileInputRef.current?.click()}
          >
            导入 JSON
          </Button>
        </div>
      </div>

      <Alert tone="info" icon={<ShieldCheck className="h-4 w-4" />}>
        沙盒隔离保护：扩展仅授予 <code>allow-scripts</code>，无法访问 API Key、本地存储或主站 DOM，且仅可使用其声明的权限。
      </Alert>

      {notice && <Alert tone="success">{notice}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}

      {extensions.length === 0 ? (
        <EmptyState
          icon={<Puzzle className="h-5 w-5" />}
          title="尚未安装侧栏扩展"
          hint="点击上方「安装示范扩展」体验随身行囊面板，或导入自制扩展 JSON。"
        />
      ) : (
        <div className="space-y-2.5">
          {extensions.map((ext) => (
            <div
              key={ext.id}
              className="space-y-2 rounded-xl border border-line bg-raised p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-fg">{ext.name}</span>
                    <Badge tone="neutral">v{ext.version}</Badge>
                    {ext.author && <span className="text-[11px] text-fg-subtle">{ext.author}</span>}
                  </div>
                  {ext.description && (
                    <p className="mt-0.5 text-xs text-fg-muted">{ext.description}</p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    checked={ext.enabled}
                    onChange={(checked) => toggleExtension(ext.id, checked)}
                    label=""
                  />
                  <IconButton label="导出扩展 JSON" onClick={() => handleExport(ext)}>
                    <Download className="h-4 w-4" />
                  </IconButton>
                  <IconButton label="删除扩展" onClick={() => deleteExtension(ext.id)}>
                    <Trash2 className="h-4 w-4" />
                  </IconButton>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[10px] text-fg-subtle">声明权限：</span>
                {ext.permissions.map((perm) => (
                  <Badge
                    key={perm}
                    tone={perm === 'directive:send' || perm === 'vars:write' ? 'warn' : 'info'}
                  >
                    {PERMISSION_LABELS[perm]?.label ?? perm}
                  </Badge>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <details className="rounded-xl border border-line bg-inset/50 px-3 py-2">
        <summary className="cursor-pointer text-[11px] text-fg-muted">
          粘贴扩展 JSON 快速安装
        </summary>
        <div className="mt-2 space-y-2">
          <Textarea
            rows={4}
            value={rawJson}
            onChange={(e) => setRawJson(e.target.value)}
            placeholder='{"name":"我的扩展","permissions":["vars:read"],"html":"<div>Hello</div>"}'
          />
          <div className="flex justify-end">
            <Button size="xs" variant="primary" onClick={handleInstallRaw} disabled={!rawJson.trim()}>
              安装扩展
            </Button>
          </div>
        </div>
      </details>
    </div>
  );
};
