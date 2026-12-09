import React from 'react';
import { Heart } from 'lucide-react';
import { Badge } from '../ui';
import type { CharacterAffectionStatus } from '../../utils/affection';
import type { SceneMode } from '../../utils/promptBuilder';
import type { Character } from '../../types';

interface SceneStatusBarProps {
  characterName: string;
  trackAffection: boolean;
  mainAffection: CharacterAffectionStatus;
  sceneMode: SceneMode;
  multiSpeaker: boolean;
  speakerNames: string[];
  isolatedCount: number;
  isolatedNames: string[];
  activeCast: Character[];
  omittedCount: number;
  contextWindow: number;
  liveEntriesCount: number;
  stageEnabled?: boolean;
  stageOpen?: boolean;
  onToggleStage?: () => void;
  locationCardOpen?: boolean;
  onToggleLocationCard?: () => void;
  onOpenArchive: () => void;
  onToggleSceneMode: () => void;
  onOpenCharacters: () => void;
  /** 打开「本轮上下文透视」 */
  onOpenInspector?: () => void;
}

export const SceneStatusBar: React.FC<SceneStatusBarProps> = ({
  characterName,
  trackAffection,
  mainAffection,
  sceneMode,
  multiSpeaker,
  speakerNames,
  isolatedCount,
  isolatedNames,
  activeCast,
  omittedCount,
  contextWindow,
  liveEntriesCount,
  stageEnabled = true,
  stageOpen = false,
  onToggleStage,
  locationCardOpen = false,
  onToggleLocationCard,
  onOpenArchive,
  onToggleSceneMode,
  onOpenCharacters,
  onOpenInspector,
}) => {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ink/8 bg-surface/80 px-3 py-1.5 text-xs backdrop-blur-sm">
      <button
        type="button"
        onClick={onOpenArchive}
        className="flex min-w-0 items-center gap-2 rounded-full bg-ink/[0.04] px-2.5 py-1 text-left transition hover:bg-ink/[0.08]"
        title="查看本场剧场档案与好感度"
      >
        <Heart className="h-3.5 w-3.5 shrink-0 text-rose-500" />
        {trackAffection ? (
          <>
            <span className="truncate font-medium text-ink">{characterName}</span>
            <Badge tone={mainAffection.tier.tone}>
              {mainAffection.tier.label} · {mainAffection.score}
            </Badge>
            {mainAffection.mood && (
              <span className="hidden truncate text-[11px] text-muted sm:inline">
                心情：{mainAffection.mood}
              </span>
            )}
          </>
        ) : (
          <span className="truncate text-muted">好感追踪已暂停</span>
        )}
      </button>

      <div className="flex shrink-0 items-center gap-1">
        {(multiSpeaker || (sceneMode === 'solo' && isolatedCount > 0)) && (
          <button
            type="button"
            onClick={onToggleSceneMode}
            title={
              sceneMode === 'multi'
                ? `多人同场（${speakerNames.join('、')}），点击切换为单线隔离`
                : `单线隔离中（已隔离${isolatedNames.length ? `「${isolatedNames.join('、')}」的` : ''} ${isolatedCount} 条），点击切换为多人同场`
            }
            className="rounded-full border border-line bg-raised px-2 py-0.5 text-[11px] text-fg-muted transition hover:border-accent/50 hover:text-fg cursor-pointer"
          >
            {sceneMode === 'multi' ? `同场 ${speakerNames.length}` : `单线 · 隐${isolatedCount}`}
          </button>
        )}
        {activeCast.length > 0 && (
          <button
            type="button"
            onClick={onOpenCharacters}
            title={`本场配角：${activeCast.map((c) => c.name).join('、')}`}
            className="hidden rounded-full border border-success-line bg-success-soft px-2 py-0.5 text-[11px] text-success-fg transition hover:brightness-110 sm:inline-flex cursor-pointer"
          >
            配角 {activeCast.length}
          </button>
        )}
        {omittedCount > 0 && (
          <span
            title={`模型仅看最近 ${Math.max(2, contextWindow || 20)} 条及预算内历史，更早 ${omittedCount} 条已由摘要/RAG 接力`}
            className="hidden rounded-full bg-ink/[0.04] px-2 py-0.5 text-[11px] text-fg-subtle md:inline-flex"
          >
            摘要/RAG +{omittedCount}
          </span>
        )}
        {onOpenInspector && (
          <button
            type="button"
            onClick={onOpenInspector}
            title="查看本轮实际注入提示词的各段占比、命中的世界书条目与被预算裁掉的条目"
            className="shrink-0 rounded-full border border-line bg-raised px-2 py-0.5 text-[11px] text-fg-muted transition hover:border-accent/50 hover:text-fg cursor-pointer"
          >
            透视
          </button>
        )}
        {stageEnabled && onToggleStage && (
          <button
            type="button"
            onClick={onToggleStage}
            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] transition cursor-pointer ${
              stageOpen
                ? 'bg-accent/15 text-accent font-medium'
                : 'text-muted hover:bg-ink/[0.06] hover:text-ink'
            }`}
          >
            舞台
          </button>
        )}
        {onToggleLocationCard && (
          <button
            type="button"
            onClick={onToggleLocationCard}
            aria-pressed={locationCardOpen}
            title={locationCardOpen ? '收起右侧地点小卡片' : '展开右侧地点小卡片（默认关闭）'}
            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] transition cursor-pointer ${
              locationCardOpen
                ? 'bg-accent/15 text-accent font-medium'
                : 'text-muted hover:bg-ink/[0.06] hover:text-ink'
            }`}
          >
            地点
          </button>
        )}
        <button
          type="button"
          onClick={onOpenArchive}
          className="shrink-0 rounded-full px-2 py-0.5 text-[11px] text-muted transition hover:bg-ink/[0.06] hover:text-ink cursor-pointer"
        >
          本场档案
          {liveEntriesCount > 0 ? ` · ${liveEntriesCount}` : ''}
        </button>
      </div>
    </div>
  );
};
