import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  FileArchive,
  Loader2,
  Package,
  Upload,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import type { TrpgRulePreset } from '../../types/index.ts';
import {
  buildStarlorePack,
  parseStarlorePack,
  summarizeStarlorePack,
  type ParsedStarlorePack,
  type StarlorePackSummary,
} from '../../utils/starlorePack.ts';
import { normalizePlotPlan } from '../../utils/plotPlan.ts';
import { applyUiSkin, readStoredUiSkin, type UiSkinId } from '../../utils/uiSkins.ts';
import { Alert, Badge, Button, Field, Input, Modal, Switch, Textarea } from '../ui/index.ts';

export type ModulePackMode = 'export' | 'import';

interface ModulePackModalProps {
  open: boolean;
  initialMode?: ModulePackMode;
  onClose: () => void;
}

interface ToggleRowProps {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: () => void;
}

const ToggleRow: React.FC<ToggleRowProps> = ({ label, hint, checked, onChange }) => (
  <button
    type="button"
    onClick={onChange}
    className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
      checked ? 'border-accent bg-accent/10 text-fg' : 'border-line text-fg-muted hover:border-line-strong'
    }`}
  >
    <span className="min-w-0">
      <span className="block truncate">{label}</span>
      {hint && <span className="block truncate text-[10px] opacity-70">{hint}</span>}
    </span>
    <span
      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
        checked ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong'
      }`}
    >
      {checked && <Check className="h-3 w-3" />}
    </span>
  </button>
);

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const ModulePackModal: React.FC<ModulePackModalProps> = ({
  open,
  initialMode = 'export',
  onClose,
}) => {
  const {
    characters,
    worldbooks,
    textRules,
    extensions,
    apiConfig,
    activeSession,
    activeSessionId,
    importCharacters,
    importWorldbooks,
    setTextRules,
    upsertExtension,
    updateApiConfig,
    updateSessionMeta,
  } = useAppStore();

  const [mode, setMode] = useState<ModulePackMode>(initialMode);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  // 导出选择
  const [pickCharacters, setPickCharacters] = useState<Record<string, boolean>>({});
  const [pickWorldbooks, setPickWorldbooks] = useState<Record<string, boolean>>({});
  const [pickRules, setPickRules] = useState<Record<string, boolean>>({});
  const [pickExtensions, setPickExtensions] = useState<Record<string, boolean>>({});
  const [includeSkin, setIncludeSkin] = useState(false);
  const [includeTrpg, setIncludeTrpg] = useState(false);
  const [includePrompt, setIncludePrompt] = useState(false);
  const [packName, setPackName] = useState('');
  const [mediaStats, setMediaStats] = useState<{ refs: number; unique: number } | null>(null);

  // 导入预览
  const [importText, setImportText] = useState('');
  const [preview, setPreview] = useState<{
    parsed: ParsedStarlorePack;
    summary: StarlorePackSummary;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const selectedCharacterCount = useMemo(
    () => characters.filter((c) => pickCharacters[c.id]).length,
    [characters, pickCharacters]
  );

  const resetFeedback = () => {
    setErrorMsg(null);
    setDoneMsg(null);
  };

  const extensionList = useMemo(() => extensions ?? [], [extensions]);
  const currentSkin = useMemo(() => readStoredUiSkin(), []);

  const handleBuildAndDownload = async () => {
    resetFeedback();
    const picked = characters.filter((c) => pickCharacters[c.id]);
    if (picked.length === 0) {
      setErrorMsg('请至少选择一个角色卡');
      return;
    }
    setBusy(true);
    try {
      const { pack, mediaRefsCount, uniqueMediaCount } = await buildStarlorePack({
        name: packName.trim() || picked[0]?.name || '星语模组包',
        characters: picked,
        worldbooks: worldbooks.filter((w) => pickWorldbooks[w.id]),
        textRules: textRules.filter((r) => pickRules[r.id]),
        extensions: extensionList.filter((e) => pickExtensions[e.id]),
        ...(includeTrpg && activeSession?.plot?.trpgPreset && activeSession.plot.trpgPreset !== 'none'
          ? { trpgPreset: activeSession.plot.trpgPreset as TrpgRulePreset }
          : {}),
        ...(includeSkin ? { uiSkinId: currentSkin } : {}),
        ...(includePrompt && apiConfig.promptPreset
          ? { promptBlocks: apiConfig.promptPreset, promptPresetName: '当前提示词预设' }
          : {}),
      });
      downloadText(`${pack.name.replace(/[\\/:*?"<>|]/g, '_')}.starlorepack`, JSON.stringify(pack, null, 2));
      setMediaStats({ refs: mediaRefsCount, unique: uniqueMediaCount });
      setDoneMsg(
        `已导出「${pack.name}」：${picked.length} 个角色、${pack.worldbooks.length} 本世界书${
          uniqueMediaCount > 0 ? `，媒体 ${mediaRefsCount} 处引用去重为 ${uniqueMediaCount} 份` : ''
        }。`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导出模组包失败');
    } finally {
      setBusy(false);
    }
  };

  const handleReadFile = async (file: File) => {
    resetFeedback();
    setPreview(null);
    try {
      const text = await file.text();
      setImportText(text);
      inspect(text);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '读取文件失败');
    }
  };

  const inspect = (raw: string) => {
    resetFeedback();
    setPreview(null);
    if (!raw.trim()) {
      setErrorMsg('请先选择 .starlorepack 文件或粘贴内容');
      return;
    }
    const parsed = parseStarlorePack(raw);
    if (!parsed) {
      setErrorMsg('不是有效的 .starlorepack 模组包（缺少 starlorepack 格式标识或角色数据）');
      return;
    }
    setPreview({ parsed, summary: summarizeStarlorePack(parsed) });
  };

  const handleApplyImport = () => {
    if (!preview) return;
    const { pack } = preview.parsed;
    resetFeedback();
    try {
      const charResult = importCharacters(pack.characters);
      const wbResult = importWorldbooks(pack.worldbooks);

      if (pack.textRules.length > 0) {
        const existing = new Set(textRules.map((r) => r.id));
        const merged = [...textRules, ...pack.textRules.filter((r) => !existing.has(r.id))];
        setTextRules(merged);
      }
      for (const ext of pack.extensions) upsertExtension(ext);

      if (pack.promptBlocks && pack.promptBlocks.length > 0) {
        updateApiConfig({ promptPreset: pack.promptBlocks });
      }
      if (pack.uiSkinId) {
        applyUiSkin(pack.uiSkinId as UiSkinId);
      }
      if (pack.trpgPreset && activeSessionId) {
        const plot = normalizePlotPlan({
          ...(activeSession?.plot ?? {}),
          trpgPreset: pack.trpgPreset as TrpgRulePreset,
          enabled: true,
        });
        updateSessionMeta(activeSessionId, { plot });
      }

      const extras: string[] = [];
      if (pack.uiSkinId) extras.push(`皮肤 ${pack.uiSkinId}`);
      if (pack.trpgPreset) extras.push(`TRPG 规则 ${pack.trpgPreset}`);
      if (pack.promptBlocks?.length) extras.push('提示词预设');

      setDoneMsg(
        `已应用模组包「${pack.name}」：新增角色 ${charResult.added} 个、世界书 ${wbResult.added} 本${
          extras.length ? `，同时应用了 ${extras.join('、')}` : ''
        }。`
      );
      setPreview(null);
      setImportText('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '应用模组包失败');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="模组包（.starlorepack）"
      subtitle="把角色、世界书、规则、扩展与皮肤打包成一个文件；导入前先看清单再决定是否应用"
      icon={<Package className="h-4 w-4 text-accent" />}
      maxWidthClass="max-w-lg"
      z={60}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-hover p-1">
          <button
            type="button"
            onClick={() => {
              setMode('export');
              resetFeedback();
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
              mode === 'export' ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            导出完整模组包
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('import');
              resetFeedback();
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
              mode === 'import' ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            导入模组包
          </button>
        </div>

        {errorMsg && <Alert tone="danger">{errorMsg}</Alert>}
        {doneMsg && <Alert tone="success">{doneMsg}</Alert>}

        {mode === 'export' ? (
          <div className="space-y-3">
            <Field label="模组包名称">
              <Input
                value={packName}
                onChange={(e) => setPackName(e.target.value)}
                placeholder={characters[0]?.name ? `${characters[0].name} 模组包` : '星语模组包'}
              />
            </Field>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-fg">角色卡</span>
                <span className="text-[10px] text-fg-muted">已选 {selectedCharacterCount} 个</span>
              </div>
              <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
                {characters.map((c) => (
                  <ToggleRow
                    key={c.id}
                    label={c.name}
                    hint={c.tagline}
                    checked={!!pickCharacters[c.id]}
                    onChange={() =>
                      setPickCharacters((prev) => ({ ...prev, [c.id]: !prev[c.id] }))
                    }
                  />
                ))}
              </div>
            </div>

            {worldbooks.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-fg">世界书</span>
                <div className="max-h-28 space-y-1 overflow-y-auto pr-0.5">
                  {worldbooks.map((w) => (
                    <ToggleRow
                      key={w.id}
                      label={w.name}
                      hint={`${w.entries.length} 条设定`}
                      checked={!!pickWorldbooks[w.id]}
                      onChange={() =>
                        setPickWorldbooks((prev) => ({ ...prev, [w.id]: !prev[w.id] }))
                      }
                    />
                  ))}
                </div>
              </div>
            )}

            {textRules.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-fg">正文替换规则</span>
                <div className="max-h-24 space-y-1 overflow-y-auto pr-0.5">
                  {textRules.map((r) => (
                    <ToggleRow
                      key={r.id}
                      label={r.name}
                      checked={!!pickRules[r.id]}
                      onChange={() => setPickRules((prev) => ({ ...prev, [r.id]: !prev[r.id] }))}
                    />
                  ))}
                </div>
              </div>
            )}

            {extensionList.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-fg">沙盒扩展</span>
                <div className="max-h-24 space-y-1 overflow-y-auto pr-0.5">
                  {extensionList.map((e) => (
                    <ToggleRow
                      key={e.id}
                      label={e.name}
                      checked={!!pickExtensions[e.id]}
                      onChange={() =>
                        setPickExtensions((prev) => ({ ...prev, [e.id]: !prev[e.id] }))
                      }
                    />
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5 border-t border-line pt-2">
              <Switch
                checked={includeSkin}
                onChange={setIncludeSkin}
                label="附带当前 UI 皮肤"
                description="导入端可选一键还原同一套配色与排版。"
              />
              <Switch
                checked={includePrompt}
                onChange={setIncludePrompt}
                label="附带当前提示词预设"
                description="把提示块顺序与内容一并带过去，换设备不用重新调。"
              />
              <Switch
                checked={includeTrpg}
                onChange={setIncludeTrpg}
                label="附带 TRPG 规则预设"
                description="仅记录规则集标识（D&D 5e / CoC 7e），不含剧情与角色数据。"
              />
            </div>

            <Button
              variant="primary"
              size="sm"
              icon={busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileArchive className="h-3.5 w-3.5" />}
              disabled={busy}
              onClick={() => void handleBuildAndDownload()}
            >
              {busy ? '正在打包…' : '打包并下载 .starlorepack'}
            </Button>

            {mediaStats && mediaStats.unique > 0 && (
              <p className="text-[10px] text-fg-muted">
                媒体去重：{mediaStats.refs} 处引用 → {mediaStats.unique} 份唯一资源
                {mediaStats.refs > mediaStats.unique
                  ? `，省下 ${mediaStats.refs - mediaStats.unique} 次重复传输`
                  : ''}
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                icon={<Upload className="h-3.5 w-3.5" />}
                onClick={() => fileRef.current?.click()}
              >
                选择 .starlorepack 文件
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept=".starlorepack,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleReadFile(file);
                  e.target.value = '';
                }}
              />
            </div>

            <Field label="或直接粘贴模组包内容">
              <Textarea
                rows={4}
                value={importText}
                onChange={(e) => {
                  setImportText(e.target.value);
                  setPreview(null);
                }}
                placeholder='{"format":"starlorepack","characters":[...]}'
                className="font-mono text-[11px]"
              />
            </Field>

            <Button size="sm" onClick={() => inspect(importText)} disabled={!importText.trim()}>
              解析并预览清单
            </Button>

            {preview && (
              <div className="space-y-3 rounded-xl border border-line-strong bg-surface p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-fg">「{preview.summary.name}」将导入</span>
                  <Badge tone="neutral">角色 {preview.summary.characters}</Badge>
                </div>

                <div className="grid grid-cols-4 gap-2 text-center text-[11px]">
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{preview.summary.worldbooks}</div>
                    <div className="text-fg-muted">世界书</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{preview.summary.textRules}</div>
                    <div className="text-fg-muted">规则</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{preview.summary.extensions}</div>
                    <div className="text-fg-muted">扩展</div>
                  </div>
                  <div className="rounded-lg bg-hover px-2 py-1.5">
                    <div className="font-semibold text-fg">{preview.summary.mediaRefs}</div>
                    <div className="text-fg-muted">媒体引用</div>
                  </div>
                </div>

                <p className="text-[10px] leading-relaxed text-fg-muted">
                  {preview.summary.deduplicatedMedia > 0
                    ? `媒体按内容哈希去重，已省下 ${preview.summary.deduplicatedMedia} 次重复存储；`
                    : ''}
                  {preview.summary.uiSkinId
                    ? `附带 UI 皮肤（${preview.summary.uiSkinId}）；`
                    : '不含 UI 皮肤；'}
                  {preview.summary.trpgPreset
                    ? `附带 TRPG 规则（${preview.summary.trpgPreset}）；`
                    : '不含 TRPG 规则；'}
                  {preview.summary.promptBlocks > 0
                    ? `附带 ${preview.summary.promptBlocks} 个提示块。`
                    : '不含提示词预设。'}
                </p>

                <div className="flex justify-end gap-2">
                  <Button size="sm" onClick={() => setPreview(null)}>
                    取消
                  </Button>
                  <Button size="sm" variant="primary" onClick={handleApplyImport}>
                    确认导入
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
