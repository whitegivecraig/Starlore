import React from 'react';
import { Coins, Eye, Layers, ScrollText, Sparkles, TriangleAlert } from 'lucide-react';
import { Alert, Badge, Modal, SectionCard } from './ui/index.ts';
import { useContextPreview } from './chat/useContextPreview.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { diagnoseContextCost, estimateContextCost } from '../utils/contextDiagnostics.ts';
import type { PromptSectionStat } from '../utils/promptBuilder.ts';

interface ContextInspectorModalProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings: (tab: 'api' | 'worldbooks' | 'memory') => void;
}

const formatLimit = (limit: number, unit: string) =>
  Number.isFinite(limit) ? `${limit} ${unit}` : '不限';

/** 占比条：宽度按最大段归一，数字按实际值显示 */
const Bar: React.FC<{ value: number; max: number; tone?: 'accent' | 'muted' }> = ({
  value,
  max,
  tone = 'accent',
}) => {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-ink/[0.06]">
      <span
        className={`block h-full rounded-full ${tone === 'accent' ? 'bg-accent' : 'bg-fg-subtle'}`}
        style={{ width: `${pct}%` }}
      />
    </span>
  );
};

export const ContextInspectorModal: React.FC<ContextInspectorModalProps> = ({
  open,
  onClose,
  onOpenSettings,
}) => {
  const { apiConfig, activeSession, activeWorldbook } = useAppStore();
  const preview = useContextPreview();

  if (!preview) {
    return (
      <Modal
        open={open}
        onClose={onClose}
        title="本轮上下文透视"
        icon={<Eye className="h-4 w-4 text-accent" />}
        maxWidthClass="max-w-2xl"
        z={60}
      >
        <p className="text-xs text-fg-muted">当前没有可用的存档，无法估算上下文。</p>
      </Modal>
    );
  }

  const { breakdown, matchedEntries, budgetMode } = preview;
  const unit = budgetMode === 'tokens' ? 'token' : '字';
  const rows: PromptSectionStat[] = [
    ...breakdown.sections,
    {
      key: 'chat_history',
      label: '对话历史',
      chars: breakdown.history.chars,
      tokens: breakdown.history.tokens,
    },
  ];
  const maxTokens = Math.max(1, ...rows.map((r) => r.tokens));
  const worldbookTotalChars = activeWorldbook
    ? (activeWorldbook.globalLore?.length || 0) +
      activeWorldbook.entries.reduce((acc, e) => acc + e.title.length + e.content.length, 0)
    : 0;
  const cost = estimateContextCost({
    inputTokens: breakdown.total.tokens,
    apiConfig,
  });
  const diagnostics = diagnoseContextCost({
    preview,
    apiConfig,
    totalMessages: activeSession.messages.length,
    worldbookTotalChars,
  });
  const fmtUsd = (n: number) =>
    n <= 0 ? '$0.00' : n < 0.001 ? `$${n.toFixed(5)}` : `$${n.toFixed(4)}`;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="本轮上下文透视"
      subtitle="按当前对话历史估算；实际生成时桌面端的 RAG 会走 SQLite FTS5，召回结果可能略有出入。"
      icon={<Eye className="h-4 w-4 text-accent" />}
      maxWidthClass="max-w-2xl"
      z={60}
      closeLabel="关闭上下文透视"
      bodyClassName="space-y-3"
    >
      {/* 总览 */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl border border-line bg-raised px-2.5 py-2">
          <span className="block text-[10px] text-fg-subtle">总字符</span>
          <span className="text-sm font-semibold tabular-nums text-fg">
            {breakdown.total.chars}
          </span>
        </div>
        <div className="rounded-xl border border-line bg-raised px-2.5 py-2">
          <span className="block text-[10px] text-fg-subtle">总 Token</span>
          <span className="text-sm font-semibold tabular-nums text-fg">
            {breakdown.total.tokens}
          </span>
        </div>
        <div className="rounded-xl border border-line bg-raised px-2.5 py-2">
          <span className="block text-[10px] text-fg-subtle">预算模式</span>
          <span className="text-sm font-semibold text-fg">
            {budgetMode === 'tokens' ? 'Token' : '字符'}
          </span>
        </div>
        <div className="rounded-xl border border-line bg-raised px-2.5 py-2">
          <span className="block text-[10px] text-fg-subtle">历史裁掉</span>
          <span className="text-sm font-semibold tabular-nums text-fg">
            {breakdown.history.omitted}
          </span>
        </div>
      </div>

      {/* 花费估算与省流诊断 */}
      <SectionCard
        title="花费估算与省流诊断"
        icon={<Coins className="h-3.5 w-3.5" />}
        aside={<Badge tone={cost.isLocal ? 'success' : 'info'}>{cost.isLocal ? '本地 ¥0' : '云端估算'}</Badge>}
      >
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-muted">
            <span>{cost.tierLabel}</span>
            {!cost.isLocal && (
              <>
                <span>·</span>
                <span>
                  单轮约 <strong className="tabular-nums text-fg">{fmtUsd(cost.roundUsd)}</strong>
                </span>
                <span>·</span>
                <span>
                  按 100 轮估算{' '}
                  <strong className="tabular-nums text-fg">${cost.hundredRoundsUsd.toFixed(2)}</strong>
                </span>
              </>
            )}
          </div>
          <div className="space-y-1.5">
            {diagnostics.map((d) => (
              <Alert
                key={d.id}
                tone={d.severity === 'warn' ? 'warn' : d.severity === 'good' ? 'success' : 'info'}
                title={d.title}
                icon={
                  d.severity === 'warn' ? (
                    <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Sparkles className="mt-px h-3.5 w-3.5 shrink-0" />
                  )
                }
                action={
                  d.actionLabel && d.settingsTab ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenSettings(d.settingsTab!);
                      }}
                      className="cursor-pointer whitespace-nowrap text-[11px] underline"
                    >
                      {d.actionLabel}
                    </button>
                  ) : undefined
                }
              >
                {d.detail}
              </Alert>
            ))}
          </div>
        </div>
      </SectionCard>

      {/* 各段占比 */}
      <SectionCard title="各段占比" icon={<Layers className="h-3.5 w-3.5" />}>
        <ul className="space-y-2">
          {rows.map((row) => (
            <li key={row.key} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-fg">
                  <span className="truncate">{row.label}</span>
                  {row.atDepth && <Badge tone="info">@D 深度插入</Badge>}
                </span>
                <span className="shrink-0 text-[11px] tabular-nums text-fg-subtle">
                  {row.tokens} token · {row.chars} 字
                </span>
              </div>
              <Bar value={row.tokens} max={maxTokens} />
            </li>
          ))}
        </ul>
      </SectionCard>

      {/* 世界书 */}
      <SectionCard
        title="世界书"
        icon={<ScrollText className="h-3.5 w-3.5" />}
        aside={
          <button
            type="button"
            onClick={() => onOpenSettings('worldbooks')}
            className="cursor-pointer text-[11px] text-accent hover:underline"
          >
            去调整
          </button>
        }
      >
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-muted">
          <span>
            命中 <strong className="text-fg">{breakdown.worldbook.matched}</strong> 条
          </span>
          <span>·</span>
          <span>
            实际注入 <strong className="text-fg">{matchedEntries.length}</strong> 条
          </span>
          <span>·</span>
          <span>
            占用 {breakdown.worldbook.used} / {formatLimit(breakdown.worldbook.budget, unit)}
          </span>
        </div>

        {matchedEntries.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {matchedEntries.map((title) => (
              <Badge key={title} tone="success">
                {title}
              </Badge>
            ))}
          </div>
        )}

        {breakdown.worldbook.droppedTitles.length > 0 && (
          <Alert
            tone="warn"
            title={`有 ${breakdown.worldbook.droppedTitles.length} 条设定因预算被裁掉`}
            icon={<TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" />}
            action={
              <button
                type="button"
                onClick={() => onOpenSettings('api')}
                className="cursor-pointer whitespace-nowrap text-[11px] underline"
              >
                调预算
              </button>
            }
          >
            <div className="mt-1 flex flex-wrap gap-1">
              {breakdown.worldbook.droppedTitles.map((title) => (
                <Badge key={title} tone="warn">
                  {title}
                </Badge>
              ))}
            </div>
          </Alert>
        )}
      </SectionCard>

      {/* 历史与 RAG */}
      <SectionCard title="对话历史与记忆召回">
        <div className="space-y-1 text-[11px] leading-relaxed text-fg-muted">
          <div>
            送进模型的历史：<strong className="text-fg">{breakdown.history.kept}</strong> 条，
            占用 {breakdown.history.chars} 字 / {breakdown.history.tokens} token，
            上限 {formatLimit(breakdown.history.limit, unit)}
          </div>
          <div>
            被裁掉的历史：<strong className="text-fg">{breakdown.history.omitted}</strong> 条
            {!breakdown.rag.configured
              ? '，RAG 已在设置中关闭'
              : breakdown.rag.enabled
                ? (
                    <>
                      ，RAG 捞回 <strong className="text-fg">{breakdown.rag.hits}</strong> 条
                    </>
                  )
                : '，本轮无需 RAG 召回'}
          </div>
          {breakdown.history.omitted > 0 && !breakdown.rag.configured && (
            <button
              type="button"
              onClick={() => onOpenSettings('memory')}
              className="cursor-pointer text-accent hover:underline"
            >
              去「剧情记忆」打开 RAG →
            </button>
          )}
        </div>
      </SectionCard>
    </Modal>
  );
};

export default ContextInspectorModal;
