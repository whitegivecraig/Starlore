import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Clock,
  FileText,
  GitBranch,
  GitCompare,
  Layers,
  MapPin,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore.ts';
import { downloadTextFile, safeFileName } from '../utils/exportMarkdown.ts';
import { latestSummaryOf } from '../utils/sessionMemory.ts';
import {
  buildSessionBranchTree,
  buildSessionTimeline,
  diffSessions,
  exportStoryReportHtml,
  type StoryTreeNode,
} from '../utils/storyGraph.ts';
import { Badge, Button, EmptyState, Modal, Select } from './ui/index.ts';
import { cn } from './ui/cn.ts';

interface StoryGraphModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToMessage?: (messageId: string) => void;
}

type GraphTab = 'tree' | 'timeline' | 'diff';

export const StoryGraphModal: React.FC<StoryGraphModalProps> = ({
  open,
  onClose,
  onJumpToMessage,
}) => {
  const {
    sessions,
    activeSession,
    characters,
    personas,
    summaries,
    switchSession,
  } = useAppStore();

  const [tab, setTab] = useState<GraphTab>('tree');
  const [compareAId, setCompareAId] = useState<string>(() => activeSession.id);
  const [compareBId, setCompareBId] = useState<string>(
    () =>
      sessions.find((s) => s.id !== activeSession.id && s.parentSessionId === activeSession.id)?.id ||
      sessions.find((s) => s.id !== activeSession.id)?.id ||
      activeSession.id
  );

  const treeRoots = useMemo(() => buildSessionBranchTree(sessions), [sessions]);
  const timeline = useMemo(
    () => buildSessionTimeline(activeSession, summaries),
    [activeSession, summaries]
  );

  const sessionA = useMemo(
    () => sessions.find((s) => s.id === compareAId) ?? activeSession,
    [sessions, compareAId, activeSession]
  );
  const sessionB = useMemo(
    () => sessions.find((s) => s.id === compareBId) ?? activeSession,
    [sessions, compareBId, activeSession]
  );
  const diff = useMemo(
    () => diffSessions(sessionA, sessionB, characters),
    [sessionA, sessionB, characters]
  );

  const handleExportHtml = () => {
    const character =
      characters.find((c) => c.id === activeSession.characterId) || characters[0];
    if (!character) return;
    const cast = (activeSession.castIds ?? [])
      .map((id) => characters.find((c) => c.id === id))
      .filter((c): c is NonNullable<typeof c> => !!c);
    const html = exportStoryReportHtml({
      session: activeSession,
      character,
      personas,
      cast,
      summary: latestSummaryOf(summaries, activeSession.id)?.content,
    });
    downloadTextFile(`${safeFileName(activeSession.title)}-战报.html`, html);
  };

  const renderTreeNode = (node: StoryTreeNode): React.ReactNode => {
    const s = node.session;
    const isActive = s.id === activeSession.id;
    const char = characters.find((c) => c.id === s.characterId);
    const indentPx = Math.min(node.depth, 5) * 18;

    return (
      <div key={s.id} className="space-y-1.5">
        <div
          style={{ marginLeft: `${indentPx}px` }}
          className={cn(
            'rounded-xl border p-2.5 transition-colors',
            isActive
              ? 'border-accent-line bg-accent-soft/60'
              : 'border-line bg-inset/50 hover:bg-hover/40'
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                switchSession(s.id);
                onClose();
              }}
              className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
            >
              {node.depth > 0 && (
                <GitBranch className="h-3.5 w-3.5 shrink-0 text-accent" />
              )}
              <span className="truncate text-xs font-semibold text-fg">
                {s.title}
              </span>
              {isActive && <Badge tone="info">当前</Badge>}
            </button>

            <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-fg-subtle">
              <span>{char?.name || '未知角色'}</span>
              <span>·</span>
              <span>{s.messages.length} 条</span>
              <button
                type="button"
                onClick={() => {
                  setCompareAId(s.id);
                  setTab('diff');
                }}
                className="rounded px-1.5 py-0.5 text-[10px] border border-line hover:bg-hover cursor-pointer"
                title="设为对比基准 A"
              >
                对比
              </button>
            </div>
          </div>

          {s.branchPointPreview && (
            <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-fg-muted">
              <MapPin className="h-3 w-3 shrink-0 text-accent" />
              <span className="truncate">分叉点：{s.branchPointPreview}</span>
            </div>
          )}
        </div>

        {node.children.map((child) => renderTreeNode(child))}
      </div>
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      z={55}
      maxWidthClass="max-w-3xl"
      icon={<GitBranch className="h-4 w-4 text-accent" />}
      title="剧情树与时间线（Story Graph）"
      subtitle={`当前存档：${activeSession.title} · 共 ${sessions.length} 条分支/存档`}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button size="xs" onClick={handleExportHtml}>
            <FileText className="h-3.5 w-3.5" />
            导出互动小说战报 (HTML)
          </Button>
          <Button size="xs" variant="primary" onClick={onClose}>
            完成
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        {/* 视图切换 */}
        <div className="flex flex-wrap gap-1.5 border-b border-line pb-2.5">
          <Button
            size="xs"
            variant={tab === 'tree' ? 'primary' : 'ghost'}
            onClick={() => setTab('tree')}
          >
            <GitBranch className="h-3.5 w-3.5" />
            分支树 ({sessions.length})
          </Button>
          <Button
            size="xs"
            variant={tab === 'timeline' ? 'primary' : 'ghost'}
            onClick={() => setTab('timeline')}
          >
            <Clock className="h-3.5 w-3.5" />
            当前时间线 ({timeline.length})
          </Button>
          <Button
            size="xs"
            variant={tab === 'diff' ? 'primary' : 'ghost'}
            onClick={() => setTab('diff')}
          >
            <GitCompare className="h-3.5 w-3.5" />
            分支状态对比
          </Button>
        </div>

        {tab === 'tree' && (
          <div className="space-y-2">
            {treeRoots.length === 0 ? (
              <EmptyState icon={<Layers className="h-7 w-7" />} title="暂无存档" />
            ) : (
              treeRoots.map((root) => renderTreeNode(root))
            )}
          </div>
        )}

        {tab === 'timeline' && (
          <div className="space-y-2.5">
            {timeline.length === 0 ? (
              <EmptyState
                icon={<Clock className="h-7 w-7" />}
                title="当前存档暂无消息"
              />
            ) : (
              timeline.map((ch) => (
                <div
                  key={ch.id}
                  className="rounded-xl border border-line bg-inset/50 p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge tone={ch.source === 'summary' ? 'info' : 'neutral'}>
                        {ch.source === 'summary' ? '长期摘要' : '剧情片段'}
                      </Badge>
                      <span className="text-xs font-semibold text-fg">{ch.title}</span>
                    </div>
                    {ch.anchorMessageId && onJumpToMessage && (
                      <Button
                        size="xs"
                        onClick={() => {
                          onJumpToMessage(ch.anchorMessageId!);
                          onClose();
                        }}
                      >
                        定位
                        <ArrowRight className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                  {ch.summary ? (
                    <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-fg-muted">
                      {ch.summary}
                    </p>
                  ) : (
                    <p className="text-[11px] text-fg-subtle">
                      起始片段：{ch.preview || '（空）'}
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'diff' && (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="text-[11px] text-fg-muted">分支 A（基准）</div>
                <Select
                  value={sessionA.id}
                  onChange={(e) => setCompareAId(e.target.value)}
                >
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title} ({s.messages.length}条)
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1">
                <div className="text-[11px] text-fg-muted">分支 B（对照）</div>
                <Select
                  value={sessionB.id}
                  onChange={(e) => setCompareBId(e.target.value)}
                >
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title} ({s.messages.length}条)
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            <div className="rounded-xl border border-line bg-inset/50 p-3 space-y-2.5 text-xs">
              <div className="flex flex-wrap gap-3 text-[11px] text-fg-muted">
                <span>
                  消息数：{diff.messageCountA} vs {diff.messageCountB}
                </span>
                <span>
                  仅在 A 的配角：{diff.castOnlyInA.length > 0 ? diff.castOnlyInA.join('、') : '无'}
                </span>
                <span>
                  仅在 B 的配角：{diff.castOnlyInB.length > 0 ? diff.castOnlyInB.join('、') : '无'}
                </span>
              </div>

              <div>
                <div className="mb-1 text-[11px] font-medium text-fg">
                  MVU 变量与好感度差异 ({diff.variableDiffs.length})
                </div>
                {diff.variableDiffs.length === 0 ? (
                  <p className="text-[11px] text-fg-subtle">两分支当前变量完全一致。</p>
                ) : (
                  <div className="divide-y divide-line/60 rounded-lg border border-line/70">
                    {diff.variableDiffs.map((row) => (
                      <div
                        key={row.key}
                        className="grid grid-cols-3 gap-2 px-2.5 py-1.5 text-[11px]"
                      >
                        <span className="font-mono text-fg">{row.key}</span>
                        <span className="truncate text-fg-muted">
                          {row.valueA === undefined ? '—' : String(row.valueA)}
                        </span>
                        <span className="truncate text-accent">
                          {row.valueB === undefined ? '—' : String(row.valueB)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {(diff.goalsDoneA.length > 0 || diff.goalsDoneB.length > 0) && (
                <div className="grid gap-2 sm:grid-cols-2 text-[11px]">
                  <div>
                    <div className="font-medium text-fg">A 已完成目标</div>
                    <div className="text-fg-muted">
                      {diff.goalsDoneA.length > 0 ? diff.goalsDoneA.join('；') : '无'}
                    </div>
                  </div>
                  <div>
                    <div className="font-medium text-fg">B 已完成目标</div>
                    <div className="text-fg-muted">
                      {diff.goalsDoneB.length > 0 ? diff.goalsDoneB.join('；') : '无'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
