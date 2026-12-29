/**
 * 本场剧场档案：抽屉与 PC 右侧停靠栏共用。
 *
 * 主文件只负责状态编排与区块组合；世界账本 / 好感度 / 扩展面板分别落在
 * src/components/scene/ 下的 memo 子区块里，对外导出保持不变。
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Heart, Loader2, RefreshCw, Search, X } from 'lucide-react';
import {
  useAppActions,
  useAppConfig,
  useAppEntities,
  useAppSessions,
} from '../store/useAppStore.ts';
import { readCustomVariables } from '../utils/affection.ts';
import { moveById, orderedKeys } from '../utils/arrayOrder.ts';
import { MAX_ACTIVE_CAST, pickActiveCast } from '../utils/contextBudget.ts';
import { extractSectionBody, latestSummaryOf } from '../utils/sessionMemory.ts';
import {
  applyWorldStatePatch,
  normalizeWorldLedger,
} from '../utils/worldState.ts';
import type { SettingsTab } from './chat/types.ts';
import type { PendingWorldTask, WorldLedger } from '../types/index.ts';
import { Drawer, Switch } from './ui/index.ts';
import { parseFlagInput } from './scene/sceneWorldLogic.ts';
import { SceneAffectionSection } from './scene/SceneAffectionSection.tsx';
import { SceneExtensionsSection } from './scene/SceneExtensionsSection.tsx';
import { SceneWorldSection } from './scene/SceneWorldSection.tsx';

interface SceneStatusBodyProps {
  matchedEntries: string[];
  onClose: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onSendDirective?: (text: string) => void;
  /** 需要定位的 ext_ctx 变量键：来自手机端扩展状态胶囊 */
  focusExtCtxKey?: string | null;
  /** 定位完成（或无需定位）后通知外部清空焦点，避免下次打开重复跳动 */
  onFocusExtCtxConsumed?: () => void;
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
  focusExtCtxKey,
  onFocusExtCtxConsumed,
}) => {
  // 缩小订阅面：配置 / 实体 / 存档 / actions 分开取，旁侧面板只跟随自己依赖的切片更新
  const { activeSession } = useAppSessions();
  const { activeCharacter, activeSessionCast, activeWorldbook, summaries } = useAppEntities();
  const { apiConfig, extensions = [] } = useAppConfig();
  const { updateMessageContent, updateSessionMeta, updateSessionVariables, updateWorldState } = useAppActions();
  const [syncingVars, setSyncingVars] = useState(false);
  const [varSyncNote, setVarSyncNote] = useState<string | null>(null);
  const [archiveQuery, setArchiveQuery] = useState('');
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
  const commitLedger = useCallback(
    (next: WorldLedger) => updateWorldState(activeSession.id, next, { replace: true }),
    [activeSession.id, updateWorldState]
  );
  const commitLedgerField = useCallback(
    (key: 'timeLabel' | 'weather' | 'location', raw: string) => {
      const next: WorldLedger = { ...worldState };
      const text = raw.trim();
      if (text) next[key] = text;
      else delete next[key];
      commitLedger(next);
    },
    [worldState, commitLedger]
  );

  // ── 离队待办：展示 / 一键催回 / 标记归来 / 手动登记；写回复用同一套纯逻辑，保证上限与去重一致 ──
  const pendingTasks = worldState.pendingTasks ?? [];
  const addPendingTask = useCallback(
    (entry: PendingWorldTask) => {
      commitLedger(applyWorldStatePatch(worldState, { pendingTasksAdd: [entry] }));
    },
    [worldState, commitLedger]
  );
  const removePendingTask = useCallback(
    (task: PendingWorldTask) => {
      commitLedger(applyWorldStatePatch(worldState, { pendingTasksDone: [task.id] }));
    },
    [worldState, commitLedger]
  );
  const recallPendingTask = useCallback(
    (task: PendingWorldTask) => {
      onSendDirective?.(
        `安排「${task.characterName}」完成「${task.task}」并带着进展/结果回到当前现场。`
      );
      // 收起抽屉，让玩家立刻看到角色回归后的下一段演出
      onClose();
    },
    [onSendDirective, onClose]
  );

  const presentIds = useMemo(
    () => worldState.presentCharacterIds ?? [],
    [worldState.presentCharacterIds]
  );
  const togglePresent = useCallback(
    (id: string) => {
      const next = new Set(presentIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      commitLedger({ ...worldState, presentCharacterIds: Array.from(next) });
    },
    [presentIds, worldState, commitLedger]
  );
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

  // 世界标记 / 物品分组的展示顺序：以用户拖出来的顺序为准，新条目补到尾部
  const flagKeys = useMemo(
    () => orderedKeys(Object.keys(worldState.flags ?? {}), worldState.flagOrder),
    [worldState.flags, worldState.flagOrder]
  );
  const inventoryHolders = useMemo(
    () => orderedKeys(Object.keys(worldState.inventory ?? {}), worldState.inventoryOrder),
    [worldState.inventory, worldState.inventoryOrder]
  );

  const moveFlag = useCallback(
    (fromId: string, toId: string) => {
      const next = moveById(flagKeys, (key) => key, fromId.slice('flag:'.length), toId.slice('flag:'.length));
      commitLedger({ ...worldState, flagOrder: next });
    },
    [flagKeys, worldState, commitLedger]
  );
  const moveHolder = useCallback(
    (fromId: string, toId: string) => {
      const next = moveById(
        inventoryHolders,
        (h) => h,
        fromId.slice('holder:'.length),
        toId.slice('holder:'.length)
      );
      commitLedger({ ...worldState, inventoryOrder: next });
    },
    [inventoryHolders, worldState, commitLedger]
  );
  const moveInventoryItem = useCallback(
    (fromId: string, toId: string) => {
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
    },
    [worldState, commitLedger]
  );
  const addFlag = useCallback(
    (key: string, rawValue: string) => {
      commitLedger({
        ...worldState,
        flags: { ...(worldState.flags ?? {}), [key]: parseFlagInput(rawValue) },
      });
    },
    [worldState, commitLedger]
  );
  const removeFlag = useCallback(
    (key: string) => {
      const flags = { ...(worldState.flags ?? {}) };
      delete flags[key];
      commitLedger({ ...worldState, flags });
    },
    [worldState, commitLedger]
  );
  const clearFlags = useCallback(() => {
    commitLedger({ ...worldState, flags: undefined, flagOrder: undefined });
  }, [worldState, commitLedger]);
  const addItem = useCallback(
    (holder: string, item: string) => {
      const inventory = { ...(worldState.inventory ?? {}) };
      inventory[holder] = Array.from(new Set([...(inventory[holder] ?? []), item]));
      commitLedger({ ...worldState, inventory });
    },
    [worldState, commitLedger]
  );
  const removeItem = useCallback(
    (holder: string, item: string) => {
      const inventory = { ...(worldState.inventory ?? {}) };
      const items = (inventory[holder] ?? []).filter((x) => x !== item);
      if (items.length > 0) inventory[holder] = items;
      else delete inventory[holder];
      commitLedger({ ...worldState, inventory });
    },
    [worldState, commitLedger]
  );

  const openSettingsTab = useCallback(
    (tab: SettingsTab) => {
      onClose();
      onOpenSettings(tab);
    },
    [onClose, onOpenSettings]
  );

  const handleSyncVarsFromLastReply = useCallback(async () => {
    const lastAi = [...(activeSession.messages ?? [])].reverse().find((m) => m.role === 'assistant');
    if (!lastAi) { setVarSyncNote('暂无可核对的 AI 回复'); return; }
    setSyncingVars(true);
    setVarSyncNote(null);
    try {
      const { syncVariablesFromReplyWithAi } = await import('../utils/varSidecarSync.ts');
      const res = await syncVariablesFromReplyWithAi({
        apiConfig,
        recentMessages: activeSession.messages ?? [],
        currentVariables: activeSession.variables,
        trackAffection: trackingEnabled,
        charName: activeCharacter.name,
        castNames: activeSessionCast.map((c) => c.name),
      });
      if (!res.changed) {
        setVarSyncNote('核对完成：最新剧情没有遗漏的状态或变量变更');
      } else {
        updateMessageContent(activeSession.id, lastAi.id, lastAi.content, false, { variables: res.nextVariables });
        setVarSyncNote(`已补算：${res.diffs.map((d) => d.text).join(' · ')}`);
      }
    } catch (err) {
      setVarSyncNote(err instanceof Error ? `补算失败：${err.message}` : '补算失败，请检查接口配置');
    } finally {
      setSyncingVars(false);
    }
  }, [activeSession, apiConfig, trackingEnabled, activeCharacter.name, activeSessionCast, updateMessageContent]);

  const totalInventoryItems = useMemo(
    () => Object.values(worldState.inventory ?? {}).reduce((sum, arr) => sum + arr.length, 0),
    [worldState.inventory]
  );
  const showArchiveFilter =
    people.length + totalInventoryItems + customVars.length >= 8 || archiveQuery.trim().length > 0;
  // 从胶囊跳进来时临时忽略筛选词（定位完成后再清空），避免目标变量被过滤掉
  const normalizedQuery = (focusExtCtxKey ? '' : archiveQuery).trim().toLowerCase();
  const filteredPeople = useMemo(
    () =>
      !normalizedQuery
        ? people
        : people.filter(
            (p) =>
              p.name.toLowerCase().includes(normalizedQuery) ||
              (p.tagline ?? '').toLowerCase().includes(normalizedQuery)
          ),
    [people, normalizedQuery]
  );
  const filteredCustomVars = useMemo(
    () =>
      !normalizedQuery
        ? customVars
        : customVars.filter(
            (item) =>
              item.key.toLowerCase().includes(normalizedQuery) ||
              String(item.value).toLowerCase().includes(normalizedQuery)
          ),
    [customVars, normalizedQuery]
  );
  const handleUpdateVar = useCallback(
    (key: string, value: string | number | null) => {
      updateSessionVariables(activeSession.id, { [key]: value });
    },
    [activeSession.id, updateSessionVariables]
  );
  const handleFocusConsumed = useCallback(() => {
    setArchiveQuery('');
    onFocusExtCtxConsumed?.();
  }, [onFocusExtCtxConsumed]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-[11px] text-fg-muted">
          {activeSession.title} · 好感度、关系与生效设定
        </p>
        <button
          type="button"
          onClick={() => void handleSyncVarsFromLastReply()}
          disabled={syncingVars}
          title="主模型忘记输出变量标签时，用旁路/当前模型补算最新一轮的状态变化"
          className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg border border-line bg-inset/80 px-2 py-1 text-[11px] text-fg-muted transition-colors hover:border-accent-line hover:text-fg disabled:opacity-50 cursor-pointer md:min-h-0"
        >
          {syncingVars ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
          AI 补算状态
        </button>
      </div>
      {varSyncNote && (
        <p className="rounded-lg border border-line/70 bg-inset/60 px-2.5 py-1.5 text-[11px] text-fg-muted">
          {varSyncNote}
        </p>
      )}
      {showArchiveFilter && (
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-fg-subtle" />
          <input
            type="text"
            value={archiveQuery}
            onChange={(e) => setArchiveQuery(e.target.value)}
            placeholder="快速筛选人物、物品或状态变量…"
            aria-label="筛选本场档案"
            className="w-full rounded-xl border border-line bg-inset/80 py-1.5 pr-7 pl-8 text-xs text-fg placeholder:text-fg-subtle focus:border-accent-line focus:outline-none"
          />
          {archiveQuery && (
            <button
              type="button"
              onClick={() => setArchiveQuery('')}
              aria-label="清空筛选"
              className="absolute right-2 rounded p-0.5 text-fg-subtle hover:text-fg cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}
      <Switch
        checked={trackingEnabled}
        onChange={(checked) => updateSessionMeta(activeSession.id, { trackAffection: checked })}
        label="启用好感度与情绪追踪"
        description="开启后 AI 会在剧情推进时自动微调人物好感与心情（随每条消息存快照，重生成或分支可精准回滚）。"
      />

      <SceneWorldSection
        worldState={worldState}
        people={people}
        presentIds={presentIds}
        unknownPresentIds={unknownPresentIds}
        flagKeys={flagKeys}
        inventoryHolders={inventoryHolders}
        pendingTasks={pendingTasks}
        filterQuery={normalizedQuery}
        canRecall={Boolean(onSendDirective)}
        onTogglePresent={togglePresent}
        onCommitLedgerField={commitLedgerField}
        onAddPendingTask={addPendingTask}
        onRemovePendingTask={removePendingTask}
        onRecallPendingTask={recallPendingTask}
        onMoveFlag={moveFlag}
        onAddFlag={addFlag}
        onRemoveFlag={removeFlag}
        onClearFlags={clearFlags}
        onMoveHolder={moveHolder}
        onMoveInventoryItem={moveInventoryItem}
        onAddItem={addItem}
        onRemoveItem={removeItem}
      />

      <SceneAffectionSection
        activeSession={activeSession}
        people={filteredPeople}
        activeSessionCast={activeSessionCast}
        activeCastIdSet={activeCastIdSet}
        onEditCharacters={() => openSettingsTab('characters')}
      />

      <SceneExtensionsSection
        customVars={filteredCustomVars}
        hasAnyCustomVars={customVars.length > 0}
        onUpdateVar={handleUpdateVar}
        activeWorldbook={activeWorldbook}
        matchedEntries={matchedEntries}
        plot={plot}
        sideExtensions={sideExtensions}
        onManageWorldbooks={() => openSettingsTab('worldbooks')}
        onAdjustPlot={() => openSettingsTab('plot')}
        onManageExtensions={() => openSettingsTab('extensions')}
        onSendDirective={onSendDirective}
        focusExtCtxKey={focusExtCtxKey}
        onFocusExtCtxConsumed={handleFocusConsumed}
      />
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
