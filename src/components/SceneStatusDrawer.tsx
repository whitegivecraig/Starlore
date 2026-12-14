import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  GripVertical,
  Heart,
  History,
  Plus,
  Puzzle,
  Route,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import {
  useAppActions,
  useAppConfig,
  useAppEntities,
  useAppSessions,
} from '../store/useAppStore.ts';
import { readCharacterAffection, readCustomVariables } from '../utils/affection.ts';
import { moveById, orderedKeys } from '../utils/arrayOrder.ts';
import {
  buildAffectionHistory,
  formatAffectionHistory,
  summarizeAffectionHistory,
} from '../utils/affectionHistory.ts';
import { copyText } from '../utils/clipboard.ts';
import { MAX_ACTIVE_CAST, pickActiveCast } from '../utils/contextBudget.ts';
import {
  extractSectionBody,
  latestSummaryOf,
} from '../utils/sessionMemory.ts';
import {
  applyWorldStatePatch,
  derivePendingTaskId,
  MAX_PENDING_DUE_CHARS,
  MAX_PENDING_TASK_CHARS,
  normalizeWorldLedger,
} from '../utils/worldState.ts';
import { AvatarInline } from './Avatar.tsx';
import { SandboxFrame } from './SandboxFrame.tsx';
import {
  Badge,
  Button,
  cn,
  Drawer,
  EmptyState,
  Field,
  IconButton,
  Input,
  SectionCard,
  Select,
  Switch,
} from './ui/index.ts';
import type { SettingsTab } from './chat/types.ts';
import type { PendingWorldTask, WorldLedger } from '../types/index.ts';

/** 世界账本文本字段：失焦或回车时提交，避免每敲一个字就写一次存档 */
const LedgerTextField: React.FC<{
  label: string;
  value?: string;
  placeholder: string;
  className?: string;
  onCommit: (value: string) => void;
}> = ({ label, value, placeholder, className, onCommit }) => (
  <Field label={label} className={className}>
    <Input
      // key 跟着已保存值走：外部更新时重挂载刷新，本地输入期间不会被打断
      key={value ?? ''}
      defaultValue={value ?? ''}
      onBlur={(e) => {
        if (e.target.value.trim() !== (value ?? '').trim()) onCommit(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      placeholder={placeholder}
    />
  </Field>
);

/** 世界标记值：true/false → 布尔，纯数字 → 数字，其余按文本 */
function parseFlagInput(raw: string): string | number | boolean {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

interface SceneStatusBodyProps {
  matchedEntries: string[];
  onClose: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onSendDirective?: (text: string) => void;
}

interface SceneStatusDrawerProps extends SceneStatusBodyProps {
  open: boolean;
}

/** 档案面板内容：抽屉与 PC 右侧停靠栏共用，自身只负责渲染 */
export const SceneStatusBody: React.FC<SceneStatusBodyProps> = React.memo(({
  matchedEntries,
  onClose,
  onOpenSettings,
  onSendDirective,
}) => {
  // 缩小订阅面：配置 / 实体 / 存档 / actions 分开取，旁侧面板只跟随自己依赖的切片更新
  const { activeSession } = useAppSessions();
  const { activeCharacter, activeSessionCast, activeWorldbook, summaries } = useAppEntities();
  const { extensions = [] } = useAppConfig();
  const { updateSessionMeta, updateWorldState } = useAppActions();
  const sideExtensions = extensions.filter((e) => e.enabled && e.mount === 'side-panel');

  const trackingEnabled = activeSession.trackAffection !== false;
  const people = useMemo(
    () => [activeCharacter, ...activeSessionCast],
    [activeCharacter, activeSessionCast]
  );
  const customVars = readCustomVariables(activeSession.variables);
  const plot = activeSession.plot?.enabled ? activeSession.plot : null;

  // ── 世界账本：脏数据先归一化，编辑后整体替换写回（支持删除字段 / 清空列表） ──
  const worldState = useMemo(
    () => normalizeWorldLedger(activeSession.worldState),
    [activeSession.worldState]
  );
  const commitLedger = (next: WorldLedger) =>
    updateWorldState(activeSession.id, next, { replace: true });
  const commitLedgerField = (key: 'timeLabel' | 'weather' | 'location', raw: string) => {
    const next: WorldLedger = { ...worldState };
    const text = raw.trim();
    if (text) next[key] = text;
    else delete next[key];
    commitLedger(next);
  };

  // ── 离队待办：展示 / 一键催回 / 标记归来 / 手动登记；写回复用同一套纯逻辑，保证上限与去重一致 ──
  const pendingTasks = worldState.pendingTasks ?? [];
  const [pendingFormOpen, setPendingFormOpen] = useState(false);
  const [newTaskCharacter, setNewTaskCharacter] = useState('');
  const [newTaskTask, setNewTaskTask] = useState('');
  const [newTaskDue, setNewTaskDue] = useState('');

  const removePendingTask = (task: PendingWorldTask) => {
    commitLedger(applyWorldStatePatch(worldState, { pendingTasksDone: [task.id] }));
  };
  const recallPendingTask = (task: PendingWorldTask) => {
    onSendDirective?.(
      `安排「${task.characterName}」完成「${task.task}」并带着进展/结果回到当前现场。`
    );
    // 收起抽屉，让玩家立刻看到角色回归后的下一段演出
    onClose();
  };
  const addPendingTask = () => {
    const name = newTaskCharacter.trim();
    const task = Array.from(newTaskTask.trim())
      .slice(0, MAX_PENDING_TASK_CHARS)
      .join('');
    if (!name || !task) return;
    const known = people.find((p) => p.name === name);
    const dueHint = Array.from(newTaskDue.trim())
      .slice(0, MAX_PENDING_DUE_CHARS)
      .join('');
    const entry: PendingWorldTask = {
      id: derivePendingTaskId(known?.id, name, task),
      ...(known?.id ? { characterId: known.id } : {}),
      characterName: name,
      task,
      ...(dueHint ? { dueHint } : {}),
    };
    commitLedger(applyWorldStatePatch(worldState, { pendingTasksAdd: [entry] }));
    setNewTaskCharacter('');
    setNewTaskTask('');
    setNewTaskDue('');
    setPendingFormOpen(false);
  };

  const presentIds = worldState.presentCharacterIds ?? [];
  const togglePresent = (id: string) => {
    const next = new Set(presentIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    commitLedger({ ...worldState, presentCharacterIds: Array.from(next) });
  };
  const unknownPresentIds = presentIds.filter((id) => !people.some((p) => p.id === id));

  // 离队待办的角色信号：与 promptBuilder 的选角打分完全同口径（含未匹配到 id 的名字兜底）
  const pendingTaskCharacterIds = Array.from(
    new Set(
      pendingTasks
        .map((task) => (typeof task.characterId === 'string' ? task.characterId.trim() : ''))
        .filter(Boolean)
    )
  );
  const pendingTaskCharacterNames = Array.from(
    new Set(
      pendingTasks
        .map((task) =>
          typeof task.characterName === 'string' ? task.characterName.trim() : ''
        )
        .filter(Boolean)
    )
  );

  /**
   * 配角超编时复刻 promptBuilder 的选角信号，算出本轮真正注入提示词的 5 位。
   * 返回 null 表示未触发上限（无需展示休眠徽标）。
   */
  const activeCastIdSet = useMemo(() => {
    if (activeSessionCast.length <= MAX_ACTIVE_CAST) return null;
    const latest = latestSummaryOf(summaries, activeSession.id);
    const memoryHintParts = latest
      ? [
          extractSectionBody(latest.content, '未解决悬念'),
          extractSectionBody(latest.content, '关系现状'),
        ]
          .map((part) => part.trim())
          .filter(Boolean)
      : [];
    const picked = pickActiveCast(
      activeSessionCast,
      activeSession.messages ?? [],
      { kind: 'main', id: activeCharacter.id },
      {
        presentCharacterIds: worldState.presentCharacterIds,
        pendingTaskCharacterIds,
        pendingTaskCharacterNames,
        memoryHintText: memoryHintParts.length > 0 ? memoryHintParts.join('\n') : undefined,
      }
    );
    return new Set(picked.map((c) => c.id));
  }, [
    activeSessionCast,
    activeSession.messages,
    activeSession.id,
    activeCharacter.id,
    worldState.presentCharacterIds,
    pendingTaskCharacterIds,
    pendingTaskCharacterNames,
    summaries,
  ]);


  const [newFlagKey, setNewFlagKey] = useState('');
  const [newFlagValue, setNewFlagValue] = useState('');
  // 世界标记 / 物品分组的展示顺序：以用户拖出来的顺序为准，新条目补到尾部
  const flagKeys = orderedKeys(Object.keys(worldState.flags ?? {}), worldState.flagOrder);
  const inventoryHolders = orderedKeys(
    Object.keys(worldState.inventory ?? {}),
    worldState.inventoryOrder
  );
  /** 条目拖拽：id 带类目前缀（flag: / holder: / item:），跨类目不串拖 */
  const [draggingEntry, setDraggingEntry] = useState<string | null>(null);
  const [dropEntry, setDropEntry] = useState<string | null>(null);
  // 物品 chip 嵌在持有者卡里、两层都可拖：阻止冒泡，避免父层把手覆盖 draggingEntry
  const entryDragSource = (id: string) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.stopPropagation();
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', id);
      setDraggingEntry(id);
    },
    onDragEnd: () => {
      setDraggingEntry(null);
      setDropEntry(null);
    },
  });
  const entryDropTarget = (
    id: string,
    scope: string,
    onMove: (from: string, to: string) => void
  ) => ({
    onDragOver: (e: React.DragEvent) => {
      e.stopPropagation();
      if (!draggingEntry || draggingEntry === id || !draggingEntry.startsWith(scope)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropEntry(id);
    },
    onDragLeave: () => setDropEntry((prev) => (prev === id ? null : prev)),
    onDrop: (e: React.DragEvent) => {
      e.stopPropagation();
      e.preventDefault();
      const from = draggingEntry;
      setDraggingEntry(null);
      setDropEntry(null);
      if (from && from !== id) onMove(from, id);
    },
  });
  const moveFlag = (fromId: string, toId: string) => {
    const next = moveById(flagKeys, (key) => key, fromId.slice('flag:'.length), toId.slice('flag:'.length));
    commitLedger({ ...worldState, flagOrder: next });
  };
  const moveHolder = (fromId: string, toId: string) => {
    const next = moveById(
      inventoryHolders,
      (h) => h,
      fromId.slice('holder:'.length),
      toId.slice('holder:'.length)
    );
    commitLedger({ ...worldState, inventoryOrder: next });
  };
  const moveInventoryItem = (fromId: string, toId: string) => {
    const [fromHolder, fromItem] = fromId.slice('item:'.length).split('∥');
    const [toHolder, toItem] = toId.slice('item:'.length).split('∥');
    if (fromHolder !== toHolder) return; // 组内排序，不跨持有者
    const items = worldState.inventory?.[fromHolder];
    if (!items) return;
    const nextItems = moveById(items, (x) => x, fromItem, toItem);
    commitLedger({
      ...worldState,
      inventory: { ...(worldState.inventory ?? {}), [fromHolder]: nextItems },
    });
  };
  const addFlag = () => {
    const key = newFlagKey.trim();
    if (!key) return;
    commitLedger({
      ...worldState,
      flags: { ...(worldState.flags ?? {}), [key]: parseFlagInput(newFlagValue) },
    });
    setNewFlagKey('');
    setNewFlagValue('');
  };
  const removeFlag = (key: string) => {
    const flags = { ...(worldState.flags ?? {}) };
    delete flags[key];
    commitLedger({ ...worldState, flags });
  };

  const [newItemHolder, setNewItemHolder] = useState('player');
  const [newItemName, setNewItemName] = useState('');
  const addItem = () => {
    const holder = newItemHolder.trim() || 'player';
    const item = newItemName.trim();
    if (!item) return;
    const inventory = { ...(worldState.inventory ?? {}) };
    inventory[holder] = Array.from(new Set([...(inventory[holder] ?? []), item]));
    commitLedger({ ...worldState, inventory });
    setNewItemName('');
  };
  const removeItem = (holder: string, item: string) => {
    const inventory = { ...(worldState.inventory ?? {}) };
    const items = (inventory[holder] ?? []).filter((x) => x !== item);
    if (items.length > 0) inventory[holder] = items;
    else delete inventory[holder];
    commitLedger({ ...worldState, inventory });
  };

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

        {/* ── 世界账本 ───────────────────────────────────── */}
        <SectionCard
          title="世界账本"
          icon={<BookOpen className="h-3.5 w-3.5 text-accent" />}
          aside={<span className="text-[11px] text-fg-subtle">随剧情自动维护，可手动校正</span>}
          bodyClassName="space-y-3"
        >
          <div className="grid grid-cols-2 gap-2">
            <LedgerTextField
              className="col-span-2"
              label="地点"
              value={worldState.location}
              placeholder="例如：旧港 · 星尘酒馆"
              onCommit={(v) => commitLedgerField('location', v)}
            />
            <LedgerTextField
              label="时间"
              value={worldState.timeLabel}
              placeholder="黄昏 / 第2天 14:30"
              onCommit={(v) => commitLedgerField('timeLabel', v)}
            />
            <LedgerTextField
              label="天气"
              value={worldState.weather}
              placeholder="小雨"
              onCommit={(v) => commitLedgerField('weather', v)}
            />
          </div>

          <div>
            <div className="mb-1 text-[11px] text-fg-muted">在场角色</div>
            <div className="flex flex-wrap gap-1.5">
              {people.map((person) => {
                const active = presentIds.includes(person.id);
                return (
                  <button
                    key={person.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePresent(person.id)}
                    title={active ? `将 ${person.name} 移出在场角色` : `将 ${person.name} 加入在场角色`}
                    className={cn(
                      'inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition-colors',
                      active
                        ? 'border-accent-line bg-accent-soft text-accent'
                        : 'border-line bg-raised text-fg-muted hover:border-accent/50 hover:text-fg'
                    )}
                  >
                    {active && <Check className="h-3 w-3 shrink-0" />}
                    {person.name}
                  </button>
                );
              })}
              {unknownPresentIds.map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed
                  onClick={() => togglePresent(id)}
                  title={`将 ${id} 移出在场角色`}
                  className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full border border-accent-line bg-accent-soft px-2.5 py-1 text-[11px] text-accent"
                >
                  <Check className="h-3 w-3 shrink-0" />
                  {id}
                </button>
              ))}
              {people.length === 0 && unknownPresentIds.length === 0 && (
                <p className="text-[11px] text-fg-subtle">暂无在场角色。</p>
              )}
            </div>
          </div>

          {/* 离队去向与返程约定：可一键催回 / 标记归来，也可手动登记 */}
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-[11px] text-fg-muted">离队去向与返程约定</span>
              <button
                type="button"
                onClick={() => setPendingFormOpen((v) => !v)}
                className="shrink-0 cursor-pointer rounded px-1 py-1 text-[11px] text-accent hover:underline"
              >
                {pendingFormOpen ? '收起' : '＋ 登记'}
              </button>
            </div>

            {pendingTasks.length === 0 && !pendingFormOpen ? (
              <p className="text-[11px] text-fg-subtle">
                暂无离队角色。登记后，模型会在约定节点自然安排其带着进展归来。
              </p>
            ) : (
              <div className="space-y-1.5">
                {pendingTasks.map((task) => (
                  <div
                    key={task.id}
                    className="rounded-lg border border-line bg-inset/60 px-2 py-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-fg">
                            {task.characterName}
                          </span>
                          {task.dueHint && (
                            <Badge tone="neutral">预计 {task.dueHint}</Badge>
                          )}
                        </div>
                        <p className="mt-0.5 break-words text-[11px] text-fg-muted">
                          {task.task}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-wrap justify-end gap-1">
                        {onSendDirective && (
                          <Button
                            size="xs"
                            variant="accent-soft"
                            onClick={() => recallPendingTask(task)}
                          >
                            安排现在回来
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => removePendingTask(task)}
                        >
                          已归来
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {pendingFormOpen && (
              <div className="mt-1.5 space-y-1.5 rounded-lg border border-line bg-inset/40 p-2">
                <datalist id="scene-status-pending-characters">
                  {people.map((person) => (
                    <option key={person.id} value={person.name} />
                  ))}
                </datalist>
                <Field label="角色（可选已有角色，或自由输入名字）">
                  <Input
                    list="scene-status-pending-characters"
                    value={newTaskCharacter}
                    onChange={(e) => setNewTaskCharacter(e.target.value)}
                    placeholder="例如：老周"
                    aria-label="离队角色"
                    className="h-9 min-w-0"
                  />
                </Field>
                <Field label={`去做什么（必填，${MAX_PENDING_TASK_CHARS} 字内）`}>
                  <Input
                    value={newTaskTask}
                    onChange={(e) => setNewTaskTask(e.target.value)}
                    placeholder="例如：去旧港查探线索"
                    maxLength={MAX_PENDING_TASK_CHARS}
                    aria-label="离队角色要去做的事"
                    className="h-9 min-w-0"
                  />
                </Field>
                <Field
                  label={`预计何时 / 何条件返回（选填，${MAX_PENDING_DUE_CHARS} 字内）`}
                >
                  <Input
                    value={newTaskDue}
                    onChange={(e) => setNewTaskDue(e.target.value)}
                    placeholder="例如：拿到情报后 / 第2天清晨"
                    maxLength={MAX_PENDING_DUE_CHARS}
                    aria-label="预计返回节点"
                    className="h-9 min-w-0"
                  />
                </Field>
                <div className="flex justify-end">
                  <Button
                    size="xs"
                    variant="secondary"
                    icon={<Plus className="h-3 w-3" />}
                    onClick={addPendingTask}
                    disabled={!newTaskCharacter.trim() || !newTaskTask.trim()}
                  >
                    登记待办
                  </Button>
                </div>
              </div>
            )}
          </div>

          <div>
            <div className="mb-1 text-[11px] text-fg-muted">世界标记</div>
            {flagKeys.length === 0 ? (
              <p className="text-[11px] text-fg-subtle">暂无标记，例如 metBoss=true。</p>
            ) : (
              <div className="space-y-1">
                {flagKeys.map((key) => {
                  const value = worldState.flags?.[key];
                  const entryId = `flag:${key}`;
                  return (
                    <div
                      key={key}
                      {...entryDragSource(entryId)}
                      {...entryDropTarget(entryId, 'flag:', moveFlag)}
                      className={cn(
                        'flex items-center gap-2 rounded-lg border bg-inset/60 px-2 py-1 transition-colors',
                        dropEntry === entryId && draggingEntry !== entryId
                          ? 'border-accent bg-accent-soft/30'
                          : 'border-line',
                        draggingEntry === entryId && 'opacity-50'
                      )}
                    >
                      <GripVertical
                        className="h-3.5 w-3.5 shrink-0 cursor-grab text-fg-subtle active:cursor-grabbing"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate text-[11px] text-fg-muted">{key}</span>
                      <span className="shrink-0 text-[11px] font-medium text-fg tabular-nums">
                        {String(value)}
                      </span>
                      <IconButton
                        size="icon-sm"
                        label={`删除标记 ${key}`}
                        onClick={() => removeFlag(key)}
                        className="h-8 w-8"
                      >
                        <X className="h-3 w-3" />
                      </IconButton>
                    </div>
                  );
                })}
              </div>
            )}
            {/* 用网格分配列宽：Input 自带 w-full，靠 flex + 固定宽度会在窄屏把行撑出卡片 */}
            <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_4.5rem_auto] items-center gap-1.5">
              <Input
                value={newFlagKey}
                onChange={(e) => setNewFlagKey(e.target.value)}
                placeholder="标记名"
                aria-label="新增世界标记的名称"
                className="h-9 min-w-0"
              />
              <Input
                value={newFlagValue}
                onChange={(e) => setNewFlagValue(e.target.value)}
                placeholder="值"
                aria-label="新增世界标记的值"
                className="h-9"
              />
              <Button
                size="xs"
                variant="secondary"
                icon={<Plus className="h-3 w-3" />}
                onClick={addFlag}
                disabled={!newFlagKey.trim()}
                className="min-h-9 shrink-0 px-2.5"
              >
                添加
              </Button>
            </div>
          </div>

          <div>
            <div className="mb-1 text-[11px] text-fg-muted">关键物品</div>
            {inventoryHolders.length === 0 ? (
              <p className="text-[11px] text-fg-subtle">暂无记录，按持有者登记关键物品。</p>
            ) : (
              <div className="space-y-1.5">
                {inventoryHolders.map((holder) => {
                  const items = worldState.inventory?.[holder] ?? [];
                  const holderName =
                    holder === 'player'
                      ? '我（player）'
                      : people.find((p) => p.id === holder || p.name === holder)?.name ?? holder;
                  const holderId = `holder:${holder}`;
                  return (
                    <div
                      key={holder}
                      {...entryDragSource(holderId)}
                      {...entryDropTarget(holderId, 'holder:', moveHolder)}
                      className={cn(
                        'rounded-lg border bg-inset/60 px-2 py-1.5 transition-colors',
                        dropEntry === holderId && draggingEntry !== holderId
                          ? 'border-accent bg-accent-soft/30'
                          : 'border-line',
                        draggingEntry === holderId && 'opacity-50'
                      )}
                    >
                      <div className="mb-1 flex items-center gap-1 text-[11px] text-fg-subtle">
                        <GripVertical
                          className="h-3 w-3 shrink-0 cursor-grab active:cursor-grabbing"
                          aria-hidden="true"
                        />
                        {holderName}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {items.map((item) => {
                          const itemId = `item:${holder}∥${item}`;
                          return (
                            <span
                              key={item}
                              {...entryDragSource(itemId)}
                              {...entryDropTarget(itemId, 'item:', moveInventoryItem)}
                              className={cn(
                                'inline-flex max-w-full cursor-grab items-center gap-1 rounded-full border bg-raised px-1.5 py-px text-[11px] break-words text-fg-muted active:cursor-grabbing',
                                dropEntry === itemId && draggingEntry !== itemId
                                  ? 'border-accent bg-accent-soft/40'
                                  : 'border-line',
                                draggingEntry === itemId && 'opacity-50'
                              )}
                            >
                              <GripVertical
                                className="h-2.5 w-2.5 shrink-0 text-fg-subtle"
                                aria-hidden="true"
                              />
                              {item}
                              <button
                                type="button"
                                onClick={() => removeItem(holder, item)}
                                title={`删除物品 ${item}`}
                                aria-label={`删除物品 ${item}`}
                                className="-m-1 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-fg-subtle transition-colors hover:text-danger-fg"
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="mt-1.5 grid grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-1.5">
              <Input
                value={newItemHolder}
                onChange={(e) => setNewItemHolder(e.target.value)}
                placeholder="持有者"
                aria-label="物品持有者（角色 id 或 player）"
                className="h-9"
              />
              <Input
                value={newItemName}
                onChange={(e) => setNewItemName(e.target.value)}
                placeholder="物品名"
                aria-label="新增关键物品名称"
                className="h-9 min-w-0"
              />
              <Button
                size="xs"
                variant="secondary"
                icon={<Plus className="h-3 w-3" />}
                onClick={addItem}
                disabled={!newItemName.trim()}
                className="min-h-9 shrink-0 px-2.5"
              >
                添加
              </Button>
            </div>
          </div>
        </SectionCard>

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
                <div className="truncate text-[11px] text-fg-muted">{item.key}</div>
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
              className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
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
                className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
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
  );
});

/** 窄屏/临时查看：左侧滑出抽屉，标题栏里有关闭按钮 */
export const SceneStatusDrawer: React.FC<SceneStatusDrawerProps> = React.memo((props) => (
  <Drawer
    open={props.open}
    onClose={props.onClose}
    title={
      <span className="inline-flex items-center gap-1.5">
        <Heart className="h-4 w-4 text-accent" />
        本场剧场档案
      </span>
    }
    widthClass="w-[92vw] max-w-md"
  >
    <SceneStatusBody {...props} />
  </Drawer>
));
