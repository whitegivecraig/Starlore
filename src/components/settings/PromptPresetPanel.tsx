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
import { useAppStore } from '../../store/useAppStore';
import { uid } from '../../utils/id';
import {
  DEFAULT_PROMPT_BLOCKS,
  exportPromptPresetJson,
  normalizePromptBlocks,
  parsePromptPresetJson,
  type PromptBlock,
} from '../../utils/promptPreset';
import { Alert, Badge, Button, IconButton, Input, Textarea } from '../ui';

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
    const json = exportPromptPresetJson(blocks);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'starlore-prompt-preset.json';
    a.click();
    URL.revokeObjectURL(url);
    setNotice('已导出当前提示词预设');
  };

  const handleReset = () => {
    commit(DEFAULT_PROMPT_BLOCKS.map((b) => ({ ...b })));
    setNotice('已恢复默认提示词编排顺序');
  };

  return (
    <div className="space-y-3">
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
            <div className="flex items-center gap-2">
              <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-fg-subtle" />
              <label className="flex shrink-0 items-center gap-1.5 cursor-pointer">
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
                  className="flex-1 py-1 text-xs"
                  placeholder="自定义块名称"
                />
              ) : (
                <span className="flex-1 truncate text-xs font-medium text-fg">
                  {block.name}
                </span>
              )}

              {block.kind === 'builtin' ? (
                <Badge tone="info">内置</Badge>
              ) : (
                <Badge tone="success">自定义</Badge>
              )}

              {!(block.kind === 'builtin' && block.builtinKey === 'chat_history') && (
                <select
                  value={block.role}
                  onChange={(e) =>
                    updateBlock(block.id, {
                      role: e.target.value as PromptBlock['role'],
                    })
                  }
                  aria-label="消息角色"
                  className="rounded-lg border border-line bg-surface px-1.5 py-0.5 text-[11px] text-fg-muted focus:outline-none focus:border-accent"
                >
                  <option value="system">System</option>
                  <option value="user">User</option>
                  <option value="assistant">Assistant</option>
                </select>
              )}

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
