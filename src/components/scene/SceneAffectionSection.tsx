/**
 * 在场人物与好感度 + 好感度变化记录（含导出）。
 *
 * 从 SceneStatusDrawer 抽出的 memo 区块：历史筛选 / 展开 / 复制反馈等
 * 局部状态内聚在此，世界账本编辑不会触发这里重渲染。
 */
import React, { useMemo, useState } from 'react';
import { Copy, History, Sparkles } from 'lucide-react';
import type { ChatSession, Character } from '../../types/index.ts';
import { readCharacterAffection } from '../../utils/affection.ts';
import {
  buildAffectionHistory,
  formatAffectionHistory,
  summarizeAffectionHistory,
} from '../../utils/affectionHistory.ts';
import { copyText } from '../../utils/clipboard.ts';
import { MAX_ACTIVE_CAST } from '../../utils/contextBudget.ts';
import { AvatarInline } from '../Avatar.tsx';
import { Badge, Button, EmptyState, SectionCard, Select } from '../ui/index.ts';

interface SceneAffectionSectionProps {
  activeSession: ChatSession;
  people: Character[];
  activeSessionCast: Character[];
  /** 配角超编时本轮真正注入提示词的角色 id 集合；未触发上限为 null */
  activeCastIdSet: Set<string> | null;
  onEditCharacters: () => void;
}

export const SceneAffectionSection: React.FC<SceneAffectionSectionProps> = React.memo(({
  activeSession,
  people,
  activeSessionCast,
  activeCastIdSet,
  onEditCharacters,
}) => {
  const [historyFilter, setHistoryFilter] = useState('all');
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  const affectionHistory = useMemo(
    () => buildAffectionHistory(activeSession.messages ?? [], people),
    [activeSession.messages, people]
  );
  const affectionSummaries = useMemo(
    () => summarizeAffectionHistory(affectionHistory),
    [affectionHistory]
  );
  const filteredHistory = useMemo(
    () =>
      historyFilter === 'all'
        ? affectionHistory
        : affectionHistory.filter((e) => e.characterName === historyFilter),
    [affectionHistory, historyFilter]
  );
  // 时间线按最新在前展示；默认只显示最近 6 条
  const recentFirst = useMemo(() => [...filteredHistory].reverse(), [filteredHistory]);
  const shownHistory = historyExpanded ? recentFirst : recentFirst.slice(0, 6);

  return (
    <>
      {/* ── 人物好感与关系 ─────────────────────────────── */}
      <SectionCard
        title="在场人物与好感度"
        icon={<Sparkles className="h-3.5 w-3.5 text-accent" />}
        aside={
          <button
            type="button"
            onClick={onEditCharacters}
            className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
          >
            编辑角色卡
          </button>
        }
        bodyClassName="space-y-2.5"
      >
        {people.map((person, idx) => {
          const st = readCharacterAffection(activeSession.variables, person.name, person);
          return (
            <div
              key={person.id}
              className="space-y-2 rounded-xl border border-line bg-inset/60 p-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <AvatarInline value={person.avatar} className="h-7 w-7 text-lg" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-fg">
                        {person.name}
                      </span>
                      <Badge tone={idx === 0 ? 'info' : 'cast'}>
                        {idx === 0 ? '主角' : '配角'}
                      </Badge>
                      {idx !== 0 && activeCastIdSet && (
                        <Badge tone={activeCastIdSet.has(person.id) ? 'success' : 'neutral'}>
                          {activeCastIdSet.has(person.id) ? '生效中' : '暂休眠'}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
                      <Badge tone={st.tier.tone}>{st.tier.label}</Badge>
                      <span>心情：{st.mood}</span>
                    </div>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <span className="text-xs font-semibold text-fg tabular-nums">
                    {st.score}/100
                  </span>
                </div>
              </div>

              {/* 好感进度条 */}
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${st.tier.barClass}`}
                  style={{ width: `${st.score}%` }}
                />
              </div>

              {person.relationships?.trim() && (
                <p className="text-[11px] leading-relaxed text-fg-muted">
                  {person.relationships.trim()}
                </p>
              )}
            </div>
          );
        })}

        {activeSessionCast.length > MAX_ACTIVE_CAST && (
          <p className="text-[11px] leading-relaxed text-fg-subtle">
            每轮最多注入 {MAX_ACTIVE_CAST} 位配角卡；点选【在场】、挂起离队待办或在对话中提及名字即可立刻唤醒。
          </p>
        )}
      </SectionCard>

      {/* ── 好感度变化记录 ─────────────────────────────── */}
      <SectionCard
        title="好感度变化记录"
        icon={<History className="h-3.5 w-3.5 text-accent" />}
        bodyClassName="space-y-2"
      >
        {affectionHistory.length === 0 ? (
          <EmptyState
            icon={<History className="h-4 w-4" />}
            title="暂无好感度变化"
            hint="剧情推进时 AI 更新好感或心情后，这里会按消息逐条记录；重生成、删消息或分支回滚会自动同步。"
          />
        ) : (
          <>
            {/* 筛选与复制单独占一行：塞进卡片标题右侧会把下拉框压窄、按钮文字挤成竖排 */}
            <div className="flex items-center gap-2">
              <Select
                aria-label="筛选好感度记录人物"
                value={historyFilter}
                onChange={(e) => setHistoryFilter(e.target.value)}
                className="min-w-0 flex-1"
              >
                <option value="all">全部人物</option>
                {people.map((person) => (
                  <option key={person.id} value={person.name}>
                    {person.name}
                  </option>
                ))}
              </Select>
              <Button
                size="xs"
                variant="ghost"
                icon={<Copy className="h-3 w-3" />}
                className="min-h-9 shrink-0 whitespace-nowrap px-2.5"
                onClick={() => {
                  void copyText(formatAffectionHistory(filteredHistory)).then((ok) => {
                    setCopyFeedback(ok ? '已复制' : '复制失败');
                  });
                }}
              >
                {copyFeedback ?? '复制'}
              </Button>
            </div>

            {affectionSummaries.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {affectionSummaries.map((summary) => {
                  const sign = summary.net > 0 ? '+' : '';
                  return (
                    <Badge key={summary.name} tone="neutral">
                      {summary.name} 净 {sign}
                      {summary.net} · {summary.positiveChanges}↑ / {summary.negativeChanges}↓
                    </Badge>
                  );
                })}
              </div>
            )}

            {shownHistory.length === 0 ? (
              <p className="text-[11px] text-fg-subtle">这位角色还没有好感度变化。</p>
            ) : (
              <div className="space-y-1.5">
                {shownHistory.map((entry) => {
                  const tone =
                    entry.delta > 0 ? 'success' : entry.delta < 0 ? 'danger' : 'neutral';
                  const sign = entry.delta > 0 ? '+' : '';
                  return (
                    <div
                      key={entry.id}
                      className="rounded-xl border border-line bg-inset/60 p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-fg">
                            {entry.characterName}
                          </span>
                          <Badge tone={entry.tier.tone}>{entry.tier.label}</Badge>
                        </div>
                        <Badge tone={tone}>
                          {sign}
                          {entry.delta}
                        </Badge>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-fg-muted tabular-nums">
                        <span>
                          {entry.from} → {entry.to}
                        </span>
                        {entry.fromMood !== entry.mood && (
                          <span>
                            心情 {entry.fromMood} → {entry.mood}
                          </span>
                        )}
                        <span>
                          {new Date(entry.timestamp).toLocaleString('zh-CN', {
                            month: '2-digit',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: false,
                          })}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-fg-subtle">
                        {entry.excerpt}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}

            {recentFirst.length > 6 && (
              <button
                type="button"
                onClick={() => setHistoryExpanded((prev) => !prev)}
                className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
              >
                {historyExpanded ? '收起' : `展开全部 ${recentFirst.length} 条`}
              </button>
            )}
          </>
        )}
      </SectionCard>
    </>
  );
});
