import React, { useEffect, useState } from 'react';
import { Brain, Database, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import type { SessionSummary } from '../../types/index.ts';
import {
  fetchEmbeddings,
  getMemoryDbStats,
  isNativeMemoryDbAvailable,
  type MemoryDbStats,
} from '../../utils/hybridMemory.ts';
import {
  CHRONICLE_CHAR_LIMIT,
  foldOlderSummaries,
  inspectWorldMemory,
  latestSummaryOf,
  pendingSummaryStats,
  resolveSummaryCharLimit,
  SUMMARY_CHAR_LIMIT_MAX,
  SUMMARY_CHAR_LIMIT_MIN,
  type WorldMemoryItem,
  type WorldMemorySkipReason,
  type WorldMemorySkippedItem,
  summarizeSession,
} from '../../utils/sessionMemory.ts';
import { releaseAutoTask, tryAcquireAutoTask } from '../../utils/autoTaskLock.ts';
import { Alert, Badge, Button, Field, IconButton, Input, Range, Switch, Textarea } from '../ui/index.ts';

/**
 * 记忆管理：手动/自动摘要、摘要管理与世界观共享记忆。
 * 摘要是「已经发生过的事实」，生成时被注入提示词，用来对抗长剧情的人设漂移。
 */

/** 时间线快捷预设：序数 + 对应的默认时期标签 */
const TIMELINE_PRESETS = [
  { label: '前传 (-10)', order: -10, era: '前传' },
  { label: '主线 (0)', order: 0, era: '主线' },
  { label: '后日谈 (+10)', order: 10, era: '后日谈' },
] as const;
const PRESET_ERA_SET = new Set<string>(TIMELINE_PRESETS.map((p) => p.era));
export const MemoryPanel: React.FC = () => {
  const {
    activeSession,
    activeWorldbook,
    sessions,
    characters,
    worldbooks,
    summaries,
    apiConfig,
    addSummary,
    updateSummary,
    deleteSummary,
    upsertWorldbook,
    updateApiConfig,
    updateSessionMeta,
    switchSession,
  } = useAppStore();

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [dbStats, setDbStats] = useState<MemoryDbStats | null>(null);
  const [embTesting, setEmbTesting] = useState(false);
  const [embTestMsg, setEmbTestMsg] = useState<string | null>(null);
  /** 时间线锚点的本地草稿（按存档 id 存）：输入过程中不写 store，失焦才落库 */
  const [timelineDraftMap, setTimelineDraftMap] = useState<
    Record<string, { order: string; era: string }>
  >({});

  const hasNativeDb = isNativeMemoryDbAvailable();

  useEffect(() => {
    let alive = true;
    if (!hasNativeDb) return;
    void getMemoryDbStats(activeSession.id).then((st) => {
      if (alive) setDbStats(st);
    });
    return () => {
      alive = false;
    };
  }, [activeSession.id, hasNativeDb]);

  // 切换存档时按 id 取各自的草稿；没有草稿则用存档里的锚点做初值，
  // 输入过程中只改本地草稿（不同步到 store），失焦才提交。
  const timelineDraft = timelineDraftMap[activeSession.id] ?? {
    order: activeSession.timelineOrder != null ? String(activeSession.timelineOrder) : '',
    era: activeSession.timelineEra ?? '',
  };
  const updateTimelineDraft = (patch: Partial<{ order: string; era: string }>) => {
    setTimelineDraftMap((prev) => ({
      ...prev,
      [activeSession.id]: { ...timelineDraft, ...patch },
    }));
  };

  /** 失焦提交后清掉本地草稿，输入框立即回显 store 里清洗/裁剪后的值 */
  const clearTimelineDraft = () => {
    setTimelineDraftMap((prev) => {
      if (!(activeSession.id in prev)) return prev;
      const next = { ...prev };
      delete next[activeSession.id];
      return next;
    });
  };

  const commitTimelineDraft = () => {
    const orderRaw = timelineDraft.order.trim();
    const order = orderRaw === '' ? undefined : Number(orderRaw);
    const eraRaw = timelineDraft.era.trim();
    const eraChars = Array.from(eraRaw);
    updateSessionMeta(activeSession.id, {
      timelineOrder:
        orderRaw !== '' && Number.isFinite(order) ? (order as number) : undefined,
      timelineEra:
        eraChars.length > 30 ? eraChars.slice(0, 30).join('') : eraRaw || undefined,
    });
    clearTimelineDraft();
  };

  /** 快捷预设：直接写序数；默认标签随预设切换，玩家自定义标签则保留只改序数 */
  const applyTimelinePreset = (order: number, fallbackEra: string) => {
    const draftEra = timelineDraft.era.trim();
    const era = draftEra && !PRESET_ERA_SET.has(draftEra) ? draftEra : fallbackEra;
    updateSessionMeta(activeSession.id, { timelineOrder: order, timelineEra: era });
    clearTimelineDraft();
  };

  const clearTimelineAnchor = () => {
    updateSessionMeta(activeSession.id, {
      timelineOrder: undefined,
      timelineEra: undefined,
    });
    clearTimelineDraft();
  };

  const hasTimelineAnchor =
    activeSession.timelineOrder != null ||
    !!activeSession.timelineEra ||
    timelineDraft.order.trim() !== '' ||
    timelineDraft.era.trim() !== '';

  /** 同世界观下其他存档已设的纪年序数（升序），用来提示时间线的相对位置 */
  const sameWorldTimeline = activeWorldbook
    ? sessions
        .filter(
          (s) =>
            s.id !== activeSession.id &&
            s.worldbookId === activeWorldbook.id &&
            typeof s.timelineOrder === 'number'
        )
        .sort((a, b) => (a.timelineOrder ?? 0) - (b.timelineOrder ?? 0))
    : [];

  const stats = pendingSummaryStats(activeSession, summaries);
  const own = summaries
    .filter((s) => s.sessionId === activeSession.id)
    .sort((a, b) => b.createdAt - a.createdAt);
  const main = characters.find((c) => c.id === activeSession.characterId);
  const cast = (activeSession.castIds ?? [])
    .map((id) => characters.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => !!c && c.id !== main?.id);
  const summaryLimit = resolveSummaryCharLimit(apiConfig.summaryCharLimit);
  /** 玩家手写的共享编年史实时字数（与注入裁剪用同一套长度口径） */
  const chronicleLen = activeWorldbook?.chronicle?.length ?? 0;

  const handleSummarize = async () => {
    if (busy) return;
    if (!apiConfig.model.trim() && !apiConfig.apiKey.trim()) {
      setError('还没配置模型：请先在「模型与数据」里连上本地服务或填入 API Key');
      return;
    }
    const fresh = pendingSummaryStats(activeSession, summaries);
    const usePending = fresh.count > 0;
    const messages = usePending ? fresh.messages : activeSession.messages.slice(-12);
    const fromIndex = usePending
      ? fresh.firstIndex
      : Math.max(0, activeSession.messages.length - messages.length);
    if (messages.length === 0) {
      setError('这段剧情还没有可总结的对话');
      return;
    }
    // 和自动总结共用同一把锁：并发跑两轮会生成两份区间重叠的重复摘要
    if (!tryAcquireAutoTask('session-summary')) {
      setNotice('自动总结正在进行，等它结束后可以再手动补一轮');
      return;
    }
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const draft = await summarizeSession({
        apiConfig,
        session: activeSession,
        character: main,
        cast,
        previousSummary: fresh.latest,
        messages,
        fromIndex,
      });
      // 待总结队列走增量水位；「重总结最近 12 条」时旧摘要本就覆盖到末尾，区间仍算到最新一条
      const rangeEnd = usePending ? draft.toIndex : activeSession.messages.length;
      addSummary({
        sessionId: activeSession.id,
        fromIndex: draft.fromIndex,
        toIndex: rangeEnd,
        messageCount: rangeEnd,
        content: draft.content,
        source: 'manual',
        // 沿用上一份摘要的共享开关：玩家明确关掉共享的存档，补总结不该偷偷重新开放
        shareable: fresh.latest ? fresh.latest.shareable : true,
      });
      // 增量：一次只覆盖预算内的剧情，剩下的提示用户再点一次继续
      const remaining = usePending
        ? activeSession.messages.slice(draft.toIndex).filter((m) => m.content.trim()).length
        : 0;
      setNotice(
        `总结完成：已覆盖 ${draft.covered} 条剧情` +
          (remaining > 0 ? `，还有 ${remaining} 条待总结，可再次点击继续` : '') +
          (draft.truncated ? '（模型长度上限内已尽量精简）' : '，新的长期记忆会在下一次回复开始生效')
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '总结失败');
    } finally {
      setBusy(false);
      releaseAutoTask('session-summary');
    }
  };

  const saveEdit = (summary: SessionSummary) => {
    if (editingText.trim()) {
      updateSummary(summary.id, { content: editingText.trim() });
      setNotice('摘要已更新');
    }
    setEditingId(null);
  };

  // 方案 V：直接复用提示词侧的同一套检测，UI 展示的与实际注入的完全一致
  const worldMemoryInfo = activeWorldbook
    ? inspectWorldMemory({
        worldbook: activeWorldbook,
        sessions,
        summaries,
        currentSessionId: activeSession.id,
        characters,
      })
    : null;

  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  /** 两个存档共同拥有的角色名（候选侧按 id 去重）：用于标注「这段背景里有哪些老熟人」 */
  const commonCharacterNames = (otherId: string): string[] => {
    const other = sessionById.get(otherId);
    if (!other) return [];
    const mine = new Set(
      [activeSession.characterId, ...(activeSession.castIds ?? [])].filter(Boolean)
    );
    return [...new Set([other.characterId, ...(other.castIds ?? [])])]
      .filter((id) => !!id && mine.has(id))
      .map((id) => characters.find((c) => c.id === id)?.name)
      .filter((name): name is string => !!name);
  };

  const sessionWorldbook = activeSession.worldbookId
    ? worldbooks.find((w) => w.id === activeSession.worldbookId)
    : undefined;
  const characterWorldbook = main?.worldbookId
    ? worldbooks.find((w) => w.id === main.worldbookId)
    : undefined;
  const crossWorldbook =
    !!sessionWorldbook &&
    !!characterWorldbook &&
    sessionWorldbook.id !== characterWorldbook.id;

  const relationLabel: Record<WorldMemoryItem['relation'], string> = {
    past: '往事',
    same: '同时间线',
    future: '未来',
    unknown: '时间未定',
  };
  const skipReasonLabel: Record<WorldMemorySkipReason, string> = {
    future_timeline: '未来时间线，已防剧透拦截',
    over_budget: '超出 2600 字总预算',
    over_session_limit: '超出 4 个存档上限',
    not_shareable: '摘要未开启共享',
    share_memory_off: '世界书总开关未开',
    no_summary: '没有可用摘要',
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
          <Brain className="h-4 w-4 text-accent" />
          剧情记忆与人设防漂移
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-fg-muted">
          长对话里模型只看最近若干条消息，早期的性格设定和关键事件容易被冲淡。
          定期把剧情压成摘要、随每次生成一起带上，能让角色和世界保持一致。
        </p>
      </div>

      {apiConfig.autoSummary !== true && (
        <Alert
          tone="info"
          action={
            <Button size="xs" variant="info" onClick={() => updateApiConfig({ autoSummary: true })}>
              开启自动总结
            </Button>
          }
        >
          为避免后台悄悄消耗按量付费 API 额度，<b>长剧情自动总结</b>已默认关闭。你可以随时点右侧一键开启（推荐配合旁路小模型使用），或在下方手动点「立即总结」。
        </Alert>
      )}

      {notice && <Alert tone="success">{notice}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}

      <section className="space-y-2 rounded-xl border border-line bg-raised p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-medium text-fg">纯前端 RAG 历史记忆检索</div>
            <p className="mt-0.5 text-[11px] text-fg-subtle">
              对话超出上下文窗口时，自动从被裁剪的早期消息里按关键词与双字词频捞回最相关片段（零外部依赖）。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <label className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] text-fg-muted">
              条数
              <select
                value={apiConfig.ragTopK ?? 3}
                onChange={(e) => updateApiConfig({ ragTopK: Number(e.target.value) || 3 })}
                disabled={apiConfig.enableRag === false}
                className="rounded-lg border border-line bg-surface px-1.5 py-0.5 text-[11px] text-fg focus:outline-none focus:border-accent"
              >
                {[1, 2, 3, 5, 8].map((n) => (
                  <option key={n} value={n}>
                    {n} 条
                  </option>
                ))}
              </select>
            </label>
            <Switch
              checked={apiConfig.enableRag !== false}
              onChange={(checked) => updateApiConfig({ enableRag: checked })}
              label="启用 RAG 检索"
            />
          </div>
        </div>
      </section>

      <section className="space-y-2 rounded-xl border border-line bg-raised p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-medium text-fg">
            本存档摘要
            <span className="ml-1.5 text-[11px] font-normal text-fg-subtle">
              已总结至第 {stats.latest?.toIndex ?? 0} 条 · 待总结 {stats.count} 条新消息
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {own.length >= 4 && (
              <Button
                size="xs"
                onClick={() => {
                  const { archive, removeIds } = foldOlderSummaries(
                    summaries,
                    activeSession.id,
                    2,
                    summaryLimit
                  );
                  if (!archive || removeIds.length === 0) return;
                  for (const id of removeIds) deleteSummary(id);
                  addSummary(archive);
                  setNotice(`已将早期 ${removeIds.length} 份摘要折叠为 1 份「往期幕纲要」（保留最近 2 份完整摘要）`);
                }}
                title="把较早的多份历史摘要合并为 1 份幕纲要，节省上下文空间"
              >
                折叠早期摘要（{own.length}）
              </Button>
            )}
            <Button
              size="xs"
              variant="primary"
              icon={
                busy ? (
                  <RefreshCw className="h-3 w-3 animate-spin" />
                ) : (
                  <Plus className="h-3 w-3" />
                )
              }
              disabled={busy}
              onClick={() => void handleSummarize()}
            >
              {busy ? '总结中…' : '立即总结'}
            </Button>
          </div>
        </div>
        <p className="text-[11px] leading-relaxed text-fg-subtle">
          自动总结在「设置 → 模型与数据 → 生成参数」里开关，默认每攒 30 条新消息、且你停下来之后自动跑一次。
        </p>

        <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-fg">摘要字数上限</span>
            <span className="text-[11px] tabular-nums text-fg-muted">{summaryLimit} 字</span>
          </div>
          <Range
            min={SUMMARY_CHAR_LIMIT_MIN}
            max={SUMMARY_CHAR_LIMIT_MAX}
            step={200}
            value={summaryLimit}
            onChange={(e) => updateApiConfig({ summaryCharLimit: Number(e.target.value) })}
            className="mt-1.5"
            aria-label="摘要字数上限"
          />
          <p className="mt-1 text-[11px] leading-relaxed text-fg-subtle">
            单份长期记忆最多保留多少字（{SUMMARY_CHAR_LIMIT_MIN}–{SUMMARY_CHAR_LIMIT_MAX}）。
            调大能记住更多细节，但每次生成都会多带 Token；调小更省上下文，久远的细枝末节会被压掉。
            五段标题始终保留，超出部分按比例裁剪。
          </p>
        </div>

        {own.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-dashed border-line px-3 py-3 text-[11px] text-fg-subtle">
            还没有摘要。点「立即总结」把这段剧情变成长期记忆。
          </p>
        ) : (
          <div className="space-y-2">
            {own.map((summary) => (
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
                  <span className="tabular-nums text-fg-subtle">{summary.content.length} 字</span>
                  <label className="ml-auto flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={summary.shareable}
                      onChange={(e) =>
                        updateSummary(summary.id, { shareable: e.target.checked })
                      }
                      className="accent-accent"
                      title="关掉后这份摘要不再传给同世界观的其他存档"
                    />
                    允许共享
                  </label>
                  <IconButton
                    size="icon-sm"
                    label="删除这条摘要"
                    onClick={() => deleteSummary(summary.id)}
                  >
                    <Trash2 className="h-3 w-3" />
                  </IconButton>
                </div>
                {editingId === summary.id ? (
                  <>
                    <Textarea
                      rows={8}
                      value={editingText}
                      onChange={(e) => setEditingText(e.target.value)}
                      className="text-[11px]"
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button size="xs" onClick={() => setEditingId(null)}>
                        取消
                      </Button>
                      <Button
                        size="xs"
                        variant="primary"
                        icon={<Save className="h-3 w-3" />}
                        onClick={() => saveEdit(summary)}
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
                    <Button
                      size="xs"
                      onClick={() => {
                        setEditingId(summary.id);
                        setEditingText(summary.content);
                      }}
                    >
                      编辑
                    </Button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2 rounded-xl border border-line bg-raised p-3">
        <div className="text-xs font-medium text-fg">世界观共享记忆</div>
        {!activeWorldbook ? (
          <p className="text-[11px] text-fg-subtle">
            当前存档还没绑定世界观。到存档面板选择「绑定世界书」后，就能和其他存档共享记忆。
          </p>
        ) : (
          <>
            {crossWorldbook && sessionWorldbook && characterWorldbook && (
              <Alert tone="info">
                当前存档绑定了「{sessionWorldbook.name}」，已覆盖角色默认世界书
                「{characterWorldbook.name}」；本场仅生效「{sessionWorldbook.name}
                」的设定与共享记忆。
              </Alert>
            )}
            <Switch
              checked={activeWorldbook.shareMemory === true}
              onChange={(checked) =>
                upsertWorldbook({ ...activeWorldbook, shareMemory: checked })
              }
              label="与其他存档互相传递剧情记忆（推荐长线系列开启）"
              description={`开启后，同世界观（${activeWorldbook.name}）其他存档的摘要（含关系现状、关键事件等）会按共同角色优先注入，并自动屏蔽更晚的未来时间线；标为「不允许共享」的摘要不会传出去。`}
            />
            <Field
              label="世界观共享记忆（始终注入所有绑定本书的存档）"
              hint="手写世界观级长期事实：已确立的规则、势力关系、不可推翻的历史。与自动摘要互不覆盖。"
            >
              <Textarea
                rows={4}
                value={activeWorldbook.chronicle ?? ''}
                onChange={(e) =>
                  upsertWorldbook({ ...activeWorldbook, chronicle: e.target.value })
                }
                placeholder="例如：引潮者的锚定物一旦损毁便不可复原，任何存档都不能让已写下的潮位结局被改写。"
              />
            </Field>
            <p
              className={`-mt-1 text-[11px] ${
                chronicleLen > CHRONICLE_CHAR_LIMIT ? 'text-warn-fg' : 'text-fg-subtle'
              }`}
            >
              当前 {chronicleLen} / {CHRONICLE_CHAR_LIMIT} 字
              {chronicleLen > CHRONICLE_CHAR_LIMIT && '，超出部分注入时会自动裁剪（原文保留）'}
            </p>
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-fg-muted">
                本轮实际注入的跨存档背景
              </div>
              {worldMemoryInfo && worldMemoryInfo.injected.length > 0 ? (
                worldMemoryInfo.injected.map((item) => {
                  const common = commonCharacterNames(item.sessionId);
                  const latest = latestSummaryOf(summaries, item.sessionId);
                  return (
                    <details
                      key={item.sessionId}
                      className="rounded-[var(--radius-control)] border border-line bg-inset px-2 py-1.5"
                    >
                      <summary className="flex cursor-pointer flex-wrap items-center gap-1.5 text-[11px] text-fg">
                        <Badge
                          tone={
                            item.relation === 'past'
                              ? 'success'
                              : item.relation === 'same'
                                ? 'info'
                                : 'neutral'
                          }
                        >
                          {relationLabel[item.relation]}
                        </Badge>
                        <span className="font-medium">{item.title}</span>
                        {common.length > 0 && (
                          <span className="text-fg-subtle">共同角色：{common.join('、')}</span>
                        )}
                        <span className="text-fg-subtle">摘录 {item.excerpt.length} 字</span>
                      </summary>
                      <pre className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-fg-subtle">
                        {item.excerpt}
                      </pre>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <Button size="xs" onClick={() => switchSession(item.sessionId)}>
                          切到该存档
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={!latest || latest.shareable === false}
                          onClick={() => {
                            if (!latest) return;
                            updateSummary(latest.id, { shareable: false });
                            setNotice(
                              `已暂停共享「${item.title}」：这条线的摘要不会再传给同世界观的其他存档`
                            );
                          }}
                        >
                          暂停共享该线
                        </Button>
                      </div>
                    </details>
                  );
                })
              ) : (
                <p className="text-[11px] text-fg-subtle">
                  暂无注入（对方需要先生成至少一份允许共享的摘要，且不能是更晚的未来时间线）
                </p>
              )}
            </div>
            {worldMemoryInfo && worldMemoryInfo.skipped.length > 0 && (
              <details className="text-[11px] text-fg-muted">
                <summary className="cursor-pointer">
                  未注入 / 已屏蔽的存档（{worldMemoryInfo.skipped.length}）
                </summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {worldMemoryInfo.skipped.map((item: WorldMemorySkippedItem) => (
                    <li key={item.sessionId}>
                      {item.title}：{skipReasonLabel[item.reason]}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>

      <section className="space-y-2 rounded-xl border border-line bg-raised p-3">
        <div className="text-xs font-medium text-fg">存档时间线锚点（可选）</div>
        <p className="text-[11px] leading-relaxed text-fg-muted">
          填写后可防止早年存档剧透未来；留空按平行 / 未定时间处理。
        </p>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <Field label="本存档纪年序数（数字，如 -20 / 2140）">
            <Input
              type="number"
              value={timelineDraft.order}
              onChange={(e) => updateTimelineDraft({ order: e.target.value })}
              onBlur={commitTimelineDraft}
              placeholder="留空表示时间未定"
            />
          </Field>
          <Field label="时期标签（如 二十年前·旧港）">
            <Input
              value={timelineDraft.era}
              onChange={(e) => updateTimelineDraft({ era: e.target.value })}
              onBlur={commitTimelineDraft}
              placeholder="留空表示不设标签"
            />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-fg-subtle">快捷预设</span>
          {TIMELINE_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => applyTimelinePreset(preset.order, preset.era)}
              className="rounded-full border border-line bg-surface/80 px-2.5 py-0.5 text-[11px] text-fg-muted hover:bg-hover cursor-pointer"
            >
              {preset.label}
            </button>
          ))}
          {hasTimelineAnchor && (
            <button
              type="button"
              onClick={clearTimelineAnchor}
              className="rounded-full border border-line bg-surface/80 px-2.5 py-0.5 text-[11px] text-fg-muted hover:bg-hover cursor-pointer"
            >
              清除锚点
            </button>
          )}
        </div>
        {activeWorldbook && (
          <p className="text-[11px] leading-relaxed text-fg-subtle">
            {sameWorldTimeline.length > 0
              ? `同世界观已设时间线：${sameWorldTimeline
                  .map((s) => `${s.title}(${s.timelineOrder})`)
                  .join('、')}（更小的数字不会读取更大数字的未来记忆）`
              : '同世界观其他存档暂未设置纪年序数'}
          </p>
        )}
      </section>

      <section className="space-y-2.5 rounded-xl border border-line bg-raised p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
            <Database className="h-3.5 w-3.5 text-accent" />
            记忆召回数据库（FTS5 + 可选语义向量）
          </div>
          <Badge tone={hasNativeDb ? 'success' : 'neutral'}>
            {hasNativeDb
              ? `SQLite FTS5 · 已索引 ${dbStats?.indexedCount ?? 0} 条 / 向量 ${dbStats?.embeddedCount ?? 0} 条`
              : 'Web 轻量 BM25 模式'}
          </Badge>
        </div>
        <p className="text-[11px] leading-relaxed text-fg-muted">
          客户端内置零依赖倒排检索（桌面/Android 使用本地 SQLite FTS5，支持 100MB+ 历史毫秒级召回）。
          若电脑跑了 Ollama（如 <code>bge-m3</code>）或有云端 Embedding 接口，填入下方配置即可开启「换个说法也能想起」的语义向量召回。
        </p>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <Field label="Embedding 模型名（留空仅用 FTS5/BM25）">
            <Input
              value={apiConfig.embeddingModel ?? ''}
              onChange={(e) => updateApiConfig({ embeddingModel: e.target.value })}
              placeholder="例如：bge-m3 / nomic-embed-text"
            />
          </Field>
          <Field label="Embedding 接口地址（留空复用主接口）">
            <Input
              value={apiConfig.embeddingBaseUrl ?? ''}
              onChange={(e) => updateApiConfig({ embeddingBaseUrl: e.target.value })}
              placeholder="例如：http://127.0.0.1:11434/v1"
            />
          </Field>
        </div>
        <Field label="Embedding API Key（留空复用主接口 Key）">
          <Input
            type="password"
            value={apiConfig.embeddingApiKey ?? ''}
            onChange={(e) => updateApiConfig({ embeddingApiKey: e.target.value })}
            placeholder="本地 Ollama 可留空"
          />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={embTesting || !apiConfig.embeddingModel?.trim()}
            onClick={() => {
              const model = apiConfig.embeddingModel?.trim() || '';
              const baseUrl = (apiConfig.embeddingBaseUrl?.trim() || apiConfig.baseUrl || '').trim();
              const apiKey = apiConfig.embeddingApiKey?.trim() || apiConfig.apiKey;
              if (!model || !baseUrl) {
                setEmbTestMsg('请先填写 Embedding 模型名和接口地址');
                return;
              }
              setEmbTesting(true);
              setEmbTestMsg(null);
              void fetchEmbeddings({ baseUrl, apiKey, model, inputs: ['星语剧场记忆召回测试'] })
                .then((vecs) => {
                  if (vecs && vecs[0]?.length > 0) {
                    setEmbTestMsg(`连接成功！向量维度：${vecs[0].length}`);
                  } else {
                    setEmbTestMsg('连接失败或返回空向量，请检查接口地址与模型名');
                  }
                })
                .finally(() => setEmbTesting(false));
            }}
          >
            {embTesting ? '测试中…' : '测试 Embedding 连通性'}
          </Button>
          {embTestMsg && <span className="text-[11px] text-fg-muted">{embTestMsg}</span>}
        </div>
      </section>
    </div>
  );
};
