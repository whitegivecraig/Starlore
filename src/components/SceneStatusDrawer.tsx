/**
 * 本场剧场档案：抽屉与 PC 右侧停靠栏共用。
 *
 * 主文件只负责状态编排与区块组合；世界账本 / 好感度 / 扩展面板分别落在
 * src/components/scene/ 下的 memo 子区块里，对外导出保持不变。
 */
import React, { useCallback, useMemo } from 'react';
import { Heart } from 'lucide-react';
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

      <SceneWorldSection
        worldState={worldState}
        people={people}
        presentIds={presentIds}
        unknownPresentIds={unknownPresentIds}
        flagKeys={flagKeys}
        inventoryHolders={inventoryHolders}
        pendingTasks={pendingTasks}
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
        people={people}
        activeSessionCast={activeSessionCast}
        activeCastIdSet={activeCastIdSet}
        onEditCharacters={() => openSettingsTab('characters')}
      />

      <SceneExtensionsSection
        customVars={customVars}
        activeWorldbook={activeWorldbook}
        matchedEntries={matchedEntries}
        plot={plot}
        sideExtensions={sideExtensions}
        onManageWorldbooks={() => openSettingsTab('worldbooks')}
        onAdjustPlot={() => openSettingsTab('plot')}
        onManageExtensions={() => openSettingsTab('extensions')}
        onSendDirective={onSendDirective}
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
