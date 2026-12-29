/**
 * 世界账本卡片：时间 / 地点 / 天气、在场角色、离队待办、标记与关键物品。
 *
 * 只做组合与文本字段编辑；各子区块自带 memo，互不触发重渲染。
 */
import React from 'react';
import { BookOpen } from 'lucide-react';
import type { Character, PendingWorldTask, WorldLedger } from '../../types/index.ts';
import { Field, Input, SectionCard } from '../ui/index.ts';
import { SceneCastSection } from './SceneCastSection.tsx';
import { SceneInventorySection } from './SceneInventorySection.tsx';
import { ScenePendingTasks } from './ScenePendingTasks.tsx';
import { SceneWorldFlags } from './SceneWorldFlags.tsx';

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

interface SceneWorldSectionProps {
  worldState: WorldLedger;
  people: Character[];
  presentIds: string[];
  unknownPresentIds: string[];
  flagKeys: string[];
  inventoryHolders: string[];
  pendingTasks: PendingWorldTask[];
  filterQuery?: string;
  canRecall: boolean;
  onTogglePresent: (id: string) => void;
  onCommitLedgerField: (key: 'timeLabel' | 'weather' | 'location', raw: string) => void;
  onAddPendingTask: (entry: PendingWorldTask) => void;
  onRemovePendingTask: (task: PendingWorldTask) => void;
  onRecallPendingTask: (task: PendingWorldTask) => void;
  onMoveFlag: (fromId: string, toId: string) => void;
  onAddFlag: (key: string, rawValue: string) => void;
  onRemoveFlag: (key: string) => void;
  onClearFlags?: () => void;
  onMoveHolder: (fromId: string, toId: string) => void;
  onMoveInventoryItem: (fromId: string, toId: string) => void;
  onAddItem: (holder: string, item: string) => void;
  onRemoveItem: (holder: string, item: string) => void;
}

export const SceneWorldSection: React.FC<SceneWorldSectionProps> = React.memo(({
  worldState,
  people,
  presentIds,
  unknownPresentIds,
  flagKeys,
  inventoryHolders,
  pendingTasks,
  filterQuery = '',
  canRecall,
  onTogglePresent,
  onCommitLedgerField,
  onAddPendingTask,
  onRemovePendingTask,
  onRecallPendingTask,
  onMoveFlag,
  onAddFlag,
  onRemoveFlag,
  onClearFlags,
  onMoveHolder,
  onMoveInventoryItem,
  onAddItem,
  onRemoveItem,
}) => (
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
        onCommit={(v) => onCommitLedgerField('location', v)}
      />
      <LedgerTextField
        label="时间"
        value={worldState.timeLabel}
        placeholder="黄昏 / 第2天 14:30"
        onCommit={(v) => onCommitLedgerField('timeLabel', v)}
      />
      <LedgerTextField
        label="天气"
        value={worldState.weather}
        placeholder="小雨"
        onCommit={(v) => onCommitLedgerField('weather', v)}
      />
    </div>

    <SceneCastSection
      people={people}
      presentIds={presentIds}
      unknownPresentIds={unknownPresentIds}
      filterQuery={filterQuery}
      onTogglePresent={onTogglePresent}
    />

    {/* 离队去向与返程约定：可一键催回 / 标记归来，也可手动登记 */}
    <ScenePendingTasks
      tasks={pendingTasks}
      people={people}
      canRecall={canRecall}
      onAdd={onAddPendingTask}
      onRemove={onRemovePendingTask}
      onRecall={onRecallPendingTask}
    />

    <SceneWorldFlags
      worldState={worldState}
      flagKeys={flagKeys}
      onMoveFlag={onMoveFlag}
      onAddFlag={onAddFlag}
      onRemoveFlag={onRemoveFlag}
      onClearFlags={onClearFlags}
    />

    <SceneInventorySection
      worldState={worldState}
      inventoryHolders={inventoryHolders}
      people={people}
      filterQuery={filterQuery}
      onMoveHolder={onMoveHolder}
      onMoveInventoryItem={onMoveInventoryItem}
      onAddItem={onAddItem}
      onRemoveItem={onRemoveItem}
    />
  </SectionCard>
));
