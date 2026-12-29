import React, { useRef, useState } from 'react';
import {
  Copy,
  Download,
  Eye,
  EyeOff,
  Loader2,
  Puzzle,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import type { ExtensionPermission, StarloreExtension } from '../../types/index.ts';
import { generateExtensionFromContext } from '../../utils/extensionGenerator.ts';
import { downloadTextFile } from '../../utils/fileDownload.ts';
import {
  describePermissionV2,
  EXTENSION_MOUNT_SLOT_LABELS,
  getExtensionSlots,
} from '../../utils/extensionManifestV2.ts';
import {
  ALL_EXTENSION_PERMISSIONS,
  BUILTIN_SAMPLE_EXTENSIONS,
  diffExtensionPermissions,
  exportExtensionJson,
  normalizeExtensionManifest,
  parseExtensionInput,
  STARTER_EXTENSION_TEMPLATE,
  type ExtensionPermissionDiff,
} from '../../utils/extensionRegistry.ts';
import { SandboxFrame } from '../SandboxFrame.tsx';
import { Alert, Badge, Button, EmptyState, IconButton, Input, Modal, Switch, Textarea } from '../ui/index.ts';
import { MobileDesktopHandoffBar } from './MobileDesktopHandoffBar.tsx';

const EXTENSION_PRESETS = [
  'TRPG 状态卡：显示 HP/SAN/金币 与常用 1d20/1d100 检定快捷按钮',
  '好感度与情绪仪表盘：展示当前好感度进度条与近期关系变化',
  '线索与道具背包：可记录/消耗随身物品并点击触发使用旁白',
];

export const ExtensionsPanel: React.FC = () => {
  const {
    extensions = [], apiConfig, activeCharacter, activeWorldbook, activeSession,
    upsertExtension, toggleExtension, deleteExtension,
  } = useAppStore();
  const [rawJson, setRawJson] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aiRequirement, setAiRequirement] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiDraft, setAiDraft] = useState<StarloreExtension | null>(null);
  const [refineNote, setRefineNote] = useState('');
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [upgradeQueue, setUpgradeQueue] = useState<
    Array<{ ext: StarloreExtension; diff: ExtensionPermissionDiff }>
  >([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const installWithDiffCheck = (ext: StarloreExtension): boolean => {
    const existing = extensions.find((e) => e.id === ext.id);
    if (existing) {
      const prevNorm = normalizeExtensionManifest(existing as unknown as Record<string, unknown>);
      const nextNorm = normalizeExtensionManifest(ext as unknown as Record<string, unknown>);
      const diff = diffExtensionPermissions(prevNorm.permissions, nextNorm.permissions);
      if (diff.escalated) {
        setUpgradeQueue((q) => [...q, { ext, diff }]);
        return false;
      }
    }
    upsertExtension(ext);
    return true;
  };

  const pendingUpgrade = upgradeQueue[0] ?? null;
  const confirmUpgrade = () => {
    if (!pendingUpgrade) return;
    upsertExtension(pendingUpgrade.ext);
    setNotice(`已确认授权并升级扩展「${pendingUpgrade.ext.name}」`);
    setUpgradeQueue((q) => q.slice(1));
  };

  const handleImportFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setError(null);
    setNotice(null);
    const installedNames: string[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        const ext = parseExtensionInput(await file.text(), file.name);
        if (installWithDiffCheck(ext)) installedNames.push(ext.name);
      } catch (err) {
        failed.push(`${file.name}: ${err instanceof Error ? err.message : '导入失败'}`);
      }
    }
    if (installedNames.length > 0) setNotice(`已安装 ${installedNames.length} 个扩展：${installedNames.join('、')}`);
    if (failed.length > 0) setError(failed.join('；'));
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    await handleImportFiles(files);
  };

  const handleInstallRaw = () => {
    const text = rawJson.trim();
    if (!text) return;
    setError(null);
    setNotice(null);
    try {
      const ext = parseExtensionInput(text);
      if (installWithDiffCheck(ext)) setNotice(`已安装扩展「${ext.name}」`);
      setRawJson('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '解析扩展内容失败');
    }
  };

  const togglePermission = (ext: StarloreExtension, perm: ExtensionPermission) => {
    const next = ext.permissions.includes(perm)
      ? ext.permissions.filter((p) => p !== perm)
      : [...ext.permissions, perm];
    upsertExtension({ ...ext, permissions: next, updatedAt: Date.now() });
  };

  const handleCopyStarter = async () => {
    try {
      await navigator.clipboard.writeText(STARTER_EXTENSION_TEMPLATE);
      setNotice('已复制最小 HTML 扩展模板到剪贴板');
    } catch {
      setRawJson(STARTER_EXTENSION_TEMPLATE);
      setNotice('已把最小 HTML 扩展模板填入下方快速安装框');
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
    downloadTextFile(exportExtensionJson(ext), `${ext.id || 'extension'}.json`, 'application/json;charset=utf-8');
  };

  return (
    <div className="space-y-3">
      <MobileDesktopHandoffBar />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 text-xs leading-relaxed text-fg-muted">
          在「本场档案」侧栏挂载自定义 HTML/JS 扩展面板（如行囊、属性表、地图）；所有扩展均在无同源权限的沙盒中运行。
        </p>
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          <input
            ref={fileInputRef} type="file" multiple
            accept=".json,.html,.htm,application/json,text/html"
            aria-label="导入扩展 JSON 或 HTML"
            onChange={(e) => void handleImportFile(e)} className="hidden"
          />
          <Button size="sm" icon={<Sparkles className="h-3.5 w-3.5" />} onClick={handleInstallSample} title="安装内置 MIT 原创示范扩展（随身行囊）">
            安装示范扩展
          </Button>
          <Button size="sm" variant="primary" icon={<Upload className="h-3.5 w-3.5" />} onClick={() => fileInputRef.current?.click()}>
            导入 JSON / HTML
          </Button>
        </div>
      </div>

      <Alert tone="info" icon={<ShieldCheck className="h-4 w-4" />}>
        沙盒隔离保护：扩展仅授予 <code>allow-scripts</code>，无法访问 API Key、本地存储或主站 DOM，且仅可使用其声明的权限。
      </Alert>

      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files?.length) {
            void handleImportFiles(e.dataTransfer.files);
          }
        }}
        className="rounded-xl border border-dashed border-line bg-inset/40 px-3 py-2 text-center text-[11px] text-fg-muted transition-colors hover:border-accent-line"
      >
        把现成 <code>.json</code> / <code>.html</code> 扩展文件拖到这里即可批量安装（支持多选）
      </div>

      {/* AI 一键生成专属扩展 */}
      <div className="space-y-2.5 rounded-xl border border-accent-line/60 bg-accent-soft/25 p-3">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-fg">
            <Wand2 className="h-3.5 w-3.5 text-accent" />
            AI 一键生成专属扩展面板
          </div>
          <span className="text-[11px] text-fg-subtle">
            自动读取当前角色、世界观与 MVU 变量（优先走 Sidecar 旁路模型）
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {EXTENSION_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setAiRequirement(preset)}
              className="rounded-full border border-line bg-surface/80 px-2.5 py-0.5 text-[11px] text-fg-muted hover:bg-hover cursor-pointer"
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
                {aiDraft.permissions.map((perm) => {
                  const meta = describePermissionV2(perm);
                  return (
                    <Badge key={perm} tone={meta.sensitive ? 'warn' : 'info'}>
                      {meta.label}
                    </Badge>
                  );
                })}
              </div>
            </div>

            <div className="rounded-lg border border-line/80 bg-inset/40 p-2">
              <div className="mb-1 text-[11px] text-fg-subtle">沙盒实时预览</div>
              <SandboxFrame
                html={aiDraft.html}
                title={aiDraft.name}
                permissions={aiDraft.permissions}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Input value={refineNote} onChange={(e) => setRefineNote(e.target.value)} placeholder="一句话微调（如：把血条改成红色进度条，加一个休息回血按钮）" className="flex-1 min-w-[180px]" />
              <Button size="xs" disabled={aiGenerating || !refineNote.trim()} onClick={() => void handleGenerateAi(true)}>微调重生成</Button>
              <Button size="xs" variant="primary" onClick={handleInstallDraft}>安装并启用</Button>
              <Button size="xs" variant="ghost" onClick={() => setAiDraft(null)}>丢弃</Button>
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
                    {getExtensionSlots(ext).map((s) => (
                      <Badge key={s} tone="info">{EXTENSION_MOUNT_SLOT_LABELS[s]}</Badge>
                    ))}
                    {ext.author && <span className="text-[11px] text-fg-subtle">{ext.author}</span>}
                  </div>
                  {ext.description && (
                    <p className="mt-0.5 text-xs text-fg-muted">{ext.description}</p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch checked={ext.enabled} onChange={(checked) => toggleExtension(ext.id, checked)} label="" />
                  <IconButton label={previewId === ext.id ? '收起实时预览' : '在当前页实时预览'} onClick={() => setPreviewId((cur) => (cur === ext.id ? null : ext.id))}>
                    {previewId === ext.id ? <EyeOff className="h-4 w-4 text-accent" /> : <Eye className="h-4 w-4" />}
                  </IconButton>
                  <IconButton label="导出扩展 JSON" onClick={() => handleExport(ext)}><Download className="h-4 w-4" /></IconButton>
                  <IconButton label="删除扩展" onClick={() => deleteExtension(ext.id)}><Trash2 className="h-4 w-4" /></IconButton>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-fg-subtle">权限（点击切换）：</span>
                {ALL_EXTENSION_PERMISSIONS.map((perm) => {
                  const granted = ext.permissions.includes(perm);
                  const meta = describePermissionV2(perm);
                  return (
                    <button
                      key={perm} type="button" onClick={() => togglePermission(ext, perm)}
                      title={`${meta.label}：${meta.desc}（点击${granted ? '收回' : '授予'}）`}
                      className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                        granted
                          ? meta.sensitive ? 'border-warn-line bg-warn-soft text-warn-fg font-medium' : 'border-info-line bg-info-soft text-info-fg font-medium'
                          : 'border-line bg-inset/50 text-fg-subtle line-through opacity-75 hover:opacity-100'
                      }`}
                    >
                      {meta.label}
                    </button>
                  );
                })}
              </div>

              {previewId === ext.id && (
                <div className="rounded-lg border border-line bg-inset/40 p-2">
                  <div className="mb-1 text-[11px] text-fg-subtle">
                    沙盒实时预览（旁白指令在「本场档案」中可触发真实发送）
                  </div>
                  <SandboxFrame
                    extId={ext.id}
                    html={ext.html}
                    title={ext.name}
                    permissions={ext.permissions}
                    onSendDirective={(text) =>
                      setNotice(`预览捕获到旁白指令：「${text}」（已在当前沙盒放行，实际对话请在「本场档案」中点击）`)
                    }
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <details className="rounded-xl border border-line bg-inset/50 px-3 py-2">
        <summary className="cursor-pointer text-[11px] text-fg-muted">
          粘贴扩展 JSON / HTML 代码快速安装
        </summary>
        <div className="mt-2 space-y-2">
          <Textarea
            rows={4}
            value={rawJson}
            onChange={(e) => setRawJson(e.target.value)}
            placeholder={'支持两种格式：\n1) JSON：{"name":"我的扩展","permissions":["vars:read"],"html":"<div>Hello</div>"}\n2) 单文件 HTML：<title>我的面板</title><div>...</div>'}
          />
          <div className="flex justify-end">
            <Button size="xs" variant="primary" onClick={handleInstallRaw} disabled={!rawJson.trim()}>
              安装扩展
            </Button>
          </div>
        </div>
      </details>

      <details className="rounded-xl border border-line bg-inset/50 px-3 py-2">
        <summary className="cursor-pointer text-[11px] text-fg-muted">
          插件 SDK 与适配说明（window.Starlore / 兼容垫片）
        </summary>
        <div className="mt-2 space-y-2 text-[11px] leading-relaxed text-fg-muted">
          <p>
            支持导入单文件 <code>.html</code>、Starlore 标准 JSON，或拆分字段 JSON（
            <code>name/display_name + template/style/script</code>）。
          </p>
          <ul className="list-disc space-y-1 pl-4 text-[11px]">
            <li>
              变量读写：<code>Starlore.getVars()</code> / <code>Starlore.setVar(k, v)</code> /{' '}
              <code>Starlore.updateVars(patch)</code> / <code>Starlore.onVarsChange(fn)</code>
            </li>
            <li>
              会话与主题：<code>Starlore.getSessionInfo(fn?)</code>（支持回调与 Promise，含好感度{' '}
              <code>affection</code> 与 <code>mood</code>）、<code>Starlore.getTheme()</code> /{' '}
              <code>onThemeChange(fn)</code>
            </li>
            <li>
              旁白指令与兼容垫片：<code>Starlore.sendDirective(text)</code>（同时提供{' '}
              <code>triggerSlash</code>、<code>getVariables</code>、<code>setVariable</code> 兼容别名，受权限白名单管控）
            </li>
          </ul>
          <div className="flex justify-end">
            <Button size="xs" icon={<Copy className="h-3 w-3" />} onClick={() => void handleCopyStarter()}>
              复制最小 HTML 模板
            </Button>
          </div>
        </div>
      </details>

      {pendingUpgrade && (
        <Modal
          open z={70} onClose={() => setUpgradeQueue((q) => q.slice(1))}
          title={`权限升级确认：${pendingUpgrade.ext.name}`} maxWidthClass="max-w-md"
          footer={
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setUpgradeQueue((q) => q.slice(1))}>取消升级</Button>
              <Button size="sm" variant="primary" onClick={confirmUpgrade}>确认升级并授权</Button>
            </div>
          }
        >
          <div className="space-y-2 text-xs text-fg-muted">
            <p className="text-fg">新版本（v{pendingUpgrade.ext.version}）请求以下新增敏感权限，请确认是否信任：</p>
            <ul className="space-y-1">
              {pendingUpgrade.diff.addedSensitive.map((p) => {
                const m = describePermissionV2(p);
                return <li key={p} className="rounded border border-warn-line bg-warn-soft px-2 py-1 text-warn-fg"><strong>{m.label}</strong>（{p}）— {m.desc}</li>;
              })}
            </ul>
          </div>
        </Modal>
      )}
    </div>
  );
};
