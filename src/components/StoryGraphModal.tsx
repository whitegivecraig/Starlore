import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Clock,
  FileText,
  GitBranch,
  GitCompare,
  Layers,
  MapPin,
  Network,
} from 'lucide-react';
import { useAppActions, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import { downloadTextFile, safeFileName } from '../utils/exportMarkdown.ts';
import { latestSummaryOf } from '../utils/sessionMemory.ts';
import { buildAffectionHistory, summarizeAffectionHistory } from '../utils/affectionHistory.ts';
import {
  buildRelationGraph,
  RELATION_GRAPH_FORCE_LAYOUT_LIMIT,
  relationsOf,
  type RelationEdge,
  type RelationGraph,
  type RelationNode,
} from '../utils/relationGraph.ts';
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

type GraphTab = 'tree' | 'timeline' | 'diff' | 'relations';

/** 关系图布局画布尺寸（SVG viewBox，随容器自适应） */
const RELATION_VIEWBOX_WIDTH = 720;
const RELATION_VIEWBOX_HEIGHT = 420;

interface LayoutedNode extends RelationNode {
  x: number;
  y: number;
}

/**
 * 固定迭代次数的轻量力导：库仑斥力 + 边弹簧 + 向心引力。
 * 不做随机初值（用环形初值），保证同一存档每次打开布局一致。
 */
function layoutRelationGraph(graph: RelationGraph): LayoutedNode[] {
  const nodes = graph.nodes.map((node, i) => {
    const angle = (i / Math.max(graph.nodes.length, 1)) * Math.PI * 2;
    return {
      ...node,
      x: RELATION_VIEWBOX_WIDTH / 2 + Math.cos(angle) * 150,
      y: RELATION_VIEWBOX_HEIGHT / 2 + Math.sin(angle) * 110,
    };
  });
  if (nodes.length === 0) return nodes;
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const edges = graph.edges.filter((e) => index.has(e.source) && index.has(e.target));

  const ITERATIONS = 240;
  const REPULSION = 9000;
  const SPRING_LENGTH = 150;
  const SPRING_K = 0.06;
  const CENTER_K = 0.018;

  for (let step = 0; step < ITERATIONS; step += 1) {
    const cooling = 1 - step / ITERATIONS;
    for (let i = 0; i < nodes.length; i += 1) {
      let fx = 0;
      let fy = 0;
      for (let j = 0; j < nodes.length; j += 1) {
        if (i === j) continue;
        const a = nodes[i];
        const b = nodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const distSq = Math.max(dx * dx + dy * dy, 64);
        const dist = Math.sqrt(distSq);
        const force = REPULSION / distSq;
        fx += (dx / dist) * force;
        fy += (dy / dist) * force;
      }
      for (const e of edges) {
        if (e.source !== nodes[i].id && e.target !== nodes[i].id) continue;
        const j = index.get(e.source === nodes[i].id ? e.target : e.source);
        if (j === undefined || j === i) continue;
        const other = nodes[j];
        const dx = other.x - nodes[i].x;
        const dy = other.y - nodes[i].y;
        const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
        const pull = (dist - SPRING_LENGTH) * SPRING_K;
        fx += (dx / dist) * pull;
        fy += (dy / dist) * pull;
      }
      fx += (RELATION_VIEWBOX_WIDTH / 2 - nodes[i].x) * CENTER_K;
      fy += (RELATION_VIEWBOX_HEIGHT / 2 - nodes[i].y) * CENTER_K;
      const nextX = nodes[i].x + fx * cooling * 0.25;
      const nextY = nodes[i].y + fy * cooling * 0.25;
      nodes[i].x = Math.min(RELATION_VIEWBOX_WIDTH - 48, Math.max(48, nextX));
      nodes[i].y = Math.min(RELATION_VIEWBOX_HEIGHT - 36, Math.max(36, nextY));
    }
  }
  return nodes;
}

const EDGE_KIND_META: Record<RelationEdge['kind'], { label: string; className: string }> = {
  setting: { label: '设定', className: 'text-fg-muted' },
  affinity: { label: '好感', className: 'text-accent' },
  interaction: { label: '共现', className: 'text-accent' },
};

function edgeStroke(edge: RelationEdge): { className: string; strokeWidth: number; dashArray?: string } {
  switch (edge.kind) {
    case 'setting':
      return { className: 'text-fg-subtle', strokeWidth: 1 };
    case 'affinity':
      return {
        className: edge.weight >= 0 ? 'text-success' : 'text-danger',
        strokeWidth: 1 + Math.abs(edge.weight) * 3,
      };
    case 'interaction':
      return {
        className: edge.mutual ? 'text-accent' : 'text-fg-subtle',
        strokeWidth: 1 + edge.weight * 2,
        dashArray: edge.mutual ? undefined : '5 4',
      };
  }
}

interface RelationGraphViewProps {
  graph: RelationGraph;
  layoutedNodes: LayoutedNode[];
  summaries: ReturnType<typeof summarizeAffectionHistory>;
  filterId: string;
  selectedId: string;
  onFilterChange: (id: string) => void;
  onSelectNode: (id: string) => void;
  onJumpToMessage?: (messageId: string) => void;
  onClose: () => void;
}

/** 节点徽标底色：玩家在中心用主色，角色用中性底 */
function nodeBadgeClass(node: RelationNode): string {
  if (node.kind === 'player') return 'bg-accent-solid text-white';
  return node.present ? 'bg-success/15 text-success' : 'bg-raised text-fg-muted border border-line';
}

const RelationGraphView: React.FC<RelationGraphViewProps> = ({
  graph,
  layoutedNodes,
  summaries,
  filterId,
  selectedId,
  onFilterChange,
  onSelectNode,
  onJumpToMessage,
  onClose,
}) => {
  const [showUnlinked, setShowUnlinked] = useState(false);
  const filterNode = filterId ? graph.nodes.find((n) => n.id === filterId) : undefined;
  const neighborIds = filterNode
    ? new Set([
        filterNode.id,
        ...relationsOf(graph, filterNode.id)
          .map((rel) => rel.other?.id)
          .filter((id): id is string => !!id),
      ])
    : null;

  const nodeName = (id: string) => graph.nodes.find((n) => n.id === id)?.name ?? id;

  const handleEvidenceJump = (messageId: string | undefined) => {
    if (!messageId || !onJumpToMessage) return;
    onJumpToMessage(messageId);
    onClose();
  };

  const renderEdgeRow = (edge: RelationEdge, otherId: string) => {
    const meta = EDGE_KIND_META[edge.kind];
    const evidence = edge.evidenceMsgIds ?? [];
    return (
      <div key={`${edge.kind}-${otherId}`} className="space-y-1">
        <div className="flex items-center gap-1.5">
          <span className={cn('text-[11px] font-medium', meta.className)}>{meta.label}</span>
          <button
            type="button"
            onClick={() => onSelectNode(otherId)}
            className="truncate text-left text-[11px] font-semibold text-fg hover:text-accent cursor-pointer"
          >
            {nodeName(otherId)}
          </button>
          <span className="ml-auto shrink-0 font-mono text-[11px] text-fg-subtle">
            {edge.weight > 0 ? '+' : ''}
            {edge.weight.toFixed(2)}
          </span>
        </div>
        {edge.label && (
          <p className="text-[11px] leading-relaxed text-fg-muted">{edge.label}</p>
        )}
        <div className="h-1 w-full overflow-hidden rounded-full bg-raised">
          <div
            className={cn(
              'h-full rounded-full',
              edge.kind === 'affinity'
                ? edge.weight >= 0
                  ? 'bg-success'
                  : 'bg-danger'
                : 'bg-accent'
            )}
            style={{ width: `${Math.round(Math.abs(edge.weight) * 100)}%` }}
          />
        </div>
        {evidence.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {evidence.slice(0, 3).map((msgId, idx) => (
              <button
                key={msgId}
                type="button"
                onClick={() => handleEvidenceJump(msgId)}
                className="rounded border border-line px-1.5 py-0.5 text-[11px] text-fg-muted hover:bg-hover hover:text-fg cursor-pointer"
                title={`跳到证据消息 ${idx + 1}`}
              >
                定位{evidence.length > 1 ? ` ${idx + 1}` : ''}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const selectedNode = selectedId ? graph.nodes.find((n) => n.id === selectedId) : undefined;
  const selectedRelations = selectedNode ? relationsOf(graph, selectedNode.id) : [];
  const selectedSummary = selectedNode
    ? summaries.find((s) => s.name === selectedNode.name)
    : undefined;

  const detailPanel = (
    <div
      data-testid="relation-detail"
      className="w-full shrink-0 space-y-2 rounded-xl border border-line bg-inset/50 p-3 sm:w-64"
    >
      {!selectedNode ? (
        <p className="text-[11px] leading-relaxed text-fg-subtle">
          点击图中的节点查看该角色的关系与好感明细；点击边上的「定位」可跳回证据消息。
        </p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-fg">{selectedNode.name}</div>
              <div className="mt-0.5 text-[11px] text-fg-subtle">
                {selectedNode.kind === 'player' ? '玩家' : selectedNode.present ? '在场' : '暂离'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onSelectNode('')}
              className="rounded border border-line px-1.5 py-0.5 text-[11px] text-fg-muted hover:bg-hover cursor-pointer"
            >
              清除选择
            </button>
          </div>

          {selectedSummary && (
            <div className="rounded-lg border border-line/70 bg-raised/60 p-2 text-[11px]">
              <div className="mb-1 font-medium text-fg">本场好感汇总</div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-fg-muted">
                <span>净变化</span>
                <span
                  className={cn(
                    'text-right font-mono',
                    selectedSummary.net > 0
                      ? 'text-success'
                      : selectedSummary.net < 0
                        ? 'text-danger'
                        : 'text-fg-subtle'
                  )}
                >
                  {selectedSummary.net > 0 ? '+' : ''}
                  {selectedSummary.net}
                </span>
                <span>区间</span>
                <span className="text-right font-mono text-fg-subtle">
                  {selectedSummary.lowest}–{selectedSummary.peak}
                </span>
                <span>心情</span>
                <span className="text-right text-fg-subtle">{selectedSummary.mood}</span>
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            {selectedRelations.length === 0 ? (
              <p className="text-[11px] text-fg-subtle">暂无关系记录。</p>
            ) : (
              selectedRelations.map((rel) =>
                rel.other ? renderEdgeRow(rel.edge, rel.other.id) : null
              )
            )}
          </div>
        </>
      )}
    </div>
  );

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="w-44">
        <Select
          aria-label="关系图筛选角色"
          value={filterId}
          onChange={(e) => onFilterChange(e.target.value)}
        >
          <option value="">全部角色</option>
          {graph.nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
              {n.kind === 'player' ? '（我）' : ''}
            </option>
          ))}
        </Select>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-muted">
        <span className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-4 bg-accent" /> 知情共现（私密/迷雾 · 互相知情实线 / 单方虚线）
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-4 bg-success" /> 好感上升
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-4 bg-danger" /> 好感下降
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-4 bg-fg-subtle" /> 设定原文
        </span>
      </div>
      {(graph.skippedCount > 0 || graph.unlinkedSettingCount > 0) && (
        <span className="flex items-center gap-1.5 text-[11px] text-fg-subtle">
          <span>跳过孤儿引用 {graph.skippedCount}</span>
          <span>·</span>
          {graph.unlinkedSettingCount > 0 && (graph.unlinkedSettings?.length ?? 0) > 0 ? (
            <button
              type="button"
              onClick={() => setShowUnlinked((v) => !v)}
              className="cursor-pointer underline decoration-dotted hover:text-fg"
            >
              未匹配设定 {graph.unlinkedSettingCount}（{showUnlinked ? '收起' : '展开'}）
            </button>
          ) : (
            <span>未匹配设定 {graph.unlinkedSettingCount}</span>
          )}
        </span>
      )}
    </div>
  );

  const unlinkedBox =
    showUnlinked && (graph.unlinkedSettings?.length ?? 0) > 0 ? (
      <div className="space-y-1 rounded-xl border border-line bg-inset/60 p-2.5 text-[11px]">
        <div className="font-medium text-fg-muted">
          以下角色的人际关系原文未提及当前已知角色名，因此未生成设定连线：
        </div>
        {graph.unlinkedSettings!.map((item) => (
          <div key={item.characterId} className="text-fg-subtle">
            <span className="font-medium text-fg">{item.characterName}：</span>
            <span>{item.text}</span>
          </div>
        ))}
      </div>
    ) : null;

  if (graph.nodes.length === 0) {
    return (
      <div className="space-y-3">
        {toolbar}
        <EmptyState icon={<Network className="h-7 w-7" />} title="当前存档没有可展示的角色关系" />
      </div>
    );
  }

  if (graph.nodes.length > RELATION_GRAPH_FORCE_LAYOUT_LIMIT) {
    const grouped = graph.nodes
      .filter((n) => !neighborIds || neighborIds.has(n.id))
      .map((n) => ({ node: n, relations: relationsOf(graph, n.id) }));
    return (
      <div className="space-y-3">
        {toolbar}
        <p className="text-[11px] text-fg-subtle">
          节点超过 {RELATION_GRAPH_FORCE_LAYOUT_LIMIT} 个，已退化为分组列表。
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {grouped.map(({ node, relations }) => (
            <div key={node.id} className="space-y-2 rounded-xl border border-line bg-inset/50 p-3">
              <button
                type="button"
                onClick={() => onSelectNode(node.id)}
                className="flex items-center gap-2 text-left cursor-pointer"
              >
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[11px] font-medium',
                    nodeBadgeClass(node)
                  )}
                >
                  {node.kind === 'player' ? '我' : node.present ? '在场' : '角色'}
                </span>
                <span className="truncate text-xs font-semibold text-fg">{node.name}</span>
                <span className="ml-auto text-[11px] text-fg-subtle">{relations.length} 条</span>
              </button>
              {relations.length === 0 ? (
                <p className="text-[11px] text-fg-subtle">暂无关系。</p>
              ) : (
                <div className="space-y-2.5">
                  {relations.map((rel) =>
                    rel.other ? renderEdgeRow(rel.edge, rel.other.id) : null
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const nodeById = new Map(layoutedNodes.map((n) => [n.id, n]));
  const visibleEdges = graph.edges.filter(
    (e) => (!neighborIds || (neighborIds.has(e.source) && neighborIds.has(e.target))) &&
      nodeById.has(e.source) && nodeById.has(e.target)
  );
  // 同对节点间的多条边（如双向设定边、好感+共现）做平行法向偏移，避免像素级重合
  const pairEdgeGroups = new Map<string, number[]>();
  visibleEdges.forEach((edge, i) => {
    const key = edge.source < edge.target ? `${edge.source}|${edge.target}` : `${edge.target}|${edge.source}`;
    const list = pairEdgeGroups.get(key) ?? [];
    list.push(i);
    pairEdgeGroups.set(key, list);
  });

  return (
    <div className="space-y-3">
      {toolbar}
      {unlinkedBox}
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="min-w-0 flex-1 rounded-xl border border-line bg-inset/50 p-2">
          {visibleEdges.length === 0 && (
            <div className="mb-2 rounded-lg border border-dashed border-line bg-raised/60 px-2.5 py-1.5 text-[11px] text-fg-muted">
              当前关系边不足（仅 1 条消息或角色间尚未产生共现、好感变化与互相点名），暂显示为独立节点；继续对话或补充角色关系原文后会自动连线。
            </div>
          )}
          <svg
            data-testid="relation-canvas"
            viewBox={`0 0 ${RELATION_VIEWBOX_WIDTH} ${RELATION_VIEWBOX_HEIGHT}`}
            className="h-auto w-full"
            role="img"
            aria-label="关系图谱"
          >
            {visibleEdges.map((edge, i) => {
              const a = nodeById.get(edge.source)!;
              const b = nodeById.get(edge.target)!;
              const key = edge.source < edge.target ? `${edge.source}|${edge.target}` : `${edge.target}|${edge.source}`;
              const group = pairEdgeGroups.get(key) ?? [i];
              const slot = group.indexOf(i);
              const offset = group.length > 1 ? (slot - (group.length - 1) / 2) * 5 : 0;
              const dx = b.x - a.x;
              const dy = b.y - a.y;
              const len = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
              const nx = (-dy / len) * offset;
              const ny = (dx / len) * offset;
              const stroke = edgeStroke(edge);
              const label = edge.label || `${nodeName(edge.source)} ↔ ${nodeName(edge.target)}`;
              return (
                <g key={`${edge.source}-${edge.target}-${edge.kind}-${i}`}>
                  <line
                    data-testid="relation-edge"
                    x1={a.x + nx}
                    y1={a.y + ny}
                    x2={b.x + nx}
                    y2={b.y + ny}
                    stroke="currentColor"
                    strokeOpacity={0.75}
                    className={cn('cursor-pointer', stroke.className)}
                    strokeWidth={stroke.strokeWidth}
                    strokeDasharray={stroke.dashArray}
                    strokeLinecap="round"
                    onClick={() => handleEvidenceJump(edge.evidenceMsgIds?.[0])}
                  >
                    <title>{label}</title>
                  </line>
                </g>
              );
            })}
            {layoutedNodes
              .filter((node) => !neighborIds || neighborIds.has(node.id))
              .map((node) => {
                return (
                  <g
                    key={node.id}
                    data-testid="relation-node"
                    data-node-id={node.id}
                    className="cursor-pointer"
                    onClick={() => onSelectNode(node.id)}
                  >
                    <circle
                      cx={node.x}
                      cy={node.y}
                      r={node.kind === 'player' ? 12 : 9}
                      className={
                        node.kind === 'player'
                          ? 'fill-accent stroke-white'
                          : node.present
                            ? 'fill-success/25 stroke-success'
                            : 'fill-raised stroke-fg-subtle'
                      }
                    />
                    <text
                      x={node.x}
                      y={node.y + 22}
                      textAnchor="middle"
                      className="fill-fg-muted text-[11px]"
                    >
                      {node.name.slice(0, 8)}
                    </text>
                    <title>{`${node.name}（${node.kind === 'player' ? '玩家' : node.present ? '在场' : '角色'}）`}</title>
                  </g>
                );
              })}
          </svg>
        </div>
        {detailPanel}
      </div>
    </div>
  );
};

export const StoryGraphModal: React.FC<StoryGraphModalProps> = ({
  open,
  onClose,
  onJumpToMessage,
}) => {
  const entities = useAppEntities();
  const sessionsSlice = useAppSessions();
  const actions = useAppActions();
  const sessions = sessionsSlice.sessions;
  const activeSession = sessionsSlice.activeSession;
  const characters = entities.characters;
  const personas = entities.personas;
  const summaries = entities.summaries;
  const switchSession = actions.switchSession;

  const [tab, setTab] = useState<GraphTab>('tree');
  const [compareAId, setCompareAId] = useState<string>(() => activeSession.id);
  const [compareBId, setCompareBId] = useState<string>(
    () =>
      sessions.find((s) => s.id !== activeSession.id && s.parentSessionId === activeSession.id)?.id ||
      sessions.find((s) => s.id !== activeSession.id)?.id ||
      activeSession.id
  );
  const [relationFilterId, setRelationFilterId] = useState<string>('');
  const [selectedRelationId, setSelectedRelationId] = useState<string>('');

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

  const relationGraph = useMemo(
    () =>
      buildRelationGraph({
        characters,
        session: activeSession,
        messages: activeSession.messages,
      }),
    [characters, activeSession]
  );
  const affectionSummaries = useMemo(
    () => summarizeAffectionHistory(buildAffectionHistory(activeSession.messages, characters.slice())),
    [activeSession, characters]
  );
  const layoutedNodes = useMemo(() => layoutRelationGraph(relationGraph), [relationGraph]);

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
                className="rounded px-1.5 py-0.5 text-[11px] border border-line hover:bg-hover cursor-pointer"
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
          <Button
            size="xs"
            variant={tab === 'relations' ? 'primary' : 'ghost'}
            onClick={() => setTab('relations')}
          >
            <Network className="h-3.5 w-3.5" />
            关系 ({relationGraph.nodes.length})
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

        {tab === 'relations' && (
          <RelationGraphView
            graph={relationGraph}
            layoutedNodes={layoutedNodes}
            summaries={affectionSummaries}
            filterId={relationFilterId}
            selectedId={selectedRelationId}
            onFilterChange={setRelationFilterId}
            onSelectNode={(id) => setSelectedRelationId(id)}
            onJumpToMessage={onJumpToMessage}
            onClose={onClose}
          />
        )}
      </div>
    </Modal>
  );
};
