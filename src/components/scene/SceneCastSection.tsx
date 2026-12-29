/**
 * 本场在场角色：世界账本卡片内的在场开关。
 *
 * 原实现内联在 SceneStatusDrawer；抽成 memo 组件后，账本其它区块变化
 * （标记 / 物品编辑）不会让在场 chip 列表一起重渲染。
 */
import React from 'react';
import { Check } from 'lucide-react';
import type { Character } from '../../types/index.ts';
import { cn } from '../ui/index.ts';

interface SceneCastSectionProps {
  people: Character[];
  presentIds: string[];
  unknownPresentIds: string[];
  filterQuery?: string;
  onTogglePresent: (id: string) => void;
}

export const SceneCastSection: React.FC<SceneCastSectionProps> = React.memo(({
  people,
  presentIds,
  unknownPresentIds,
  filterQuery = '',
  onTogglePresent,
}) => {
  const shownPeople = filterQuery
    ? people.filter((p) => p.name.toLowerCase().includes(filterQuery))
    : people;
  const shownUnknown = filterQuery
    ? unknownPresentIds.filter((id) => id.toLowerCase().includes(filterQuery))
    : unknownPresentIds;
  return (
  <div>
    <div className="mb-1 text-[11px] text-fg-muted">在场角色</div>
    <div className="flex flex-wrap gap-1.5">
      {shownPeople.map((person) => {
        const active = presentIds.includes(person.id);
        return (
          <button
            key={person.id}
            type="button"
            aria-pressed={active}
            onClick={() => onTogglePresent(person.id)}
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
      {shownUnknown.map((id) => (
        <button
          key={id}
          type="button"
          aria-pressed
          onClick={() => onTogglePresent(id)}
          title={`将 ${id} 移出在场角色`}
          className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full border border-accent-line bg-accent-soft px-2.5 py-1 text-[11px] text-accent"
        >
          <Check className="h-3 w-3 shrink-0" />
          {id}
        </button>
      ))}
      {shownPeople.length === 0 && shownUnknown.length === 0 && (
        <p className="text-[11px] text-fg-subtle">{filterQuery ? '没有匹配的在场角色。' : '暂无在场角色。'}</p>
      )}
    </div>
  </div>
  );
});
