import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  GripVertical,
  ListOrdered,
  Palette,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import {
  ACTION_BAR_ITEMS,
  DEFAULT_ACTION_ORDER,
  moveActionItem,
  moveActionToIndex,
  normalizeActionPrefs,
  toggleActionHidden,
  type ActionBarPrefs,
  type MessageActionId,
} from '../../utils/messageActionBar.ts';
import {
  RULE_TEMPLATES,
  applyTextRules,
  makeRule,
  ruleError,
  type TextRule,
} from '../../utils/regexRules.ts';
import {
  BUILTIN_UI_SKINS,
  STARTER_CUSTOM_UI_JSON,
  UI_SKIN_CHANGE_EVENT,
  applyUiSkin,
  parseCustomUiInput,
  readStoredCustomUi,
  readStoredUiSkin,
  type CustomUiTheme,
  type UiSkinId,
} from '../../utils/uiSkins.ts';
import { MessageContent } from '../MessageContent.tsx';
import { ReadingPrefsSection } from './ReadingPrefsSection.tsx';
import { CollapsibleCard } from './CollapsibleCard.tsx';
import { cn } from '../ui/cn.ts';
import { Alert, Button, EmptyState, IconButton, Input, Textarea } from '../ui/index.ts';

const PREVIEW_TEXT = [
  '*她挑了挑眉*，把杯子推过来。',
  '',
  '“你迟到了。”……（注：这里系统提示不要太长）',
  '',
  '',
  '窗外的雨还在下。',
].join('\n');

/**
 * 正文显示规则：模型口癖、多余括号、格式脏东西，在展示层就地改掉。
 * 只改显示，不改存档原文——导出和同步仍然是原始内容。
 */
export const TextRulesPanel: React.FC = () => {
  const { textRules, setTextRules, actionBarPrefs, setActionBarPrefs } = useAppStore();
  const [preview, setPreview] = useState(PREVIEW_TEXT);
  const [activeSkin, setActiveSkin] = useState<UiSkinId>(() => readStoredUiSkin());
  const [customUi, setCustomUi] = useState<CustomUiTheme | null>(() => readStoredCustomUi());
  const [rawUiCode, setRawUiCode] = useState('');
  const [uiNotice, setUiNotice] = useState<string | null>(null);
  const [uiErr, setUiErr] = useState<string | null>(null);
  /** 拖拽排序：正在拖的项与当前悬停行（手机上仍用 ↑↓） */
  const [draggingId, setDraggingId] = useState<MessageActionId | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const actionPrefs = normalizeActionPrefs(actionBarPrefs);
  const commitActionPrefs = (next: ActionBarPrefs) => setActionBarPrefs(next);

  useEffect(() => {
    const sync = () => {
      setActiveSkin(readStoredUiSkin());
      setCustomUi(readStoredCustomUi());
    };
    window.addEventListener(UI_SKIN_CHANGE_EVENT, sync);
    return () => window.removeEventListener(UI_SKIN_CHANGE_EVENT, sync);
  }, []);

  const handleSelectSkin = (id: UiSkinId) => {
    setUiErr(null);
    applyUiSkin(id);
    setActiveSkin(id);
    setUiNotice(id === 'custom' && customUi ? `已切换到自定义 UI「${customUi.name}」` : '已切换 UI 方案');
  };

  const handleImportUiText = (text: string, fileName?: string) => {
    setUiErr(null);
    setUiNotice(null);
    try {
      const parsed = parseCustomUiInput(text, fileName);
      applyUiSkin('custom', parsed);
      setActiveSkin('custom');
      setCustomUi(parsed);
      setRawUiCode('');
      setUiNotice(`已接入并启用 UI 方案「${parsed.name}」`);
    } catch (err) {
      setUiErr(err instanceof Error ? err.message : '导入 UI 方案失败');
    }
  };

  const update = (id: string, patch: Partial<TextRule>) => {
    setTextRules(textRules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)));
  };
  const remove = (id: string) => {
    setTextRules(textRules.filter((rule) => rule.id !== id));
  };
  const addRule = () => setTextRules([...textRules, makeRule()]);

  const enabledRuleCount = textRules.filter((r) => r.enabled).length;
  const skinLabel =
    activeSkin === 'custom' && customUi
      ? `自定义：${customUi.name}`
      : BUILTIN_UI_SKINS.find((s) => s.id === activeSkin)?.name ?? '默认';

  return (
    <div className="space-y-3">
      {/* 高频首选：正文阅读排版直接展示 */}
      <ReadingPrefsSection />

      {/* ── UI 视觉方案 & 接入现成 UI（默认折叠） ──────────────── */}
      <CollapsibleCard
        title="UI 视觉方案与自定义接入"
        icon={<Palette className="h-3.5 w-3.5" />}
        summary={skinLabel}
        anchor="ui-skins"
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {BUILTIN_UI_SKINS.map((skin) => {
              const selected = activeSkin === skin.id;
              return (
                <button
                  key={skin.id}
                  type="button"
                  onClick={() => handleSelectSkin(skin.id)}
                  className={`flex flex-col items-start gap-1.5 rounded-xl border p-2.5 text-left transition-colors cursor-pointer ${
                    selected
                      ? 'border-accent bg-accent-soft/35'
                      : 'border-line bg-raised hover:border-line-strong'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span className="text-xs font-medium text-fg">{skin.name}</span>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
                  </div>
                  <div className="flex items-center gap-1">
                    {skin.swatches.map((hex) => (
                      <span
                        key={hex}
                        className="h-3.5 w-3.5 rounded-full border border-line/60"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                  <p className="text-[11px] leading-relaxed text-fg-muted">{skin.desc}</p>
                </button>
              );
            })}
          </div>

          {uiNotice && <Alert tone="success">{uiNotice}</Alert>}
          {uiErr && <Alert tone="danger">{uiErr}</Alert>}

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = e.dataTransfer.files?.[0];
              if (file) void file.text().then((t) => handleImportUiText(t, file.name));
            }}
            className="space-y-2 rounded-xl border border-dashed border-line bg-inset/50 p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-fg">
                接入现成 UI（导入 / 拖入 `.css` 或 `.json` 主题包）
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {customUi && (
                  <Button
                    size="xs"
                    variant={activeSkin === 'custom' ? 'primary' : 'secondary'}
                    onClick={() => handleSelectSkin('custom')}
                  >
                    启用「{customUi.name}」
                  </Button>
                )}
                {customUi && (
                  <Button
                    size="xs"
                    icon={<RotateCcw className="h-3 w-3" />}
                    onClick={() => {
                      applyUiSkin('default', null);
                      setActiveSkin('default');
                      setCustomUi(null);
                      setUiNotice('已清除自定义 UI 并恢复默认方案');
                    }}
                  >
                    重置
                  </Button>
                )}
                <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-line bg-raised px-2 py-1 text-[11px] text-fg hover:bg-hover">
                  <Upload className="h-3 w-3" />
                  导入文件
                  <input
                    type="file"
                    accept=".css,.json,.txt,text/css,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void file.text().then((t) => handleImportUiText(t, file.name));
                    }}
                  />
                </label>
              </div>
            </div>

            <Textarea
              rows={3}
              value={rawUiCode}
              onChange={(e) => setRawUiCode(e.target.value)}
              placeholder={'支持粘贴 CSS 变量/样式，或 JSON 主题包；也可直接把 .css / .json 文件拖到此处\n例：--bg-surface: #071322; --accent: #06b6d4;'}
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-fg-subtle">
                外部脚本接口：<code>window.StarloreUI.applyTokens(...)</code> /{' '}
                <code>setCustomCss(...)</code> / <code>importTheme(...)</code>
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  icon={<Copy className="h-3 w-3" />}
                  onClick={() => {
                    setRawUiCode(STARTER_CUSTOM_UI_JSON);
                    setUiNotice('已填入示例主题包 JSON，可直接修改色值后点「应用」');
                  }}
                >
                  填入示例模板
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  disabled={!rawUiCode.trim()}
                  onClick={() => handleImportUiText(rawUiCode)}
                >
                  应用自定义 UI
                </Button>
              </div>
            </div>
          </div>
        </div>
      </CollapsibleCard>

      {/* ── 消息操作条：勾选显隐 + 上下排序（默认折叠） ─────────── */}
      <CollapsibleCard
        title="消息操作条"
        icon={<ListOrdered className="h-3.5 w-3.5" />}
        summary={`${DEFAULT_ACTION_ORDER.length - actionPrefs.hidden.length}/${DEFAULT_ACTION_ORDER.length} 项显示`}
        anchor="action-bar"
      >
        <div className="space-y-1.5">
          <p className="text-[11px] leading-relaxed text-fg-muted">
            每条 AI 回复下方那一排小按钮：勾选要显示的项，拖动行或按 ↑ ↓ 调整顺序。
            「继续写」「接话选项」也在这里开关，偏好随存档一起保存。
          </p>
          {actionPrefs.order.map((id, index) => {
            const meta = ACTION_BAR_ITEMS.find((item) => item.id === id);
            if (!meta) return null;
            const visible = !actionPrefs.hidden.includes(id);
            const dragging = draggingId === id;
            const dropTarget = dragOverIndex === index && draggingId !== null && !dragging;
            return (
              <div
                key={id}
                data-action-item={id}
                draggable
                onDragStart={(e) => {
                  // 勾选框 / 箭头按钮上按下时不启动拖拽，避免误触
                  if ((e.target as HTMLElement).closest('input,button')) {
                    e.preventDefault();
                    return;
                  }
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', id);
                  setDraggingId(id);
                }}
                onDragOver={(e) => {
                  if (!draggingId || draggingId === id) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverIndex !== index) setDragOverIndex(index);
                }}
                onDragLeave={() => {
                  setDragOverIndex((prev) => (prev === index ? null : prev));
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const from = draggingId;
                  setDraggingId(null);
                  setDragOverIndex(null);
                  if (!from || from === id) return;
                  commitActionPrefs({
                    ...actionPrefs,
                    order: moveActionToIndex(actionPrefs.order, from, index),
                  });
                }}
                onDragEnd={() => {
                  setDraggingId(null);
                  setDragOverIndex(null);
                }}
                className={cn(
                  'flex items-center gap-2 rounded-lg border bg-inset px-2 py-1.5 transition-colors',
                  dragging ? 'border-accent-line opacity-50' : 'border-line',
                  dropTarget ? 'border-accent bg-accent-soft/30' : ''
                )}
              >
                <GripVertical
                  className="h-3.5 w-3.5 shrink-0 cursor-grab text-fg-subtle active:cursor-grabbing"
                  aria-hidden="true"
                />
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-[11px] text-fg">
                  <input
                    type="checkbox"
                    checked={visible}
                    onChange={() =>
                      commitActionPrefs({
                        ...actionPrefs,
                        hidden: toggleActionHidden(actionPrefs.hidden, id),
                      })
                    }
                    className="accent-accent"
                  />
                  <span className="shrink-0 font-medium">{meta.label}</span>
                  <span className="hidden truncate text-[11px] text-fg-subtle sm:inline">
                    {meta.hint}
                  </span>
                </label>
                <div className="flex shrink-0 items-center gap-0.5">
                  <IconButton
                    size="icon-sm"
                    label={`上移「${meta.label}」`}
                    disabled={index === 0}
                    onClick={() =>
                      commitActionPrefs({
                        ...actionPrefs,
                        order: moveActionItem(actionPrefs.order, id, -1),
                      })
                    }
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                  </IconButton>
                  <IconButton
                    size="icon-sm"
                    label={`下移「${meta.label}」`}
                    disabled={index === actionPrefs.order.length - 1}
                    onClick={() =>
                      commitActionPrefs({
                        ...actionPrefs,
                        order: moveActionItem(actionPrefs.order, id, 1),
                      })
                    }
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              </div>
            );
          })}
          <Button
            size="xs"
            icon={<RotateCcw className="h-3 w-3" />}
            onClick={() => commitActionPrefs({ order: DEFAULT_ACTION_ORDER, hidden: [] })}
          >
            恢复默认
          </Button>
        </div>
      </CollapsibleCard>

      <CollapsibleCard
        title="正文显示清洗正则"
        icon={<Sparkles className="h-3.5 w-3.5" />}
        summary={textRules.length > 0 ? `已启用 ${enabledRuleCount}/${textRules.length} 条` : '未配置'}
      >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 text-xs leading-relaxed text-fg-muted">
          按顺序执行：先按查找内容替换，再显示出来。只影响界面上的文字，存档与导出保持原文
        </p>
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          <Button
            size="sm"
            variant="art"
            icon={<Sparkles className="h-3.5 w-3.5" />}
            onClick={() =>
              setTextRules([
                ...textRules,
                ...RULE_TEMPLATES.map((tpl) => makeRule({ ...tpl, enabled: false })),
              ])
            }
            title="加入三条常用示例（默认不启用）"
          >
            示例
          </Button>
          <Button size="sm" variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={addRule}>
            添加规则
          </Button>
        </div>
      </div>

      {textRules.length === 0 ? (
        <EmptyState
          icon={<Sparkles className="h-5 w-5" />}
          title="还没有规则"
          hint="想让模型少说「（注：……）」、把 ... 统一成 ……，都可以在这里加一条。"
        />
      ) : (
        <div className="space-y-2">
          {textRules.map((rule, index) => {
            const err = ruleError(rule);
            return (
              <div key={rule.id} className="space-y-2 rounded-xl border border-line bg-raised p-3">
                <div className="flex items-center gap-2">
                  <span className="w-5 shrink-0 text-[11px] tabular-nums text-fg-subtle">
                    {index + 1}
                  </span>
                  <Input
                    type="text"
                    value={rule.name}
                    onChange={(e) => update(rule.id, { name: e.target.value })}
                    placeholder="规则名称（只是给你自己看的）"
                    className="flex-1 py-1.5"
                  />
                  <label className="flex shrink-0 items-center gap-1 text-[11px] text-fg-muted">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) => update(rule.id, { enabled: e.target.checked })}
                      className="accent-accent"
                    />
                    启用
                  </label>
                  <IconButton size="icon-sm" label="删除规则" onClick={() => remove(rule.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-fg-muted">查找</span>
                    <Textarea
                      rows={2}
                      value={rule.find}
                      onChange={(e) => update(rule.id, { find: e.target.value })}
                      placeholder={rule.isRegex ? '（注：[^）]*）' : '要替换掉的原文'}
                      className="py-1.5 font-mono text-[12px]"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-fg-muted">替换为（留空即删除）</span>
                    <Textarea
                      rows={2}
                      value={rule.replace}
                      onChange={(e) => update(rule.id, { replace: e.target.value })}
                      placeholder="替换后的文字"
                      className="py-1.5 font-mono text-[12px]"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-fg-muted">
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={rule.isRegex}
                      onChange={(e) => update(rule.id, { isRegex: e.target.checked })}
                      className="accent-accent"
                    />
                    按正则
                  </label>
                  {rule.isRegex && (
                    <label className="flex items-center gap-1">
                      flags
                      <Input
                        type="text"
                        value={rule.flags}
                        onChange={(e) => update(rule.id, { flags: e.target.value })}
                        placeholder="gi"
                        className="max-w-16 px-1.5 py-1 text-center font-mono"
                      />
                    </label>
                  )}
                </div>

                {err && <Alert tone="danger" icon={false}>{`正则写错了：${err}`}</Alert>}
              </div>
            );
          })}
        </div>
      )}

      <div className="space-y-1.5 rounded-xl border border-line bg-inset p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-fg">效果预览</span>
          <Button size="xs" variant="ghost" onClick={() => setPreview(PREVIEW_TEXT)}>
            重置
          </Button>
        </div>
        <Textarea
          rows={4}
          value={preview}
          onChange={(e) => setPreview(e.target.value)}
          className="py-1.5 font-mono text-[12px]"
        />
        <div className="rounded-lg border border-line bg-surface px-3 py-2">
          <MessageContent content={applyTextRules(preview, textRules)} />
        </div>
      </div>
      </CollapsibleCard>
    </div>
  );
};
