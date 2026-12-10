import React, { useMemo, useState } from 'react';
import { BookOpen, Copy, Heart, History, Puzzle, Route, Sliders, Sparkles } from 'lucide-react';
import { useAppStore } from '../store/useAppStore.ts';
import { readCharacterAffection, readCustomVariables } from '../utils/affection.ts';
import {
  buildAffectionHistory,
  formatAffectionHistory,
  summarizeAffectionHistory,
} from '../utils/affectionHistory.ts';
import { copyText } from '../utils/clipboard.ts';
import { AvatarInline } from './Avatar.tsx';
import { SandboxFrame } from './SandboxFrame.tsx';
import {
  Badge,
  Button,
  Drawer,
  EmptyState,
  SectionCard,
  Select,
  Switch,
} from './ui/index.ts';
import type { SettingsTab } from './chat/types.ts';

interface SceneStatusDrawerProps {
  open: boolean;
  matchedEntries: string[];
  onClose: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onSendDirective?: (text: string) => void;
}

export const SceneStatusDrawer: React.FC<SceneStatusDrawerProps> = ({
  open,
  matchedEntries,
  onClose,
  onOpenSettings,
  onSendDirective,
}) => {
  const {
    activeSession,
    activeCharacter,
    activeSessionCast,
    activeWorldbook,
    extensions = [],
    updateSessionMeta,
  } = useAppStore();
  const sideExtensions = extensions.filter((e) => e.enabled && e.mount === 'side-panel');

  const trackingEnabled = activeSession.trackAffection !== false;
  const people = useMemo(
    () => [activeCharacter, ...activeSessionCast],
    [activeCharacter, activeSessionCast]
  );
  const customVars = readCustomVariables(activeSession.variables);
  const plot = activeSession.plot?.enabled ? activeSession.plot : null;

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
    <Drawer
      open={open}
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-1.5">
          <Heart className="h-4 w-4 text-accent" />
          本场剧场档案
        </span>
      }
      widthClass="w-[92vw] max-w-md"
    >
      <div className="space-y-4">
        <p className="text-[11px] text-fg-muted">
          {activeSession.title} · 好感度、关系与生效设定
        </p>
        <Switch
          checked={trackingEnabled}
          onChange={(checked) => updateSessionMeta(activeSession.id, { trackAffection: checked })}
          label="启用好感度与情绪追踪"
          description="开启后 AI 会在剧情推进时自动微调人物好感与心情（随每条消息存快照，重生成或分支可精准回滚）。"
        />

        {/* ── 人物好感与关系 ─────────────────────────────── */}
        <SectionCard
          title="在场人物与好感度"
          icon={<Sparkles className="h-3.5 w-3.5 text-accent" />}
          aside={
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSettings('characters');
              }}
              className="text-[11px] text-accent hover:underline cursor-pointer"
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
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-fg-muted">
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
                  className="shrink-0 whitespace-nowrap"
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
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-fg-muted tabular-nums">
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
                  className="text-[11px] text-accent hover:underline cursor-pointer"
                >
                  {historyExpanded ? '收起' : `展开全部 ${recentFirst.length} 条`}
                </button>
              )}
            </>
          )}
        </SectionCard>

        {/* ── 自定义 MVU 状态变量 ─────────────────────────── */}
        {customVars.length > 0 && (
          <SectionCard
            title="自定义状态 / 属性变量"
            icon={<Sliders className="h-3.5 w-3.5 text-accent" />}
            bodyClassName="grid grid-cols-2 gap-2"
          >
            {customVars.map((item) => (
              <div
                key={item.key}
                className="rounded-xl border border-line bg-inset/60 px-2.5 py-2"
              >
                <div className="truncate text-[10px] text-fg-muted">{item.key}</div>
                <div className="mt-0.5 truncate text-xs font-semibold text-fg tabular-nums">
                  {String(item.value)}
                </div>
              </div>
            ))}
          </SectionCard>
        )}

        {/* ── 已激活的世界书与设定 ────────────────────────── */}
        <SectionCard
          title="本场世界书与触发条目"
          icon={<BookOpen className="h-3.5 w-3.5 text-accent" />}
          aside={
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSettings('worldbooks');
              }}
              className="text-[11px] text-accent hover:underline cursor-pointer"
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
              <Button
                size="xs"
                onClick={() => {
                  onClose();
                  onOpenSettings('plot');
                }}
              >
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
                onClick={() => {
                  onClose();
                  onOpenSettings('extensions');
                }}
                className="text-[11px] text-accent hover:underline cursor-pointer"
              >
                管理扩展
              </button>
            }
          >
            <SandboxFrame
              html={ext.html}
              title={ext.name}
              permissions={ext.permissions}
              onSendDirective={onSendDirective}
            />
          </SectionCard>
        ))}
      </div>
    </Drawer>
  );
};
