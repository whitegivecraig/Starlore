import React from 'react';
import { RefreshCw, Save, Sparkles, Trash2 } from 'lucide-react';
import type { SessionSummary } from '../../types/index.ts';
import { Badge, Button, IconButton, Textarea } from '../ui/index.ts';

interface SummaryCardListProps {
  items: SessionSummary[];
  summaryLimit: number;
  editingId: string | null;
  editingText: string;
  refiningId: string | null;
  busy: boolean;
  onStartEdit: (summary: SessionSummary) => void;
  onChangeEditText: (text: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: (summary: SessionSummary) => void;
  onRefine: (summary: SessionSummary) => void;
  onToggleShareable: (id: string, shareable: boolean) => void;
  onDelete: (id: string) => void;
}

/** 本存档摘要卡片列表：支持独立分段展示、手工编辑与单条 AI 提炼压缩 */
export const SummaryCardList: React.FC<SummaryCardListProps> = ({
  items,
  summaryLimit,
  editingId,
  editingText,
  refiningId,
  busy,
  onStartEdit,
  onChangeEditText,
  onCancelEdit,
  onSaveEdit,
  onRefine,
  onToggleShareable,
  onDelete,
}) => {
  if (items.length === 0) {
    return (
      <p className="rounded-[var(--radius-control)] border border-dashed border-line px-3 py-3 text-[11px] text-fg-subtle">
        还没有幕志。点「立即封存一幕」把这段剧情固化成长期记忆。
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {items.map((summary) => {
        const isRefining = refiningId === summary.id;
        const nearLimit = summary.content.length >= Math.round(summaryLimit * 0.85);
        return (
          <div
            key={summary.id}
            className="space-y-2 rounded-[var(--radius-control)] border border-line bg-inset p-2.5"
          >
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-muted">
              <span>{new Date(summary.createdAt).toLocaleString()}</span>
              <span className="text-fg-subtle">
                第 {summary.fromIndex}–{summary.toIndex} 条
              </span>
              <span className="text-fg-subtle">
                {summary.source === 'manual' ? '手动总结' : '自动总结'}
              </span>
              {summary.kind === 'episode' ? (
                <Badge tone="info">幕志</Badge>
              ) : (
                <Badge tone="neutral">旧版摘要</Badge>
              )}
              <span
                className={`tabular-nums ${nearLimit ? 'text-warn-fg font-medium' : 'text-fg-subtle'}`}
              >
                {summary.content.length} 字
              </span>
              <label className="ml-auto flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={summary.shareable}
                  onChange={(e) => onToggleShareable(summary.id, e.target.checked)}
                  className="accent-accent"
                  title="关掉后这份摘要不再传给同世界观的其他存档"
                />
                允许共享
              </label>
              <IconButton
                size="icon-sm"
                label="删除这条摘要"
                onClick={() => onDelete(summary.id)}
              >
                <Trash2 className="h-3 w-3" />
              </IconButton>
            </div>
            {editingId === summary.id ? (
              <>
                <Textarea
                  rows={8}
                  value={editingText}
                  onChange={(e) => onChangeEditText(e.target.value)}
                  className="text-[11px]"
                />
                <div className="flex justify-end gap-1.5">
                  <Button size="xs" onClick={onCancelEdit}>
                    取消
                  </Button>
                  <Button
                    size="xs"
                    variant="primary"
                    icon={<Save className="h-3 w-3" />}
                    onClick={() => onSaveEdit(summary)}
                  >
                    保存
                  </Button>
                </div>
              </>
            ) : (
              <>
                <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-fg-muted">
                  {summary.content}
                </pre>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="xs" onClick={() => onStartEdit(summary)}>
                    编辑
                  </Button>
                  <Button
                    size="xs"
                    variant={nearLimit ? 'accent-soft' : 'ghost'}
                    disabled={busy || refiningId !== null}
                    icon={
                      isRefining ? (
                        <RefreshCw className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )
                    }
                    title="让模型按当前字数上限进一步语义提炼压缩，保留关键事件并去掉冗余描写"
                    onClick={() => onRefine(summary)}
                  >
                    {isRefining ? '提炼中…' : 'AI 提炼'}
                  </Button>
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
};
