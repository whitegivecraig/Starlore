import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, Loader2, Minimize2, Plus, Save, Search, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import { uid } from '../../utils/id.ts';
import {
  analyzeWorldbookSize,
  compressWorldbookWithAi,
  type AiCompressProgress,
} from '../../utils/worldbookCompressor.ts';
import { compactWorldbookLosslessAsync } from '../../utils/workerBridge.ts';
import { Alert, Badge, Button, EmptyState, Field, IconButton, Input, Switch, Textarea } from '../ui/index.ts';
import { CHRONICLE_CHAR_LIMIT } from '../../utils/sessionMemory.ts';
import { parseWorldbookFromDocument, readImportFile } from '../../utils/importAssets.ts';
import type { Worldbook, WorldbookEntry } from '../../types/index.ts';
import { MobileDesktopHandoffBar } from './MobileDesktopHandoffBar.tsx';

type EntryFilter = 'all' | '地点' | '物品' | '势力' | '规则' | 'always';

function inferEntryCategory(entry: WorldbookEntry): '地点' | '物品' | '势力' | '规则' | null {
  const c = entry.content.trim();
  if (/^\[(?:物品|道具|信物|装备)\]/.test(c)) return '物品';
  if (/^\[(?:势力|组织|派系)\]/.test(c)) return '势力';
  if (/^\[(?:规则|契约|约定)\]/.test(c)) return '规则';
  if (/^\[(?:地点|场景)\]/.test(c) || entry.id.startsWith('loc-')) return '地点';
  return null;
}

export const WorldbooksPanel: React.FC = () => {
  const { apiConfig, worldbooks, upsertWorldbook, deleteWorldbook, importWorldbooks } = useAppStore();
  const [editing, setEditing] = useState<Worldbook | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [entryFilter, setEntryFilter] = useState<EntryFilter>('all');
  const [entryQuery, setEntryQuery] = useState('');
  const [compressing, setCompressing] = useState(false);
  const [compressProgress, setCompressProgress] = useState<AiCompressProgress | null>(null);
  const compressAbortRef = useRef<AbortController | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const sizeReport = useMemo(
    () => (editing ? analyzeWorldbookSize(editing) : null),
    [editing]
  );

  const chronicleChars = editing?.chronicle?.trim().length ?? 0;

  const handleLosslessCompact = async () => {
    if (!editing) return;
    setError(null);
    const res = await compactWorldbookLosslessAsync(editing);
    upsertWorldbook(res.worldbook);
    setEditing(res.worldbook);
    const saved = Math.max(0, res.beforeChars - res.afterChars);
    setNotice(
      `已另存「${res.worldbook.name}」（原卡完整保留）：精简 ${saved} 字，并将 ${res.demotedCount} 条超长常驻条目转为关键词按需触发。`
    );
  };

  const handleAiCompress = async () => {
    if (!editing || compressing) return;
    if (!apiConfig.model.trim() && !apiConfig.apiKey.trim()) {
      setError('还没配置模型：请先在「接口与模型」配置主模型或旁路小模型后再分批提炼');
      return;
    }
    setError(null);
    setNotice(null);
    setCompressing(true);
    setCompressProgress(null);
    const ac = new AbortController();
    compressAbortRef.current = ac;
    try {
      const res = await compressWorldbookWithAi({
        worldbook: editing,
        apiConfig,
        signal: ac.signal,
        onProgress: (p) => setCompressProgress(p),
      });
      if (res.compressedCount === 0 && res.fallbackCount === 0) {
        setNotice('当前世界书没有超过 1,200 字的超长条目，无需 AI 提炼（可直接用「0 Token 无损瘦身」）。');
        return;
      }
      upsertWorldbook(res.worldbook);
      setEditing(res.worldbook);
      const fallbackNote =
        res.fallbackCount > 0
          ? `；另有 ${res.fallbackCount} 项因模型输出异常已自动保留原文以防丢数据`
          : '';
      setNotice(
        `已提炼并另存「${res.worldbook.name}」（原卡完整保留）：提炼 ${res.compressedCount} 项，总字数 ${res.beforeChars.toLocaleString()} → ${res.afterChars.toLocaleString()}${fallbackNote}。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '分批提炼失败');
    } finally {
      setCompressing(false);
      setCompressProgress(null);
      compressAbortRef.current = null;
    }
  };

  useEffect(() => {
    if (!confirmDeleteId) return;
    const t = window.setTimeout(() => setConfirmDeleteId(null), 3000);
    return () => window.clearTimeout(t);
  }, [confirmDeleteId]);

  const filteredEntries = useMemo(() => {
    if (!editing) return [];
    const q = entryQuery.trim().toLowerCase();
    return editing.entries.filter((entry) => {
      if (entryFilter === 'always' && !entry.alwaysActive) return false;
      if (entryFilter !== 'all' && entryFilter !== 'always') {
        if (inferEntryCategory(entry) !== entryFilter) return false;
      }
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        entry.content.toLowerCase().includes(q) ||
        entry.keywords.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [editing, entryFilter, entryQuery]);

  const startNew = () => {
    setEditing({
      id: uid('wb'),
      name: '新世界观',
      description: '',
      globalLore: '',
      entries: [],
    });
  };

  const addEntry = () => {
    if (!editing) return;
    const newEntry: WorldbookEntry = {
      id: uid('wbe'),
      title: '新设定条目',
      keywords: [],
      alwaysActive: false,
      enabled: true,
      content: '',
    };
    setEditing({ ...editing, entries: [...editing.entries, newEntry] });
  };

  const updateEntry = (entryId: string, patch: Partial<WorldbookEntry>) => {
    if (!editing) return;
    setEditing({
      ...editing,
      entries: editing.entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e)),
    });
  };

  const removeEntry = (entryId: string) => {
    if (!editing) return;
    setEditing({
      ...editing,
      entries: editing.entries.filter((e) => e.id !== entryId),
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setNotice(null);
    setError(null);
    setImporting(true);
    try {
      const parsed = parseWorldbookFromDocument(await readImportFile(file), file.name);
      if (parsed.worldbooks.length === 0) {
        setError(
          parsed.warnings.join('；') ||
            '没有在这个文件里找到世界书（支持世界书 JSON、ST Lorebook、整包备份或 Markdown/TXT 设定文档）'
        );
        return;
      }
      const { added, renamed } = importWorldbooks(parsed.worldbooks);
      const parts = [
        `已导入 ${added} 本世界书${renamed > 0 ? `，${renamed} 个重名已自动加后缀` : ''}`,
      ];
      if (parsed.warnings.length > 0) parts.push(parsed.warnings[0]);
      setNotice(parts.join('；'));
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入世界书失败');
    } finally {
      setImporting(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || !editing.name.trim()) return;
    upsertWorldbook(editing);
    setEditing(null);
  };

  if (editing) {
    return (
      <form onSubmit={handleSave} className="space-y-3">
        <MobileDesktopHandoffBar />
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-fg">编辑世界观 / 世界书</h3>
          <Button variant="ghost" size="xs" onClick={() => setEditing(null)}>
            返回列表
          </Button>
        </div>

        <Field label="世界观名称 *">
          <Input
            required
            type="text"
            value={editing.name}
            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
          />
        </Field>

        <Field label="简介">
          <Input
            type="text"
            value={editing.description}
            onChange={(e) => setEditing({ ...editing, description: e.target.value })}
          />
        </Field>

        <Field label="世界观总纲（对话时始终注入给 AI）">
          <Textarea
            rows={4}
            value={editing.globalLore}
            onChange={(e) => setEditing({ ...editing, globalLore: e.target.value })}
            placeholder="描述时代背景、地理环境、社会规则、科技/魔法体系等..."
          />
        </Field>

        <div className="space-y-2 border-t border-line pt-2">
          <div className="text-xs font-medium text-fg">跨存档记忆</div>
          <Switch
            checked={editing.shareMemory === true}
            onChange={(checked) => setEditing({ ...editing, shareMemory: checked })}
            label="同一世界观下的存档互相传递剧情摘要"
            description="开启后，绑定本书的其他存档摘要会按共同角色优先注入本存档提示词（含关系现状与关键事件）；设置「纪年序数」后自动拦截未来时间线、防止剧透；可在「剧情记忆」里单独关闭某条摘要的共享。"
          />
          <Field
            label="世界观共享记忆（始终注入）"
            hint="世界观级长期事实，所有绑定本书的存档都会看到；与自动生成的剧情摘要互不覆盖。"
          >
            <Textarea
              rows={3}
              value={editing.chronicle ?? ''}
              onChange={(e) => setEditing({ ...editing, chronicle: e.target.value })}
              placeholder="例如：锚定物丢失或损毁会导致引潮失控，此设定不可推翻。"
            />
            <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
              <span className={chronicleChars > CHRONICLE_CHAR_LIMIT ? 'text-warn-fg' : 'text-fg-muted'}>
                当前 {chronicleChars} / {CHRONICLE_CHAR_LIMIT} 字
              </span>
            </div>
            {chronicleChars > CHRONICLE_CHAR_LIMIT && (
              <p className="mt-0.5 text-[11px] text-warn-fg">
                超过 2400 字注入提示词时会自动裁剪，原文保留。
              </p>
            )}
          </Field>
        </div>

        {sizeReport && (
          <div
            className={`space-y-2 rounded-xl border p-2.5 ${
              sizeReport.isHuge
                ? 'border-warn-line bg-warn-soft/50'
                : 'border-line bg-inset/50'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="font-medium text-fg">
                  体量诊断：{sizeReport.totalChars.toLocaleString()} 字（约{' '}
                  {sizeReport.estimatedTokens.toLocaleString()} token）
                </span>
                {sizeReport.alwaysActiveChars > 0 && (
                  <Badge tone={sizeReport.alwaysActiveChars >= 4000 ? 'warn' : 'neutral'}>
                    常驻 {sizeReport.alwaysActiveChars.toLocaleString()} 字
                  </Badge>
                )}
                {sizeReport.heavyEntries.length > 0 && (
                  <Badge tone="warn">
                    {sizeReport.heavyEntries.length} 条超长设定（最长{' '}
                    {sizeReport.heavyEntries[0].chars.toLocaleString()} 字）
                  </Badge>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="xs"
                  icon={<Minimize2 className="h-3 w-3" />}
                  onClick={handleLosslessCompact}
                  disabled={compressing}
                  title="清理冗余空行/注释，并将超长常驻条目转为按关键词触发，另存新副本不破坏原卡"
                >
                  0 Token 瘦身另存
                </Button>
                {compressing ? (
                  <Button
                    size="xs"
                    variant="danger"
                    icon={<X className="h-3 w-3" />}
                    onClick={() => compressAbortRef.current?.abort()}
                  >
                    取消提炼
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="primary"
                    icon={<Sparkles className="h-3 w-3" />}
                    onClick={() => void handleAiCompress()}
                    title="每批 ≤5000 字安全分片送往旁路小模型/主模型提炼，另存为「提炼版」副本"
                  >
                    AI 分批提炼另存
                  </Button>
                )}
              </div>
            </div>
            {sizeReport.isHuge && !compressing && (
              <p className="text-[11px] leading-relaxed text-warn-fg">
                超大世界卡直接全量常驻会挤爆上下文预算；推荐先点「0 Token 瘦身另存」把超长常驻转为关键词按需触发，或用「AI 分批提炼」按 ≤5,000 字分片压缩为高密度副本（原卡完整保留）。
              </p>
            )}
            {compressing && compressProgress && (
              <div className="flex items-center gap-2 text-[11px] text-info-fg">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span>
                  正在分片提炼（{compressProgress.done}/{Math.max(1, compressProgress.total)}）：
                  「{compressProgress.currentTitle}」· 已累计压缩 {compressProgress.savedChars.toLocaleString()} 字
                </span>
              </div>
            )}
          </div>
        )}

        {notice && <Alert tone="success">{notice}</Alert>}
        {error && <Alert tone="danger">{error}</Alert>}

        <div className="space-y-2 border-t border-line pt-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-fg">关键词设定条目（Lorebook）</span>
            <Button
              size="xs"
              variant="warn"
              icon={<Plus className="h-3.5 w-3.5" />}
              onClick={addEntry}
            >
              添加条目
            </Button>
          </div>

          {editing.entries.length > 0 && (
            <div className="space-y-2 rounded-xl border border-line/70 bg-surface/60 p-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
                <Input
                  type="text"
                  value={entryQuery}
                  onChange={(e) => setEntryQuery(e.target.value)}
                  placeholder="搜索条目标题、关键词或正文…"
                  className="py-1.5 pl-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: 'all', label: `全部 (${editing.entries.length})` },
                    { id: '地点', label: '地点' },
                    { id: '物品', label: '物品' },
                    { id: '势力', label: '势力' },
                    { id: '规则', label: '规则' },
                    { id: 'always', label: '常驻' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setEntryFilter(item.id)}
                    className={`rounded-lg px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                      entryFilter === item.id
                        ? 'bg-accent-solid text-white'
                        : 'bg-raised text-fg-muted hover:text-fg'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {editing.entries.length === 0 && (
            <EmptyState
              icon={<BookOpen className="h-5 w-5" />}
              title="还没有条目"
              hint="点上方「添加条目」可以设置按关键词触发的地点、物品或人物设定。"
            />
          )}

          {editing.entries.length > 0 && filteredEntries.length === 0 && (
            <EmptyState
              icon={<Search className="h-5 w-5" />}
              title="没有匹配的条目"
              hint="换个关键词或切回「全部」查看所有条目。"
            />
          )}

          {filteredEntries.map((entry) => {
            const cat = inferEntryCategory(entry);
            return (
            <div key={entry.id} className="space-y-2 rounded-xl border border-line bg-raised p-2.5">
              <div className="flex items-center gap-2">
                {cat && <Badge tone="neutral">{cat}</Badge>}
                <Input
                  type="text"
                  value={entry.title}
                  onChange={(e) => updateEntry(entry.id, { title: e.target.value })}
                  placeholder="条目标题"
                  className="flex-1 py-1.5"
                />
                <label className="flex shrink-0 items-center gap-1 text-[11px] text-fg-muted">
                  <input
                    type="checkbox"
                    checked={entry.alwaysActive}
                    onChange={(e) => updateEntry(entry.id, { alwaysActive: e.target.checked })}
                    className="accent-accent"
                  />
                  常驻
                </label>
                <label className="flex shrink-0 items-center gap-1 text-[11px] text-fg-muted">
                  <input
                    type="checkbox"
                    checked={entry.enabled}
                    onChange={(e) => updateEntry(entry.id, { enabled: e.target.checked })}
                    className="accent-accent"
                  />
                  启用
                </label>
                <IconButton size="icon-sm" label="删除条目" onClick={() => removeEntry(entry.id)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </IconButton>
              </div>

              {!entry.alwaysActive && (
                <div className="space-y-1.5">
                  <Input
                    type="text"
                    value={entry.keywords.join(', ')}
                    onChange={(e) =>
                      updateEntry(entry.id, {
                        keywords: e.target.value
                          .split(/[,，]/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="主触发关键词，逗号分隔；也可以写 /正则/i（例如：酒馆, /吧台|柜台/）"
                    className="py-1.5"
                  />
                </div>
              )}

              <Textarea
                rows={2}
                value={entry.content}
                onChange={(e) => updateEntry(entry.id, { content: e.target.value })}
                placeholder="当关键词出现时，自动注入给 AI 的背景设定..."
                className="py-1.5"
              />

              <details className="rounded-lg border border-line bg-inset/60 px-2.5 py-1.5">
                <summary className="cursor-pointer select-none text-[11px] text-fg-muted hover:text-fg">
                  高级触发规则（逻辑门 / 扫描深度 / 时序 / @D 深度）
                </summary>
                <div className="mt-2 space-y-2">
                  {!entry.alwaysActive && (
                    <div className="flex items-center gap-1.5">
                      <select
                        value={entry.logicMode ?? 'and_any'}
                        onChange={(e) =>
                          updateEntry(entry.id, {
                            logicMode: e.target.value as typeof entry.logicMode,
                          })
                        }
                        aria-label="主次关键词逻辑门"
                        className="rounded-lg border border-line bg-surface px-2 py-1 text-[11px] text-fg-muted focus:outline-none focus:border-accent"
                      >
                        <option value="and_any">AND ANY（含任一）</option>
                        <option value="and_all">AND ALL（全含）</option>
                        <option value="not_any">NOT ANY（不含任一）</option>
                        <option value="not_all">NOT ALL（不全含）</option>
                      </select>
                      <Input
                        type="text"
                        value={(entry.secondaryKeywords ?? []).join(', ')}
                        onChange={(e) =>
                          updateEntry(entry.id, {
                            secondaryKeywords: e.target.value
                              .split(/[,，]/)
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                        placeholder="次要关键词（可选，配合左侧逻辑门）"
                        className="flex-1 py-1 text-xs"
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-[11px] text-fg-muted">
                {!entry.alwaysActive && (
                  <label className="flex items-center gap-1" title="关键词按正则解释，可写 /pattern/flags">
                    <input
                      type="checkbox"
                      checked={entry.useRegex === true}
                      onChange={(e) => updateEntry(entry.id, { useRegex: e.target.checked })}
                      className="accent-accent"
                    />
                    正则
                  </label>
                )}
                <label className="flex items-center gap-1" title="只看最近几条消息，0 表示扫全部历史">
                  扫描
                  <Input
                    type="number"
                    min={0}
                    max={99}
                    value={entry.scanDepth ?? 0}
                    onChange={(e) =>
                      updateEntry(entry.id, { scanDepth: Math.max(0, Number(e.target.value) || 0) })
                    }
                    className="max-w-12 px-1 py-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </label>
                <label className="flex items-center gap-1" title="数字小的先注入">
                  顺序
                  <Input
                    type="number"
                    value={entry.order ?? 100}
                    onChange={(e) => updateEntry(entry.id, { order: Number(e.target.value) || 0 })}
                    className="max-w-12 px-1 py-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </label>
                <label className="flex items-center gap-1" title="命中概率 0~100，同一条消息结果稳定">
                  概率
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    value={entry.probability ?? 100}
                    onChange={(e) =>
                      updateEntry(entry.id, {
                        probability: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                      })
                    }
                    className="max-w-12 px-1 py-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </label>
                {!entry.alwaysActive && (
                  <>
                    <label className="flex items-center gap-1" title="粘滞回合：触发后持续生效的轮数（0=不粘滞）">
                      粘滞
                      <Input
                        type="number"
                        min={0}
                        max={99}
                        value={entry.sticky ?? 0}
                        onChange={(e) =>
                          updateEntry(entry.id, { sticky: Math.max(0, Number(e.target.value) || 0) || undefined })
                        }
                        className="max-w-11 px-1 py-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                    </label>
                    <label className="flex items-center gap-1" title="冷却回合：失效后多少轮内不再触发">
                      冷却
                      <Input
                        type="number"
                        min={0}
                        max={99}
                        value={entry.cooldown ?? 0}
                        onChange={(e) =>
                          updateEntry(entry.id, { cooldown: Math.max(0, Number(e.target.value) || 0) || undefined })
                        }
                        className="max-w-11 px-1 py-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                    </label>
                    <label className="flex items-center gap-1" title="延迟回合：对话消息达到 N 条后才允许触发">
                      延迟
                      <Input
                        type="number"
                        min={0}
                        max={999}
                        value={entry.delay ?? 0}
                        onChange={(e) =>
                          updateEntry(entry.id, { delay: Math.max(0, Number(e.target.value) || 0) || undefined })
                        }
                        className="max-w-11 px-1 py-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                    </label>
                  </>
                )}
                <label className="flex items-center gap-1" title="这条命中后，允许它的内容再触发其他条目">
                  <input
                    type="checkbox"
                    checked={entry.recursive === true}
                    onChange={(e) => updateEntry(entry.id, { recursive: e.target.checked })}
                    className="accent-accent"
                  />
                  递归
                </label>
                <label className="flex items-center gap-1" title="注入位置：系统提示词，或按 @D 深度插进最近对话">
                  位置
                  <select
                    value={entry.position ?? 'default'}
                    onChange={(e) =>
                      updateEntry(entry.id, {
                        position: e.target.value as typeof entry.position,
                      })
                    }
                    className="rounded-lg border border-line bg-surface px-1.5 py-0.5 text-[11px] text-fg-muted focus:outline-none focus:border-accent"
                  >
                    <option value="default">系统提示</option>
                    <option value="at_depth">@D 深度</option>
                  </select>
                </label>
                {entry.position === 'at_depth' && (
                  <>
                    <label className="flex items-center gap-1" title="插在倒数第几条消息之前（0=最新消息之后）">
                      @D
                      <Input
                        type="number"
                        min={0}
                        max={99}
                        value={entry.depth ?? 4}
                        onChange={(e) =>
                          updateEntry(entry.id, { depth: Math.max(0, Number(e.target.value) || 0) })
                        }
                        className="max-w-11 px-1 py-1 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                    </label>
                    <select
                      value={entry.role ?? 'system'}
                      onChange={(e) =>
                        updateEntry(entry.id, {
                          role: e.target.value as typeof entry.role,
                        })
                      }
                      aria-label="@D 注入角色"
                      className="rounded-lg border border-line bg-surface px-1.5 py-0.5 text-[11px] text-fg-muted focus:outline-none focus:border-accent"
                    >
                      <option value="system">System</option>
                      <option value="user">User</option>
                      <option value="assistant">Assistant</option>
                    </select>
                  </>
                )}
                  </div>
                </div>
              </details>
            </div>
            );
          })}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button size="md" onClick={() => setEditing(null)}>
            取消
          </Button>
          <Button type="submit" variant="primary" size="md" icon={<Save className="h-3.5 w-3.5" />}>
            保存世界观
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-3">
      <MobileDesktopHandoffBar />
      <div
        data-setting-anchor="wb-toolbar"
        className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="min-w-0 text-xs leading-relaxed text-fg-muted">
          支持全局世界观总纲 + 关键词动态触发条目（Lorebook）
        </p>
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          <input
            ref={importInputRef}
            type="file"
            accept=".json,.md,.markdown,.txt,application/json,text/markdown,text/plain"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
          <Button
            size="sm"
            loading={importing}
            icon={importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            onClick={() => importInputRef.current?.click()}
            title="导入世界书（JSON / ST Lorebook / 整包备份 / Markdown & TXT 设定文档）"
          >
            {importing ? '解析中…' : '导入'}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={startNew}
          >
            新建世界观
          </Button>
        </div>
      </div>

      {notice && <Alert tone="success">{notice}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}

      <div className="space-y-2">
        {worldbooks.length === 0 && (
          <EmptyState
            icon={<BookOpen className="h-5 w-5" />}
            title="还没有世界观"
            hint="新建一个，把时代背景、地理、规则写进总纲，再按关键词补充细节。"
          />
        )}
        {worldbooks.map((w) => (
          <div
            key={w.id}
            className="flex items-center justify-between gap-3 rounded-xl border border-line bg-raised p-3 transition-colors hover:border-line-strong"
          >
            <div
              onClick={() => setEditing(w)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setEditing(w);
                }
              }}
              className="min-w-0 flex-1 cursor-pointer"
            >
              <div className="truncate text-sm font-medium text-fg">
                {w.name}
                <span className="ml-1.5 text-[11px] font-normal text-warn-fg">
                  ({w.entries.length} 条目)
                </span>
                {w.shareMemory && (
                  <span className="ml-1.5 text-[11px] font-normal text-info-fg">共享记忆</span>
                )}
              </div>
              <div className="mt-0.5 truncate text-xs text-fg-muted">
                {w.description || w.globalLore || '点击编辑世界观设定'}
              </div>
            </div>
            <IconButton
              variant={confirmDeleteId === w.id ? 'danger' : 'ghost'}
              label={confirmDeleteId === w.id ? '再点一次确认删除世界观' : '删除世界观'}
              onClick={() => {
                if (confirmDeleteId === w.id) {
                  setConfirmDeleteId(null);
                  deleteWorldbook(w.id);
                } else {
                  setConfirmDeleteId(w.id);
                }
              }}
            >
              {confirmDeleteId === w.id ? (
                <Check className="h-4 w-4" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
            </IconButton>
          </div>
        ))}
      </div>
    </div>
  );
};
