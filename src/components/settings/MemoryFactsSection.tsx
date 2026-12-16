/**
 * 会话事实账本卡片（v0.6.0 P6）：展示当前存档的常驻事实，支持状态筛选、
 * 手动新增、置顶 / 解决 / 删除与「一键晋升到世界书」。
 *
 * 只读写 store 里的事实账本；样式一律走主题 token，星夜 / 晨雾双主题通用。
 */

import React, { useMemo, useState } from 'react';
import { BookUp, Check, Pin, PinOff, Plus, RotateCcw, ScanSearch, Trash2 } from 'lucide-react';
import type {
  SessionFact,
  SessionFactKind,
  SessionFactOrigin,
  SessionFactStatus,
} from '../../types/index.ts';
import { useAppActions, useAppEntities, useAppSessions } from '../../store/useAppStore.ts';
import { mergeSessionFacts, normalizeSessionFacts } from '../../utils/memory/factStore.ts';
import {
  isLegacySummary,
  migrateLegacySummaryFacts,
} from '../../utils/memory/legacyMigrate.ts';
import { Badge, Button, EmptyState, IconButton, Input, Select } from '../ui/index.ts';

const KIND_LABEL: Record<SessionFactKind, string> = {
  item: '关键物品',
  place: '地点',
  entity: '势力组织',
  promise: '约定承诺',
  clue: '线索',
};

const KIND_TONE: Record<SessionFactKind, 'info' | 'success' | 'warn' | 'cast' | 'art'> = {
  item: 'info',
  place: 'success',
  entity: 'cast',
  promise: 'warn',
  clue: 'art',
};

const ORIGIN_LABEL: Record<SessionFactOrigin, string> = {
  llm: 'AI',
  guard: '规则兜底',
  manual: '手动',
};

const FILTERS: Array<{ value: 'all' | SessionFactStatus; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '生效中' },
  { value: 'resolved', label: '已解决' },
];

const STATUS_LABEL: Record<SessionFactStatus, string> = {
  active: '生效中',
  resolved: '已解决',
  superseded: '已被取代',
};

export const MemoryFactsSection: React.FC = () => {
  const { activeSession } = useAppSessions();
  const { worldbooks, summaries } = useAppEntities();
  const { updateSessionFacts, promoteFactToWorldbook } = useAppActions();

  const [filter, setFilter] = useState<'all' | SessionFactStatus>('all');
  const [draftKind, setDraftKind] = useState<SessionFactKind>('clue');
  const [draftSubject, setDraftSubject] = useState('');
  const [draftStatement, setDraftStatement] = useState('');
  /** 旧摘要迁移结果提示：{扫描数, 新增数}，null 表示还没点过 */
  const [migrationNote, setMigrationNote] = useState<{ scanned: number; added: number } | null>(
    null
  );

  const legacySummaries = useMemo(
    () =>
      summaries.filter(
        (s) => s.sessionId === activeSession.id && isLegacySummary(s)
      ),
    [summaries, activeSession.id]
  );

  const facts = useMemo(
    () => normalizeSessionFacts(activeSession.memoryFacts),
    [activeSession]
  );
  /** 世界书里真实存在的条目 id：用于判断「已晋升」徽标与防重复按钮 */
  const entryIds = useMemo(
    () => new Set(worldbooks.flatMap((w) => w.entries.map((e) => e.id))),
    [worldbooks]
  );
  const visible = filter === 'all' ? facts : facts.filter((f) => f.status === filter);

  const mutate = (fn: (facts: SessionFact[]) => SessionFact[]) =>
    updateSessionFacts(activeSession.id, fn);

  const addFact = () => {
    const subject = draftSubject.trim();
    if ([...subject].length < 2) return;
    mutate((prev) =>
      mergeSessionFacts(prev, [
        {
          kind: draftKind,
          subject,
          aliases: [],
          statement: draftStatement.trim() || subject,
          status: 'active',
          firstMsgIndex: activeSession.messages.length,
          lastMsgIndex: activeSession.messages.length,
          origin: 'manual',
        },
      ])
    );
    setDraftSubject('');
    setDraftStatement('');
  };

  /**
   * 从旧版滚动摘要一键提取锚点：零模型调用，只跑确定性扫描。
   * 幂等——既有 subject 会被跳过，重复点击只补新增，并在按钮旁如实报数。
   */
  const migrateFromLegacySummaries = () => {
    const result = migrateLegacySummaryFacts({
      summaries: legacySummaries,
      sessionId: activeSession.id,
      existingFacts: activeSession.memoryFacts,
    });
    updateSessionFacts(activeSession.id, () => result.facts);
    setMigrationNote({ scanned: result.scanned, added: result.added });
  };

  return (
    <section className="space-y-2 rounded-xl border border-line bg-raised p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-medium text-fg">会话事实账本</span>
          <Badge tone="neutral">{facts.length} 条</Badge>
        </div>
        <div className="flex gap-1">
          {FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => setFilter(item.value)}
              className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                filter === item.value
                  ? 'border-accent bg-accent-soft text-accent-fg'
                  : 'border-line bg-surface text-fg-muted hover:bg-hover'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* 旧存档迁移：把 legacy 滚动摘要里的引号专名扫成初始事实卡片，零 LLM 费用 */}
      {legacySummaries.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-dashed border-line bg-inset/60 px-2 py-1.5">
          <span className="text-[11px] text-fg-muted">
            检测到 {legacySummaries.length} 份旧版滚动摘要
          </span>
          <Button
            size="xs"
            variant="ghost"
            icon={<ScanSearch className="h-3 w-3" />}
            onClick={migrateFromLegacySummaries}
          >
            从旧摘要提取锚点
          </Button>
          {migrationNote && (
            <span className="text-[11px] text-success-fg">
              {migrationNote.added > 0
                ? `已补 ${migrationNote.added} 条锚点（扫描 ${migrationNote.scanned} 个候选）`
                : migrationNote.scanned > 0
                  ? `没有新增（扫描 ${migrationNote.scanned} 个候选，均已存在）`
                  : '旧摘要里没有可提取的新锚点'}
            </span>
          )}
        </div>
      )}

      {/* 手动新增：选分类、锚点词与一句话描述 */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-inset p-2">
        <Select
          value={draftKind}
          onChange={(e) => setDraftKind(e.target.value as SessionFactKind)}
          className="w-auto py-1"
          aria-label="事实分类"
        >
          {(Object.keys(KIND_LABEL) as SessionFactKind[]).map((kind) => (
            <option key={kind} value={kind}>
              {KIND_LABEL[kind]}
            </option>
          ))}
        </Select>
        <Input
          value={draftSubject}
          onChange={(e) => setDraftSubject(e.target.value)}
          placeholder="锚点词，如「灰鲸号」"
          className="min-w-32 flex-1 py-1"
          maxLength={24}
        />
        <Input
          value={draftStatement}
          onChange={(e) => setDraftStatement(e.target.value)}
          placeholder="一句话描述（可留空）"
          className="min-w-40 flex-1 py-1"
          maxLength={120}
        />
        <Button size="xs" variant="primary" icon={<Plus className="h-3 w-3" />} onClick={addFact}>
          新增
        </Button>
      </div>

      {visible.length === 0 ? (
        <EmptyState
          title={filter === 'all' ? '还没有事实：对话中确立的关键物品、地点与约定会出现在这里' : `没有${STATUS_LABEL[filter as SessionFactStatus]}的事实`}
          hint="开启「零费事实捕捉」或完整记忆引擎后会自动积累；也可以在上方手动新增。"
        />
      ) : (
        <div className="space-y-2">
          {visible.map((fact) => {
            const promoted = !!fact.promotedEntryId && entryIds.has(fact.promotedEntryId);
            return (
              <div
                key={fact.id}
                className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-inset p-2.5"
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <Badge tone={KIND_TONE[fact.kind]}>{KIND_LABEL[fact.kind]}</Badge>
                  <span className="font-medium text-fg">{fact.subject}</span>
                  <Badge tone="neutral">来源 · {ORIGIN_LABEL[fact.origin]}</Badge>
                  {fact.pinned && <Badge tone="info">置顶</Badge>}
                  {fact.status !== 'active' && <Badge tone="neutral">{STATUS_LABEL[fact.status]}</Badge>}
                  {promoted && <Badge tone="success">已入世界书</Badge>}
                  <div className="ml-auto flex items-center gap-1">
                    <IconButton
                      size="icon-sm"
                      label={fact.pinned ? `取消置顶「${fact.subject}」` : `置顶「${fact.subject}」`}
                      onClick={() =>
                        mutate((prev) =>
                          prev.map((f) => (f.id === fact.id ? { ...f, pinned: !f.pinned } : f))
                        )
                      }
                    >
                      {fact.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                    </IconButton>
                    <IconButton
                      size="icon-sm"
                      label={
                        fact.status === 'resolved'
                          ? `重新激活「${fact.subject}」`
                          : `把「${fact.subject}」标记为已解决`
                      }
                      onClick={() =>
                        mutate((prev) =>
                          prev.map((f) =>
                            f.id === fact.id
                              ? { ...f, status: f.status === 'resolved' ? 'active' : 'resolved', updatedAt: Date.now() }
                              : f
                          )
                        )
                      }
                    >
                      {fact.status === 'resolved' ? (
                        <RotateCcw className="h-3 w-3" />
                      ) : (
                        <Check className="h-3 w-3" />
                      )}
                    </IconButton>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={promoted}
                      onClick={() => promoteFactToWorldbook(activeSession.id, fact.id)}
                    >
                      <BookUp className="h-3 w-3" />
                      晋升到世界书
                    </Button>
                    <IconButton
                      size="icon-sm"
                      label={`删除事实「${fact.subject}」`}
                      onClick={() => mutate((prev) => prev.filter((f) => f.id !== fact.id))}
                    >
                      <Trash2 className="h-3 w-3" />
                    </IconButton>
                  </div>
                </div>
                {fact.aliases.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 text-[11px] text-fg-subtle">
                    别名
                    {fact.aliases.map((alias) => (
                      <span
                        key={alias}
                        className="rounded-full border border-line bg-surface px-1.5 py-px"
                      >
                        {alias}
                      </span>
                    ))}
                  </div>
                )}
                <p className="text-[11px] leading-relaxed text-fg-muted">{fact.statement}</p>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
