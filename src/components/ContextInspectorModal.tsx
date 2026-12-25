import React, { useMemo, useState } from 'react';
import { Coins, Eye, Layers, ScrollText, Sparkles, TriangleAlert } from 'lucide-react';
import { Alert, Badge, Button, Modal, SectionCard, Select } from './ui/index.ts';
import { cn } from './ui/cn.ts';
import { useContextPreview } from './chat/useContextPreview.ts';
import { PricingTimeline } from './PricingTimeline.tsx';
import { ContextDiagnosticAction } from './ContextDiagnosticAction.tsx';
import { FourSegmentBudgetCard } from './FourSegmentBudgetCard.tsx';
import { useAppActions, useAppConfig, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import {
  diagnoseContextCost,
  estimateContextCost,
} from '../utils/contextDiagnostics.ts';
import { formatMinuteOfDay, formatWindowRange, localMinuteOfDay } from '../utils/pricingClock.ts';
import { usePricingPhase } from '../hooks/usePricingPhase.ts';
import {
  partitionMessagesByVisibility,
  setCharacterKnown,
} from '../utils/worldState.ts';
import type { PromptSectionStat } from '../utils/promptBuilder.ts';

interface ContextInspectorModalProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings: (tab: 'api' | 'worldbooks' | 'memory') => void;
}

const formatLimit = (limit: number, unit: string) =>
  Number.isFinite(limit) ? `${limit} ${unit}` : '不限';

/** 消息预览：压平空白并截断，避免长文撑破透视面板 */
const previewOf = (content: string) =>
  content.replace(/\s+/g, ' ').trim().slice(0, 48) || '（空消息）';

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
  const config = useAppConfig();
  const entities = useAppEntities();
  const sessionsSlice = useAppSessions();
  const actions = useAppActions();
  const apiConfig = config.apiConfig;
  const activeSession = sessionsSlice.activeSession;
  const activeWorldbook = entities.activeWorldbook;
  const activeCharacter = entities.activeCharacter;
  const activeSessionCast = entities.activeSessionCast;
  const setMessageVisibility = actions.setMessageVisibility;
  const preview = useContextPreview();
  // 峰谷状态：本地推理或未收录错峰价的模型拿到的是 null，后面整块不渲染
  const { pricing, phase: phaseNow, now: nowMs } = usePricingPhase(apiConfig);

  // 战争迷雾透视：按角色切出「已知 vs 被隔离」，勾选后批量修正知情范围
  const [fogCharacterId, setFogCharacterId] = useState('');
  const [fogMode, setFogMode] = useState<'isolated' | 'known'>('isolated');
  const [fogPicked, setFogPicked] = useState<string[]>([]);
  /** 一键把本地小上下文模型收紧到安全窗口（由诊断卡片携带具体数值） */
  const applyContextWindowPreset = (preset: { contextWindow: number; maxTokens: number }) => {
    actions.updateApiConfig({ contextWindow: preset.contextWindow, maxTokens: preset.maxTokens });
  };

  const fogChoices = useMemo(() => {
    const out: Array<{ id: string; name: string }> = [];
    const push = (id?: string, name?: string) => {
      if (!id || !name || out.some((c) => c.id === id)) return;
      out.push({ id, name });
    };
    push(activeCharacter.id, activeCharacter.name);
    activeSessionCast.forEach((c) => push(c.id, c.name));
    return out;
  }, [activeCharacter, activeSessionCast]);

  const currentFogId = fogCharacterId || fogChoices[0]?.id || '';
  const fogPartition = useMemo(
    () => partitionMessagesByVisibility(activeSession.messages, currentFogId),
    [activeSession.messages, currentFogId]
  );
  /** 「全场公开」换算成白名单时要排除谁：本存档真正登场过的角色 */
  const fogKnownIds = useMemo(() => {
    const ids = new Set<string>(fogChoices.map((c) => c.id));
    activeSession.messages.forEach((m) => {
      if (m.speakerId) ids.add(m.speakerId);
      if (m.personaId) ids.add(m.personaId);
    });
    (activeSession.worldState?.presentCharacterIds ?? []).forEach((id) => ids.add(id));
    return Array.from(ids);
  }, [fogChoices, activeSession.messages, activeSession.worldState]);

  const fogRows = (fogMode === 'isolated' ? fogPartition.isolatedIds : fogPartition.visibleIds)
    .map((id) => activeSession.messages.find((m) => m.id === id))
    .filter((m): m is NonNullable<typeof m> => !!m);

  const applyFog = (mode: 'known' | 'hidden' | 'public') => {
    if (fogPicked.length === 0) return;
    for (const messageId of fogPicked) {
      const msg = activeSession.messages.find((m) => m.id === messageId);
      if (!msg) continue;
      const next =
        mode === 'public'
          ? undefined
          : setCharacterKnown({
              visibleTo: msg.visibleToCharacterIds,
              characterId: currentFogId,
              known: mode === 'known',
              allCharacterIds: fogKnownIds,
            });
      setMessageVisibility(activeSession.id, messageId, next);
    }
    setFogPicked([]);
  };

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
    now: nowMs,
  });
  const diagnostics = diagnoseContextCost({
    preview,
    apiConfig,
    totalMessages: activeSession.messages.length,
    worldbookTotalChars,
  });
  const fmtUsd = (n: number) =>
    n <= 0 ? '$0.00' : n < 0.001 ? `$${n.toFixed(5)}` : `$${n.toFixed(4)}`;
  const windowsText = (pricing?.peakWindows ?? []).map(formatWindowRange).join('、');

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
          <span className="block text-[11px] text-fg-subtle">总字符</span>
          <span className="text-sm font-semibold tabular-nums text-fg">
            {breakdown.total.chars}
          </span>
        </div>
        <div className="rounded-xl border border-line bg-raised px-2.5 py-2">
          <span className="block text-[11px] text-fg-subtle">总 Token</span>
          <span className="text-sm font-semibold tabular-nums text-fg">
            {breakdown.total.tokens}
          </span>
        </div>
        <div className="rounded-xl border border-line bg-raised px-2.5 py-2">
          <span className="block text-[11px] text-fg-subtle">预算模式</span>
          <span className="text-sm font-semibold text-fg">
            {budgetMode === 'tokens' ? 'Token' : '字符'}
          </span>
        </div>
        <div className="rounded-xl border border-line bg-raised px-2.5 py-2">
          <span className="block text-[11px] text-fg-subtle">历史裁掉</span>
          <span className="text-sm font-semibold tabular-nums text-fg">
            {breakdown.history.omitted}
          </span>
        </div>
      </div>

      <FourSegmentBudgetCard breakdown={breakdown} totalCharsBudget={apiConfig.maxPromptChars ?? Math.max(10500, breakdown.total.chars)} />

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

          {/* 峰谷分时：把「现在发」和「等到谷时发」的差价摊开 */}
          {cost.peakOffPeak && pricing && phaseNow && (
            <div className="space-y-1.5 rounded-lg border border-line bg-raised px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-fg-muted">
                <span
                  className={cn(
                    'inline-flex items-center rounded-full px-1.5 py-0.5 text-[11px] font-medium',
                    phaseNow.phase === 'offpeak'
                      ? 'bg-success-soft text-success-fg'
                      : 'bg-hover text-fg-subtle'
                  )}
                >
                  {phaseNow.phase === 'offpeak' ? `${phaseNow.label}计费中` : '标准价计费中'}
                </span>
                <span>
                  谷时{' '}
                  <strong className="tabular-nums text-fg">
                    {fmtUsd(cost.peakOffPeak.offPeakRound)}
                  </strong>
                </span>
                <span>·</span>
                <span>
                  峰时{' '}
                  <strong className="tabular-nums text-fg">
                    {fmtUsd(cost.peakOffPeak.peakRound)}
                  </strong>
                </span>
                {phaseNow.phase === 'offpeak' && (
                  <span className="text-success-fg">
                    本轮已省 {fmtUsd(cost.peakOffPeak.savedRound)}
                  </span>
                )}
              </div>
              <PricingTimeline
                peakWindows={pricing.peakWindows ?? []}
                nowMinute={localMinuteOfDay(nowMs)}
              />
              <p className="text-[11px] leading-relaxed text-fg-subtle">
                按本地时间 {formatMinuteOfDay(localMinuteOfDay(nowMs))}（本机时区）判峰谷
                {windowsText ? `，高峰 ${windowsText}，其余时间谷时半价` : ''} · 价目更新于 {pricing.updatedAt}
              </p>
            </div>
          )}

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
                  <ContextDiagnosticAction
                    diagnostic={d}
                    onClose={onClose}
                    onOpenSettings={onOpenSettings}
                    onApplyPreset={applyContextWindowPreset}
                  />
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
          {breakdown.memoryStats && (
            <div>不可变幕志 注入 <strong className="text-fg">{breakdown.memoryStats.injectedEpisodes}/{breakdown.memoryStats.episodeCount}</strong> 幕 · 活跃事实 <strong className="text-fg">{breakdown.memoryStats.activeFactCount}</strong> 条（置顶 {breakdown.memoryStats.pinnedFactCount} · 本轮触发 {breakdown.memoryStats.triggeredFactCount}）</div>
          )}
        </div>
      </SectionCard>

      {/* 战争迷雾：谁知道了什么，可勾选批量修正 */}
      <SectionCard
        title="战争迷雾（知情范围）"
        icon={<Eye className="h-3.5 w-3.5" />}
        aside={
          <Badge tone={fogPartition.isolatedIds.length > 0 ? 'warn' : 'success'}>
            {fogPartition.isolatedIds.length} 条对 TA 隔离
          </Badge>
        }
      >
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={currentFogId}
              onChange={(e) => {
                setFogCharacterId(e.target.value);
                setFogPicked([]);
              }}
              aria-label="选择要检查知情范围的角色"
              className="max-w-[200px]"
            >
              {fogChoices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <div className="flex items-center gap-1">
              <Button
                size="xs"
                variant={fogMode === 'isolated' ? 'primary' : 'ghost'}
                onClick={() => {
                  setFogMode('isolated');
                  setFogPicked([]);
                }}
              >
                被隔离 {fogPartition.isolatedIds.length}
              </Button>
              <Button
                size="xs"
                variant={fogMode === 'known' ? 'primary' : 'ghost'}
                onClick={() => {
                  setFogMode('known');
                  setFogPicked([]);
                }}
              >
                已知 {fogPartition.visibleIds.length}
              </Button>
            </div>
          </div>
          <p className="text-[11px] leading-relaxed text-fg-muted">
            「被隔离」= 这些消息不会进入 TA 的上下文；系统旁白与导演指令默认对所有人可见。
          </p>

          <div className="max-h-52 space-y-0.5 overflow-y-auto rounded-[var(--radius-control)] border border-line/70 bg-inset/40 p-1.5">
            {fogRows.length === 0 ? (
              <p className="px-1.5 py-2 text-[11px] text-fg-subtle">
                {fogMode === 'isolated' ? '当前没有对 TA 隔离的消息。' : '当前没有消息。'}
              </p>
            ) : (
              fogRows.map((m) => {
                const checked = fogPicked.includes(m.id);
                return (
                  <label
                    key={m.id}
                    className={cn(
                      'flex cursor-pointer items-start gap-2 rounded-lg px-1.5 py-1 text-[11px] transition-colors hover:bg-hover/50',
                      checked && 'bg-accent/10'
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setFogPicked((prev) =>
                          e.target.checked ? [...prev, m.id] : prev.filter((id) => id !== m.id)
                        )
                      }
                      className="mt-0.5 accent-accent"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11px] text-fg-subtle">
                        {m.kind === 'directive'
                          ? '导演指令'
                          : m.role === 'user'
                            ? m.personaName || '玩家'
                            : m.speakerName || activeCharacter.name}
                        {' · '}
                        {m.visibleToCharacterIds && m.visibleToCharacterIds.length > 0
                          ? `仅 ${m.visibleToCharacterIds.length} 人知情`
                          : '全场公开'}
                      </span>
                      <span className="block truncate text-fg">{previewOf(m.content)}</span>
                    </span>
                  </label>
                );
              })
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setFogPicked(fogRows.map((m) => m.id))}
              disabled={fogRows.length === 0}
            >
              全选
            </Button>
            <Button size="xs" disabled={fogPicked.length === 0} onClick={() => applyFog('known')}>
              让 TA 知情
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={fogPicked.length === 0}
              onClick={() => applyFog('hidden')}
            >
              对 TA 保密
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={fogPicked.length === 0}
              onClick={() => applyFog('public')}
            >
              设为全场公开
            </Button>
            <span className="text-[11px] text-fg-subtle">已选 {fogPicked.length} 条</span>
          </div>
        </div>
      </SectionCard>
    </Modal>
  );
};

export default ContextInspectorModal;
