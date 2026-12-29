/**
 * 档案尾部区块：自定义 MVU 状态卡、本场世界书、剧情阶段目标与侧栏沙盒扩展。
 *
 * 从 SceneStatusDrawer 抽出的 memo 区块，统一处理「管理入口」跳转回调。
 */
import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, Pencil, Plus, Puzzle, Route, Sliders, Trash2, X } from 'lucide-react';
import type { ChatSession, StarloreExtension, Worldbook } from '../../types/index.ts';
import type { readCustomVariables } from '../../utils/affection.ts';
import { parseVarValue } from '../../utils/macroRegistry.ts';
import { EXT_CTX_PREFIX, isExtContextVarKey } from '../../utils/varDiff.ts';
import { SandboxFrame } from '../SandboxFrame.tsx';
import { Badge, Button, EmptyState, Input, SectionCard } from '../ui/index.ts';

interface SceneExtensionsSectionProps {
  customVars: ReturnType<typeof readCustomVariables>;
  hasAnyCustomVars?: boolean;
  onUpdateVar?: (key: string, value: string | number | null) => void;
  activeWorldbook?: Worldbook;
  matchedEntries: string[];
  plot: NonNullable<ChatSession['plot']> | null;
  sideExtensions: StarloreExtension[];
  onManageWorldbooks: () => void;
  onAdjustPlot: () => void;
  onManageExtensions: () => void;
  onSendDirective?: (text: string) => void;
  /** 需要滚动定位并高亮的 ext_ctx 变量键（手机端胶囊条点击进入） */
  focusExtCtxKey?: string | null;
  /** 定位完成回调：外部据此清空焦点 */
  onFocusExtCtxConsumed?: () => void;
}

export const SceneExtensionsSection: React.FC<SceneExtensionsSectionProps> = React.memo(({
  customVars,
  hasAnyCustomVars = customVars.length > 0,
  onUpdateVar,
  activeWorldbook,
  matchedEntries,
  plot,
  sideExtensions,
  onManageWorldbooks,
  onAdjustPlot,
  onManageExtensions,
  onSendDirective,
  focusExtCtxKey,
  onFocusExtCtxConsumed,
}) => {
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftVal, setDraftVal] = useState('');
  const [addingVar, setAddingVar] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newVal, setNewVal] = useState('');
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // 从手机端胶囊条跳进来：等抽屉布局稳定后滚动到对应 ext_ctx 卡片并短暂高亮
  useEffect(() => {
    if (!focusExtCtxKey) return;
    const raf = requestAnimationFrame(() => {
      const escaped = focusExtCtxKey.replace(/["\\]/g, '\\$&');
      const target = rootRef.current?.querySelector<HTMLElement>(
        `[data-ext-ctx-key="${escaped}"]`
      );
      if (target) {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
        setFlashKey(focusExtCtxKey);
        window.setTimeout(() => setFlashKey(null), 1800);
      }
      onFocusExtCtxConsumed?.();
    });
    return () => cancelAnimationFrame(raf);
  }, [focusExtCtxKey, onFocusExtCtxConsumed]);

  const startEdit = (key: string, current: string | number) => {
    if (!onUpdateVar) return;
    setEditingKey(key);
    setDraftVal(String(current));
  };

  const commitEdit = () => {
    if (!editingKey || !onUpdateVar) return;
    const trimmed = draftVal.trim();
    if (!trimmed) onUpdateVar(editingKey, null);
    else onUpdateVar(editingKey, parseVarValue(trimmed));
    setEditingKey(null);
  };

  const commitAdd = () => {
    if (!onUpdateVar) return;
    const k = newKey.trim();
    const v = newVal.trim();
    if (!k || !v) return;
    onUpdateVar(k, parseVarValue(v));
    setNewKey('');
    setNewVal('');
    setAddingVar(false);
  };

  return (
  <div ref={rootRef} className="space-y-4">
    {/* ── 自定义 MVU 状态变量（支持点击就地微调 / 删除 / 新增） ── */}
    {(hasAnyCustomVars || addingVar) && (
      <SectionCard
        title="自定义状态 / 属性变量"
        icon={<Sliders className="h-3.5 w-3.5 text-accent" />}
        aside={
          onUpdateVar && (
            <button
              type="button"
              onClick={() => setAddingVar((v) => !v)}
              className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              {addingVar ? '收起' : '新增'}
            </button>
          )
        }
        bodyClassName="space-y-2"
      >
        {addingVar && onUpdateVar && (
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1.5">
            <Input value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="变量名（如 金币）" />
            <Input
              value={newVal}
              onChange={(e) => setNewVal(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitAdd(); } }}
              placeholder="值（数字或文本）"
            />
            <Button size="xs" variant="primary" onClick={commitAdd}>保存</Button>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
        {customVars.map((item) => {
          const isExtCtx = isExtContextVarKey(item.key);
          const displayKey = isExtCtx ? `面板同步 · ${item.key.slice(EXT_CTX_PREFIX.length)}` : item.key;
          const isEditing = editingKey === item.key;
          if (isEditing && onUpdateVar) {
            return (
              <div key={item.key} className="col-span-2 space-y-1.5 rounded-xl border border-accent-line bg-inset/90 px-2.5 py-2">
                <div className="flex items-center justify-between gap-2 text-[11px] text-fg-muted">
                  <span className="truncate font-medium text-fg">{displayKey}</span>
                  <button
                    type="button"
                    onClick={() => { onUpdateVar(item.key, null); setEditingKey(null); }}
                    title="删除该变量"
                    className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-danger-fg hover:bg-danger-soft cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                    删除
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <Input
                    value={draftVal}
                    onChange={(e) => setDraftVal(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') { e.preventDefault(); commitEdit(); }
                      if (e.key === 'Escape') setEditingKey(null);
                    }}
                    autoFocus
                    className="min-w-0 flex-1"
                  />
                  <Button size="xs" variant="primary" icon={<Check className="h-3 w-3" />} onClick={commitEdit}>确定</Button>
                  <Button size="xs" icon={<X className="h-3 w-3" />} onClick={() => setEditingKey(null)}>取消</Button>
                </div>
              </div>
            );
          }
          return (
            <button
              key={item.key}
              type="button"
              data-ext-ctx-key={isExtCtx ? item.key : undefined}
              onClick={() => startEdit(item.key, item.value)}
              title={onUpdateVar ? '点击就地微调或删除该变量' : undefined}
              className={`group rounded-xl border bg-inset/60 px-2.5 py-2 text-left transition-colors hover:border-accent-line/70 cursor-pointer ${isExtCtx ? 'col-span-2' : ''} ${
                flashKey === item.key
                  ? 'border-accent ring-2 ring-accent/40'
                  : 'border-line'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="truncate text-[11px] text-fg-muted">{displayKey}</span>
                {onUpdateVar && <Pencil className="h-2.5 w-2.5 shrink-0 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100" />}
              </div>
              <div className={`mt-0.5 text-xs font-semibold text-fg tabular-nums ${isExtCtx ? 'line-clamp-2 font-normal leading-relaxed' : 'truncate'}`}>
                {String(item.value)}
              </div>
            </button>
          );
        })}
        </div>
      </SectionCard>
    )}

    {/* ── 已激活的世界书与设定 ────────────────────────── */}
    <SectionCard
      title="本场世界书与触发条目"
      icon={<BookOpen className="h-3.5 w-3.5 text-accent" />}
      aside={
        <button
          type="button"
          onClick={onManageWorldbooks}
          className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
        >
          管理世界书
        </button>
      }
      bodyClassName="space-y-2"
    >
      {activeWorldbook ? (
        <>
          <div className="text-xs text-fg-muted">
            当前绑定：<span className="font-medium text-fg">{activeWorldbook.name}</span>（共{' '}
            {activeWorldbook.entries.length} 条）
          </div>
          {matchedEntries.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {matchedEntries.map((title) => (
                <Badge key={title} tone="success">
                  {title}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-fg-subtle">
              本轮暂无关键词条目命中，随剧情提到地名/物品/势力会自动激活。
            </p>
          )}
        </>
      ) : (
        <EmptyState
          icon={<BookOpen className="h-4 w-4" />}
          title="暂未绑定世界书"
          hint="剧情里出现【新地点】或【新设定】时会自动创建并绑定。"
        />
      )}
    </SectionCard>

    {/* ── 剧情阶段目标 ───────────────────────────────── */}
    {plot && plot.goals.length > 0 && (
      <SectionCard
        title="剧情阶段目标"
        icon={<Route className="h-3.5 w-3.5 text-accent" />}
        aside={
          <Button size="xs" onClick={onAdjustPlot}>
            调整大纲
          </Button>
        }
        bodyClassName="space-y-1.5"
      >
        {plot.goals.map((g, i) => (
          <div key={g.id} className="flex items-start gap-2 text-xs">
            <Badge tone={g.done ? 'success' : 'neutral'}>{g.done ? '已达成' : `#${i + 1}`}</Badge>
            <span className={g.done ? 'text-fg-muted line-through' : 'text-fg'}>{g.text}</span>
          </div>
        ))}
      </SectionCard>
    )}

    {/* ── 侧栏沙盒扩展面板 ────────────────────────────── */}
    {sideExtensions.map((ext) => (
      <SectionCard
        key={ext.id}
        title={ext.name}
        icon={<Puzzle className="h-3.5 w-3.5 text-accent" />}
        aside={
          <button
            type="button"
            onClick={onManageExtensions}
            className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
          >
            管理扩展
          </button>
        }
      >
        <SandboxFrame
          extId={ext.id}
          html={ext.html}
          title={ext.name}
          permissions={ext.permissions}
          onSendDirective={onSendDirective}
        />
      </SectionCard>
    ))}
  </div>
  );
});
