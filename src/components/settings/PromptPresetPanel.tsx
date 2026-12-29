import React, { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Download,
  GripVertical,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import { uid } from '../../utils/id.ts';
import { downloadTextFile } from '../../utils/fileDownload.ts';
import {
  BUILTIN_PRESET_TEMPLATES,
  DEFAULT_PROMPT_BLOCKS,
  QUICK_REINFORCE_BLOCKS,
  buildPresetFromTemplate,
  createQuickReinforceBlock,
  exportPromptPresetJson,
  normalizePromptBlocks,
  parsePromptPresetJson,
  type BuiltinPresetTemplateId,
  type PromptBlock,
  type QuickReinforceMeta,
} from '../../utils/promptPreset.ts';
import { Alert, Badge, Button, IconButton, Input, Textarea } from '../ui/index.ts';
import { MobileDesktopHandoffBar } from './MobileDesktopHandoffBar.tsx';

export const PromptPresetPanel: React.FC = () => {
  const { apiConfig, updateApiConfig } = useAppStore();
  const blocks = normalizePromptBlocks(apiConfig.promptPreset);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);

  const commit = (next: PromptBlock[]) => {
    updateApiConfig({ promptPreset: next });
  };

  const moveBlock = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= blocks.length) return;
    const next = [...blocks];
    const [picked] = next.splice(index, 1);
    next.splice(target, 0, picked);
    commit(next);
  };

  const updateBlock = (id: string, patch: Partial<PromptBlock>) => {
    commit(blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  const addCustomBlock = () => {
    const newBlock: PromptBlock = {
      id: uid('blk'),
      name: '自定义提示块',
      kind: 'custom',
      role: 'system',
      enabled: true,
      content: '',
    };
    commit([...blocks, newBlock]);
  };

  const removeBlock = (id: string) => {
    commit(blocks.filter((b) => b.id !== id));
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const text = await file.text();
      const json = JSON.parse(text) as unknown;
      const parsed = parsePromptPresetJson(json);
      if (!parsed) {
        setError('无法识别该预设文件（支持 SillyTavern Chat Completion 预设 JSON 或本应用导出的预设）。');
        return;
      }
      commit(parsed.blocks);
      setNotice(`已导入预设，共 ${parsed.blocks.length} 个提示块（含 ${parsed.customCount} 个自定义块）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入预设失败');
    }
  };

  const handleExport = () => {
    downloadTextFile(
      exportPromptPresetJson(blocks),
      'starlore-prompt-preset.json',
      'application/json;charset=utf-8'
    );
    setNotice('已导出当前提示词预设');
  };

  const handleReset = () => {
    commit(DEFAULT_PROMPT_BLOCKS.map((b) => ({ ...b })));
    setNotice('已恢复默认提示词编排顺序');
  };

  const applyTemplate = (tplId: BuiltinPresetTemplateId) => {
    const tpl = BUILTIN_PRESET_TEMPLATES.find((t) => t.id === tplId);
    commit(buildPresetFromTemplate(tplId));
    setNotice(`已切换为「${tpl?.name ?? tplId}」预设模板`);
  };

  const appendReinforce = (id: QuickReinforceMeta['id']) => {
    const blk = createQuickReinforceBlock(id);
    if (blocks.some((b) => b.kind === 'custom' && b.name === blk.name)) {
      setNotice(`已存在「${blk.name}」，无需重复追加`);
      return;
    }
    commit([...blocks, blk]);
    setNotice(`已追加「${blk.name}」（保留原有预设不变）`);
  };

  return (
    <div className="space-y-3">
      <MobileDesktopHandoffBar />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 text-xs leading-relaxed text-fg-muted">
          拖拽或上下调整提示词拼接顺序；支持导入 SillyTavern 预设 JSON，并在任意位置插入破限词 / CoT 自定义块（支持全部宏变量）。
        </p>
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          <input
            ref={importRef}
            type="file"
            accept=".json,application/json"
            aria-label="导入提示词预设"
            onChange={(e) => void handleImport(e)}
            className="hidden"
          />
          <Button
            size="sm"
            icon={<Upload className="h-3.5 w-3.5" />}
            onClick={() => importRef.current?.click()}
            title="导入 SillyTavern 预设 JSON 或本应用预设"
          >
            导入预设
          </Button>
          <Button size="sm" icon={<Download className="h-3.5 w-3.5" />} onClick={handleExport}>
            导出
          </Button>
          <Button size="sm" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={handleReset}>
            默认
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={addCustomBlock}
          >
            新增块
          </Button>
        </div>
      </div>

      {notice && <Alert tone="success">{notice}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}

      {/* 内置场景模板一键切换 */}
      <div className="rounded-xl border border-line bg-inset p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-fg">场景预设模板（一键切换）</span>
          <span className="text-[11px] text-fg-subtle">支持 @D 深度插队与宏变量</span>
        </div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {BUILTIN_PRESET_TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => applyTemplate(tpl.id)}
              className="rounded-lg border border-line bg-surface px-2.5 py-2 text-left transition-colors hover:border-accent/60 hover:bg-raised cursor-pointer"
            >
              <div className="text-xs font-medium text-fg">{tpl.name}</div>
              <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-fg-muted">
                {tpl.description}
              </div>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-2">
          <span className="text-[11px] text-fg-subtle">一键追加强化块（不覆盖现有预设）：</span>
          {QUICK_REINFORCE_BLOCKS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => appendReinforce(item.id)}
              className="rounded-full border border-line bg-surface/80 px-2.5 py-0.5 text-[11px] text-fg-muted transition-colors hover:border-accent-line hover:text-fg cursor-pointer"
            >
              + {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        {blocks.map((block, index) => (
          <div
            key={block.id}
            draggable
            onDragStart={() => setDragIndex(index)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (dragIndex === null || dragIndex === index) return;
              const next = [...blocks];
              const [picked] = next.splice(dragIndex, 1);
              next.splice(index, 0, picked);
              setDragIndex(null);
              commit(next);
            }}
            onDragEnd={() => setDragIndex(null)}
            className="space-y-2 rounded-xl border border-line bg-raised p-2.5 transition-colors hover:border-line-strong"
          >
            <div className="space-y-1.5">
              {/* 第一行：拖拽手柄 / 开关 / 名称 / 类型徽标 / 上下移动与删除 */}
              <div className="flex items-center gap-1.5">
                <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-fg-subtle" />
                <label className="flex shrink-0 items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={block.enabled}
                    onChange={(e) => updateBlock(block.id, { enabled: e.target.checked })}
                    className="accent-accent"
                  />
                </label>

                {block.kind === 'custom' ? (
                  <Input
                    type="text"
                    value={block.name}
                    onChange={(e) => updateBlock(block.id, { name: e.target.value })}
                    className="min-w-0 flex-1 py-1 text-xs"
                    placeholder="自定义块名称"
                  />
                ) : (
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-fg">
                    {block.name}
                  </span>
                )}

                {block.kind === 'builtin' ? (
                  <Badge tone="info">内置</Badge>
                ) : (
                  <Badge tone="success">自定义</Badge>
                )}

                <div className="flex shrink-0 items-center gap-0.5">
                  <IconButton
                    size="icon-sm"
                    label="上移"
                    disabled={index === 0}
                    onClick={() => moveBlock(index, -1)}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </IconButton>

                  <IconButton
                    size="icon-sm"
                    label="下移"
                    disabled={index === blocks.length - 1}
                    onClick={() => moveBlock(index, 1)}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </IconButton>
                  {block.kind === 'custom' && (
                    <IconButton
                      size="icon-sm"
                      label="删除块"
                      onClick={() => removeBlock(block.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </IconButton>
                  )}
                </div>
              </div>

              {/* 第二行：角色与 @D 深度控制，手机端不挤压块名称 */}
              {!(block.kind === 'builtin' && block.builtinKey === 'chat_history') && (
                <div className="flex flex-wrap items-center gap-1.5 pl-6">
                  {!(block.kind === 'builtin' && block.builtinKey === 'chat_history') && (
                    <select
                      value={block.role}
                      onChange={(e) =>
                        updateBlock(block.id, {
                          role: e.target.value as PromptBlock['role'],
                        })
                      }
                      aria-label="消息角色"
                      className="rounded-lg border border-line bg-surface px-2 py-0.5 text-[11px] text-fg-muted focus:outline-none focus:border-accent"
                    >
                      <option value="system">System</option>
                      <option value="user">User</option>
                      <option value="assistant">Assistant</option>
                    </select>
                  )}

                  {block.kind === 'custom' && (
                    <>
                      <select
                        value={block.position === 'at_depth' ? 'at_depth' : 'default'}
                        onChange={(e) =>
                          updateBlock(block.id, {
                            position: e.target.value as 'default' | 'at_depth',
                            depth: block.depth ?? 4,
                          })
                        }
                        aria-label="注入位置"
                        title="列表顺序：按当前列表位置注入；@D 深度：按倒数消息深度插进对话历史"
                        className="rounded-lg border border-line bg-surface px-2 py-0.5 text-[11px] text-fg-muted focus:outline-none focus:border-accent"
                      >
                        <option value="default">按列表顺序</option>
                        <option value="at_depth">@D 插入深度</option>
                      </select>
                      {block.position === 'at_depth' && (
                        <label className="inline-flex items-center gap-1 text-[11px] text-fg-subtle">
                          <span>深度</span>
                          <input
                            type="number"
                            min={0}
                            max={99}
                            value={block.depth ?? 4}
                            onChange={(e) =>
                              updateBlock(block.id, {
                                depth: Math.max(0, Math.min(99, parseInt(e.target.value, 10) || 0)),
                              })
                            }
                            aria-label="插入深度"
                            title="倒数第 N 条消息之前（0 表示最新一条之后）"
                            className="w-12 rounded-lg border border-line bg-surface px-1.5 py-0.5 text-center text-[11px] text-fg focus:outline-none focus:border-accent"
                          />
                        </label>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {block.kind === 'custom' && (
              <Textarea
                rows={3}
                value={block.content ?? ''}
                onChange={(e) => updateBlock(block.id, { content: e.target.value })}
                placeholder="输入提示词正文（支持 {{char}}、{{user}}、{{getvar::...}}、{{roll:1d20}} 等宏）..."
                className="py-1.5 text-xs"
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
