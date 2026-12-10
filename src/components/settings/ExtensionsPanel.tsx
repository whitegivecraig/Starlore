import React, { useRef, useState } from 'react';
import { Download, Loader2, Puzzle, ShieldCheck, Sparkles, Trash2, Upload, Wand2 } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import type { StarloreExtension } from '../../types/index.ts';
import { generateExtensionFromContext } from '../../utils/extensionGenerator.ts';
import {
  BUILTIN_SAMPLE_EXTENSIONS,
  exportExtensionJson,
  parseExtensionJson,
  PERMISSION_LABELS,
} from '../../utils/extensionRegistry.ts';
import { SandboxFrame } from '../SandboxFrame.tsx';
import { Alert, Badge, Button, EmptyState, IconButton, Input, Switch, Textarea } from '../ui/index.ts';

const EXTENSION_PRESETS = [
  'TRPG 状态卡：显示 HP/SAN/金币 与常用 1d20/1d100 检定快捷按钮',
  '好感度与情绪仪表盘：展示当前好感度进度条与近期关系变化',
  '线索与道具背包：可记录/消耗随身物品并点击触发使用旁白',
];

export const ExtensionsPanel: React.FC = () => {
  const {
    extensions = [],
    apiConfig,
    activeCharacter,
    activeWorldbook,
    activeSession,
    upsertExtension,
    toggleExtension,
    deleteExtension,
  } = useAppStore();
  const [rawJson, setRawJson] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aiRequirement, setAiRequirement] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiDraft, setAiDraft] = useState<StarloreExtension | null>(null);
  const [refineNote, setRefineNote] = useState('');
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

  const handleGenerateAi = async (isRefine = false) => {
    const req = isRefine ? refineNote.trim() : aiRequirement.trim();
    if (!req) return;
    setError(null);
    setNotice(null);
    setAiGenerating(true);
    try {
      const generated = await generateExtensionFromContext({
        apiConfig,
        requirement: req,
        character: activeCharacter,
        worldbook: activeWorldbook,
        variables: activeSession.variables,
        currentExtension: isRefine ? aiDraft : null,
      });
      setAiDraft(generated);
      if (isRefine) setRefineNote('');
      setNotice(`已生成扩展预览「${generated.name}」，请确认权限与效果后安装。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 生成扩展失败');
    } finally {
      setAiGenerating(false);
    }
  };

  const handleInstallDraft = () => {
    if (!aiDraft) return;
    upsertExtension({ ...aiDraft, enabled: true, updatedAt: Date.now() });
    setNotice(`已安装并启用扩展「${aiDraft.name}」`);
    setAiDraft(null);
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

      {/* AI 一键生成专属扩展 */}
      <div className="space-y-2.5 rounded-xl border border-accent-line/60 bg-accent-soft/25 p-3">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-fg">
            <Wand2 className="h-3.5 w-3.5 text-accent" />
            AI 一键生成专属扩展面板
          </div>
          <span className="text-[10px] text-fg-subtle">
            自动读取当前角色、世界观与 MVU 变量（优先走 Sidecar 旁路模型）
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {EXTENSION_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setAiRequirement(preset)}
              className="rounded-full border border-line bg-surface/80 px-2.5 py-0.5 text-[10px] text-fg-muted hover:bg-hover cursor-pointer"
            >
              {preset.split('：')[0]}
            </button>
          ))}
        </div>

        <Textarea
          rows={2}
          value={aiRequirement}
          onChange={(e) => setAiRequirement(e.target.value)}
          placeholder="描述你想要的面板功能，例如：做一个克苏鲁跑团状态卡，显示 HP/SAN/MP 和随身物品，带一键检定按钮"
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={aiGenerating || !aiRequirement.trim()}
            onClick={() => void handleGenerateAi(false)}
          >
            {aiGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
            {aiGenerating ? '生成中…' : '生成并预览'}
          </Button>
        </div>

        {aiDraft && (
          <div className="space-y-2.5 rounded-xl border border-line bg-surface p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-fg">{aiDraft.name}</div>
                {aiDraft.description && (
                  <div className="text-[11px] text-fg-muted">{aiDraft.description}</div>
                )}
              </div>
              <div className="flex flex-wrap gap-1">
                {aiDraft.permissions.map((perm) => (
                  <Badge
                    key={perm}
                    tone={perm === 'vars:write' || perm === 'directive:send' ? 'warn' : 'info'}
                  >
                    {PERMISSION_LABELS[perm].label}
                  </Badge>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-line/80 bg-inset/40 p-2">
              <div className="mb-1 text-[10px] text-fg-subtle">沙盒实时预览</div>
              <SandboxFrame
                html={aiDraft.html}
                title={aiDraft.name}
                permissions={aiDraft.permissions}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={refineNote}
                onChange={(e) => setRefineNote(e.target.value)}
                placeholder="一句话微调（如：把血条改成红色进度条，加一个休息回血按钮）"
                className="flex-1 min-w-[180px]"
              />
              <Button
                size="xs"
                disabled={aiGenerating || !refineNote.trim()}
                onClick={() => void handleGenerateAi(true)}
              >
                微调重生成
              </Button>
              <Button size="xs" variant="primary" onClick={handleInstallDraft}>
                安装并启用
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setAiDraft(null)}>
                丢弃
              </Button>
            </div>
          </div>
        )}
      </div>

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
