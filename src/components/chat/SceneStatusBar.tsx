import React, { useEffect, useState } from 'react';
import {
  Clapperboard,
  Eye,
  Heart,
  Layers,
  MapPin,
  MoreHorizontal,
  Puzzle,
  UserRound,
  Users,
} from 'lucide-react';
import { Badge, cn } from '../ui/index.ts';
import { useAndroidBack } from '../../hooks/useAndroidBack.ts';
import { BACK_PRIORITY_SUBMENU } from '../../utils/androidBackStack.ts';
import type { CharacterAffectionStatus } from '../../utils/affection.ts';
import type { SceneMode } from '../../utils/promptBuilder.ts';
import type { VariableMap } from '../../utils/macroRegistry.ts';
import { parseExtContextChips } from '../../utils/extContextChips.ts';
import type { Character, WorldLedger } from '../../types/index.ts';
import {
  FEATURE_VISIBILITY_CHANGE_EVENT,
  loadFeatureVisibilityPrefs,
  resolveVisibleFeatures,
  type FeatureUsageContext,
  type FeatureVisibilityPrefs,
} from '../../utils/featureVisibility.ts';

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
  /** 结构化世界状态：地点 / 时间标签，为空时保持原有显示 */
  worldState?: WorldLedger;
  stageEnabled?: boolean;
  stageOpen?: boolean;
  onToggleStage?: () => void;
  vnMode?: boolean;
  onToggleVnMode?: () => void;
  locationCardOpen?: boolean;
  onToggleLocationCard?: () => void;
  onOpenArchive: () => void;
  onToggleSceneMode: () => void;
  onOpenCharacters: () => void;
  /** 打开「本轮上下文透视」 */
  onOpenInspector?: () => void;
  /** 会话变量：读取扩展面板通过 Bridge v2 回传的 ext_ctx:* 状态（仅窄屏渲染为胶囊条） */
  variables?: VariableMap;
  /** 点击扩展状态胶囊：直接打开本场档案并定位到对应 ext_ctx 变量 */
  onOpenExtCtx?: (key: string) => void;
}

type MenuTone = 'info' | 'neutral' | 'warn' | 'success' | 'cast';

/** 「更多」里的一项：图标 + 文字 + 状态徽标，图标看不懂时文字能兜住 */
interface SecondaryItem {
  key: string;
  icon: React.ReactNode;
  label: string;
  badge?: { text: string; tone: MenuTone };
  title?: string;
  onSelect: () => void;
}

/** 统一的核心 pill 尺寸：h-6 / rounded-full / text-[11px] / px-2，保证一行内高度一致 */
const PILL =
  'inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] leading-none transition-colors cursor-pointer';
const PILL_BORDER = `${PILL} border border-line bg-raised text-fg-muted hover:border-accent/50 hover:text-fg`;
const PILL_GHOST = `${PILL} text-fg-muted hover:bg-hover hover:text-fg`;

/** md 以上把舞台/地点留在状态栏，窄屏一律收进「更多」，避免挤成一排 */
function useIsWide(query = '(min-width: 768px)') {
  return React.useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => true
  );
}

/**
 * 场景状态栏：一行只放「我在演谁」与两个核心动作，其余次级项收进「更多」。
 * 窄屏结构固定为：左（角色 + 好感）+ 右（透视 / 本场档案 / 更多），不再随状态堆满。
 */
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
  worldState,
  stageEnabled = true,
  stageOpen = false,
  onToggleStage,
  vnMode = false,
  onToggleVnMode,
  locationCardOpen = false,
  onToggleLocationCard,
  onOpenArchive,
  onToggleSceneMode,
  onOpenCharacters,
  onOpenInspector,
  variables,
  onOpenExtCtx,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const isWide = useIsWide();
  // 窄屏扩展状态胶囊：只来自 ext_ctx:*，空状态不占任何高度
  const extChips = React.useMemo(() => parseExtContextChips(variables), [variables]);
  // 渐进式披露：舞台 pill 只在「已展开」或「本角色配过立绘/VRM 舞台」时出现，空闲时不再占位
  const [visibilityPrefs, setVisibilityPrefs] = useState<FeatureVisibilityPrefs>(() =>
    loadFeatureVisibilityPrefs()
  );

  useEffect(() => {
    const refresh = () => setVisibilityPrefs(loadFeatureVisibilityPrefs());
    window.addEventListener(FEATURE_VISIBILITY_CHANGE_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(FEATURE_VISIBILITY_CHANGE_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const stageUsage: FeatureUsageContext = { stageConfigured: stageEnabled };
  const visibility = resolveVisibleFeatures(visibilityPrefs, stageUsage);
  const stagePillVisible = stageOpen || visibility.visible.stage;
  // 世界状态的时间 / 地点：窄屏不直出，避免顶栏被撑开
  const ledgerLabel = [worldState?.timeLabel?.trim(), worldState?.location?.trim()]
    .filter(Boolean)
    .join(' · ');

  // Esc 关闭：和顶栏「更多」保持同一键位
  useAndroidBack(menuOpen, () => setMenuOpen(false), true, BACK_PRIORITY_SUBMENU);
  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  const act = (fn: () => void) => () => {
    setMenuOpen(false);
    fn();
  };

  const sceneModeItem: SecondaryItem | null =
    multiSpeaker || (sceneMode === 'solo' && isolatedCount > 0)
      ? {
          key: 'scene-mode',
          icon: <Users className="h-4 w-4" />,
          label: '场景模式',
          badge:
            sceneMode === 'multi'
              ? { text: `同场 ${speakerNames.length}`, tone: 'info' }
              : { text: `单线 · 隐 ${isolatedCount}`, tone: 'neutral' },
          title:
            sceneMode === 'multi'
              ? `多人同场（${speakerNames.join('、')}），点击切换为单线隔离`
              : `单线隔离中（已隔离${isolatedNames.length ? `「${isolatedNames.join('、')}」的` : ''} ${isolatedCount} 条），点击切换为多人同场`,
          onSelect: act(onToggleSceneMode),
        }
      : null;

  const castItem: SecondaryItem | null =
    activeCast.length > 0
      ? {
          key: 'cast',
          icon: <UserRound className="h-4 w-4" />,
          label: '本场配角',
          badge: { text: `${activeCast.length} 位`, tone: 'cast' },
          title: `本场配角：${activeCast.map((c) => c.name).join('、')}`,
          onSelect: act(onOpenCharacters),
        }
      : null;

  const ragItem: SecondaryItem | null =
    omittedCount > 0
      ? {
          key: 'rag',
          icon: <Layers className="h-4 w-4" />,
          label: '摘要 / RAG 接力',
          badge: { text: `+${omittedCount} 条`, tone: 'neutral' },
          title: `模型仅看最近 ${Math.max(2, contextWindow || 20)} 条及预算内历史，更早 ${omittedCount} 条已由摘要/RAG 接力（上下文窗口 ${contextWindow || 20} 条）`,
          onSelect: () => setMenuOpen(false),
        }
      : null;

  const stageItem: SecondaryItem | null =
    stageEnabled && onToggleStage
      ? {
          key: 'stage',
          icon: <Clapperboard className="h-4 w-4" />,
          label: '立绘舞台',
          badge: stageOpen
            ? { text: '展开中', tone: 'info' }
            : { text: '收起', tone: 'neutral' },
          title: stageOpen ? '收起立绘舞台窗口' : '展开立绘舞台窗口（角色动态立绘 / 3D / Live2D）',
          onSelect: act(onToggleStage),
        }
      : null;

  const locationItem: SecondaryItem | null = onToggleLocationCard
    ? {
        key: 'location',
        icon: <MapPin className="h-4 w-4" />,
        label: '地点卡片',
        badge: locationCardOpen
          ? { text: '展开中', tone: 'info' }
          : { text: '收起', tone: 'neutral' },
        title: locationCardOpen ? '收起右侧地点小卡片' : '展开右侧地点小卡片（默认关闭）',
        onSelect: act(onToggleLocationCard),
      }
    : null;

  const vnItem: SecondaryItem | null = onToggleVnMode
    ? {
        key: 'vn',
        icon: <Clapperboard className="h-4 w-4" />,
        label: 'VN 剧场模式',
        badge: vnMode
          ? { text: '开启中', tone: 'info' }
          : { text: '未开启', tone: 'neutral' },
        title: vnMode ? '切回气泡对话流' : '切换到全屏视觉小说（VN）舞台',
        onSelect: act(onToggleVnMode),
      }
    : null;

  // 离队返程：宽屏直出 pill，窄屏收进「更多」，点击都直达本场档案抽屉
  const pendingTasks = Array.isArray(worldState?.pendingTasks) ? worldState.pendingTasks : [];
  const pendingCount = pendingTasks.length;
  const pendingTip =
    pendingCount > 0
      ? `离队 ${pendingCount} 人：${pendingTasks
          .map((task) => `${task.characterName}：${task.task}`)
          .join('；')}。点击查看本场档案`
      : '';
  const pendingItem: SecondaryItem | null =
    pendingCount > 0
      ? {
          key: 'pending',
          icon: <UserRound className="h-4 w-4" />,
          label: '离队返程',
          badge: { text: `${pendingCount} 人`, tone: 'warn' },
          title: pendingTip,
          onSelect: act(onOpenArchive),
        }
      : null;

  const compactItems = [sceneModeItem, castItem, ragItem, vnItem].filter(
    (x): x is SecondaryItem => x !== null
  );
  // 宽屏时舞台/地点已在栏内直出，菜单不再重复一遍；离队提示同理只在窄屏入菜单
  const menuItems = isWide
    ? compactItems
    : [...compactItems, pendingItem, stageItem, locationItem].filter(
        (x): x is SecondaryItem => x !== null
      );

  const affectionPct = Math.min(100, Math.max(0, Math.round(mainAffection.score)));

  return (
    <div className="relative z-20 shrink-0 border-b border-line bg-surface/85 backdrop-blur-sm">
      <div className="flex items-center justify-between gap-2 px-3 py-1">
      <button
        type="button"
        onClick={onOpenArchive}
        className="flex min-w-0 items-center gap-2 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-hover cursor-pointer"
        title="查看本场剧场档案与好感度"
      >
        <Heart className="h-3.5 w-3.5 shrink-0 fill-rose-500/80 text-rose-500" />
        {trackAffection ? (
          <>
            {/* 单行紧凑：角色名 · 好感进度条 · 数值 · 阶段 · 心情，低分时也留可见轨道与最小色点 */}
            <span className="min-w-[2.25rem] max-w-[5.5rem] truncate text-[11px] font-medium text-fg sm:max-w-[10rem]">
              {characterName}
            </span>
            <span
              className="flex shrink-0 items-center gap-1.5"
              title={`好感度 ${mainAffection.score} / 100 · ${mainAffection.tier.label}`}
            >
              <span className="relative h-1.5 w-10 shrink-0 overflow-hidden rounded-full bg-inset sm:w-20">
                {affectionPct > 0 && (
                  <span
                    className="affection-bar-fill block h-full rounded-full transition-[width] duration-500"
                    style={{ width: `max(${affectionPct}%, 4px)` }}
                  />
                )}
              </span>
              <span className="text-[11px] font-semibold leading-none tabular-nums text-fg">
                {mainAffection.score}
              </span>
              <span className="text-[10px] leading-none text-fg-subtle">/100</span>
              <span className="hidden max-w-[4.5rem] truncate text-[10px] leading-none text-fg-subtle sm:inline">
                {mainAffection.tier.label}
              </span>
            </span>
            {mainAffection.mood && (
              <span
                className="hidden shrink-0 items-center rounded-full border border-line bg-raised px-2 py-0.5 text-[10px] leading-none text-fg-muted sm:inline-flex"
                title={`当前心情：${mainAffection.mood}`}
              >
                心情 · {mainAffection.mood}
              </span>
            )}
            {ledgerLabel && (
              <span
                className="hidden min-w-0 truncate text-[11px] text-fg-subtle lg:inline"
                title={`当前世界状态：${ledgerLabel}`}
              >
                {ledgerLabel}
              </span>
            )}
          </>
        ) : (
          <span className="truncate text-[11px] text-fg-muted">好感追踪已暂停</span>
        )}
      </button>

      <div className="flex shrink-0 flex-nowrap items-center gap-1">
        {/* 宽屏才直出的两个快捷开关，窄屏在「更多」里；空闲未激活时不占位 */}
        {isWide && stageItem && stagePillVisible && (
          <button
            type="button"
            onClick={stageItem.onSelect}
            title={stageItem.title}
            aria-pressed={stageOpen}
            className={
              stageOpen
                ? `${PILL} bg-accent/15 font-medium text-accent`
                : `${PILL_GHOST}`
            }
          >
            立绘舞台
          </button>
        )}
        {isWide && locationItem && locationCardOpen && (
          <button
            type="button"
            onClick={locationItem.onSelect}
            title={locationItem.title}
            aria-pressed={locationCardOpen}
            className={
              locationCardOpen
                ? `${PILL} bg-accent/15 font-medium text-accent`
                : `${PILL_GHOST}`
            }
          >
            地点
          </button>
        )}

        {onOpenInspector && (
          <button
            type="button"
            onClick={onOpenInspector}
            title="查看本轮实际注入提示词的各段占比、命中的世界书条目与被预算裁掉的条目"
            className={PILL_BORDER}
          >
            <Eye className="h-3.5 w-3.5 shrink-0" />
            透视
          </button>
        )}

        {isWide && pendingCount > 0 && (
          <button
            type="button"
            onClick={onOpenArchive}
            title={pendingTip}
            className={`${PILL} border-warn-line bg-warn-soft text-warn-fg hover:bg-[color-mix(in_srgb,var(--warn)_22%,transparent)]`}
          >
            <UserRound className="h-3.5 w-3.5 shrink-0" />
            离队 {pendingCount}
          </button>
        )}

        <button
          type="button"
          onClick={onOpenArchive}
          title="打开本场剧场档案（时间线、场景与好感记录）"
          className={PILL_GHOST}
        >
          本场档案
          {liveEntriesCount > 0 ? ` · ${liveEntriesCount}` : ''}
        </button>

        {menuItems.length > 0 && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="更多场景状态"
              title="更多场景状态"
              className={cn(
                PILL_BORDER,
                'px-1.5',
                menuOpen && 'border-accent/50 text-fg'
              )}
            >
              <MoreHorizontal className="h-3.5 w-3.5 shrink-0" />
            </button>

            {menuOpen && (
              <>
                <div
                  className="fixed inset-0 z-20"
                  onClick={() => setMenuOpen(false)}
                  aria-hidden="true"
                />
                <div
                  role="menu"
                  aria-label="更多场景状态"
                  className="absolute right-0 top-full z-30 mt-1 max-h-[60vh] w-56 overflow-y-auto rounded-xl border border-line bg-raised p-1 shadow-pop"
                >
                  <div className="px-2 py-1 text-[11px] text-fg-subtle">场景状态</div>
                  {menuItems.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="menuitem"
                      onClick={item.onSelect}
                      title={item.title}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-fg-muted transition-colors hover:bg-hover hover:text-fg cursor-pointer"
                    >
                      <span className="shrink-0 text-fg-subtle">{item.icon}</span>
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.badge && (
                        <Badge tone={item.badge.tone} className="max-w-[6.5rem] truncate">
                          {item.badge.text}
                        </Badge>
                      )}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>
      </div>

      {/* 手机端迷你胶囊条：单行横向滚动，点一颗直达本场档案对应扩展变量 */}
      {extChips.length > 0 && onOpenExtCtx && (
        <div
          role="group"
          aria-label="扩展面板状态速览"
          className="no-scrollbar flex items-center gap-1.5 overflow-x-auto overscroll-x-contain border-t border-line/60 px-3 py-1 lg:hidden"
        >
          {extChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={() => onOpenExtCtx(chip.key)}
              title={`${chip.label}：${chip.value}（点击打开本场档案并定位）`}
              className="inline-flex h-6 max-w-[12.5rem] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-line bg-raised px-2 text-[11px] leading-none text-fg-muted transition-colors hover:border-accent/50 hover:text-fg"
            >
              <Puzzle className="h-3 w-3 shrink-0 text-accent" />
              <span className="truncate">{chip.summary}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
