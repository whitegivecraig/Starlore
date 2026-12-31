import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Clapperboard,
  Clock,
  EllipsisVertical,
  GitBranch,
  Menu,
  Moon,
  Music,
  Route,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  User,
  Users,
  Volume2,
  VolumeX,
  Wallet,
} from 'lucide-react';
import type { Character } from '../../types/index.ts';
import { AvatarInline } from '../Avatar.tsx';
import { cn, IconButton } from '../ui/index.ts';
import { ReadingQuickItem } from './ReadingQuickLazy.tsx';
import type { SettingsTab } from './types.ts';
import type { Theme } from '../../hooks/useTheme.ts';
import { resetRoomUnread, useRoomStatus } from '../../hooks/useRoomStatus.ts';
import { useAndroidBack, BACK_PRIORITY_SUBMENU } from '../../hooks/useAndroidBack.ts';
import { useAppSessionMeta } from '../../store/useAppStore.ts';
import {
  FEATURE_VISIBILITY_CHANGE_EVENT,
  loadFeatureVisibilityPrefs,
  normalizeFeatureVisibilityPrefs,
  resolveVisibleFeatures,
  saveFeatureVisibilityPrefs,
  shouldSurfaceFeature,
  type FeatureUsageContext,
  type FeatureVisibilityPrefs,
} from '../../utils/featureVisibility.ts';

/** 峰谷价速览：只有收录了错峰价目的云端模型才给 */
export interface PricingChip {
  /** 宽屏完整文案，例如「谷时 5 折 · 2h14m」 */
  label: string;
  /** 窄屏并入余额胶囊的短文案，例如「5 折」；峰时留空表示不占位 */
  shortLabel?: string;
  /** 悬停说明：时段、时区、剩余时间 */
  title: string;
  offPeak: boolean;
}

interface TopBarProps {
  character: Character;
  sessionTitle: string;
  personaName: string;
  worldbookName?: string;
  /** 当前存档已启用剧情规划：给入口加个高亮 */
  plotActive?: boolean;
  /** 余额速览：只在云端接口且有结果时给 */
  balanceLabel?: string | null;
  balanceTitle?: string;
  /** 峰谷价速览：只对收录了错峰价目的云端模型给 */
  pricing?: PricingChip | null;
  autoRead: boolean;
  onToggleAutoRead: () => void;
  avatarOverride?: string;
  bgmOn?: boolean;
  onToggleBgm?: () => void;
  demoMode: boolean;
  theme: Theme;
  onToggleTheme: () => void;
  onOpenSessions: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onOpenStoryGraph?: () => void;
  /** 打开联机同房跑团面板 */
  onOpenRoom?: () => void;
  theaterActive?: boolean;
  onToggleTheater?: () => void;
  /** 当前是否处于 VN 全屏舞台（宽屏顶栏「对话流 | 舞台 | 挂机剧场」三段切换） */
  vnMode?: boolean;
  onToggleVnMode?: () => void;
  /** 打开 AI 管家 / 内置手册工作台（Ctrl/Cmd + K） */
  onOpenWorkbench?: () => void;
  /** 打开当前存档的聊天记录检索 */
  onOpenChatFind?: () => void;
  /** 宽屏常驻侧栏时不需要汉堡按钮 */
  showMenuButton?: boolean;
  /** 左侧插槽：宽屏多列布局时放拖拽排序把手 */
  leadingExtra?: React.ReactNode;
}

/** 「更多」菜单里的一项：图标 + 文字 + 状态徽标，图标看不懂时文字能兜住 */
interface MoreItem {
  key: string;
  icon: React.ReactNode;
  label: string;
  badge?: { text: string; tone: 'on' | 'off' | 'warn' };
  onSelect: () => void;
}

/** 分组小标题 + 该组菜单项 */
interface MoreSection {
  key: string;
  title: string;
  items: MoreItem[];
}

const BADGE_TONE: Record<'on' | 'off' | 'warn', string> = {
  on: 'border-info-line bg-info-soft text-info-fg',
  off: 'border-line bg-hover text-fg-subtle',
  warn: 'border-warn-line bg-warn-soft text-warn-fg',
};

/**
 * 顶栏：角色身份、世界书/面具入口、自动朗读、余额、主题、设置。
 *
 * 渐进式披露：默认精简态只保留核心高频入口（世界书 / 剧情树 / 联机房间 / 搜索 / 设置 / AI 管家），
 * 面具、剧情玩法、挂机剧场、自动朗读、背景音、主题等低频工具收进「更多操作 / 更多玩法」，
 * 当前会话用到过的高级能力会自动回到顶栏；「界面密度」提供一键「精简 / 完整」切换。
 *
 * 窄屏（< sm）顶栏只留 3 个 IconButton + 1 个「管家」文字入口，其余收进分组「更多操作」菜单；
 * 余额胶囊是文字短标签，单独占位、不计入紧凑栏。宽屏恢复图标行（按密度决定展开或折叠）。
 */
export const TopBar: React.FC<TopBarProps> = ({
  character,
  sessionTitle,
  personaName,
  worldbookName,
  plotActive = false,
  balanceLabel,
  balanceTitle,
  pricing,
  autoRead,
  onToggleAutoRead,
  avatarOverride,
  bgmOn,
  onToggleBgm,
  demoMode,
  theme,
  onToggleTheme,
  onOpenSessions,
  onOpenSettings,
  onOpenStoryGraph,
  onOpenRoom,
  theaterActive = false,
  onToggleTheater,
  vnMode = false,
  onToggleVnMode,
  onOpenWorkbench,
  onOpenChatFind,
  showMenuButton = true,
  leadingExtra,
}) => {
  const [moreOpen, setMoreOpen] = useState(false);
  // 联机房间状态：常驻指示（在线人数 / 断线 / 未认领指令），收起面板也看得见
  const roomStatus = useRoomStatus();
  // 顶栏只读会话元信息（标题 / 剧情开关等轻字段）：正文刷帧时该切片引用不变，不触发重渲
  const { sessions: sessionMetas, activeSessionId } = useAppSessionMeta();
  // 渐进式披露偏好：只存 localStorage，不并入 PersistedState，跨组件经自定义事件同步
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

  /**
   * 从当前存档推导「用到过哪些高级能力」：用到了就自动在顶栏显现，新用户则保持精简。
   * 这里只读既有数据，不新增持久化字段，也不改动存档 schema。
   *
   * 只订阅元信息切片（不含 messages）：战争迷雾信号（fog）在顶栏没有任何入口，
   * 原先为它扫描 messages 会让顶栏在流式吐字时每 48ms 重渲一次，这里不再订阅正文。
   */
  const plot = sessionMetas.find((s) => s.id === activeSessionId)?.plot;
  const usageContext: FeatureUsageContext = {
    trpgConfigured: plot?.enabled === true && !!plot.trpgPreset && plot.trpgPreset !== 'none',
    roomActive: roomStatus.active,
    theaterActive,
    stageConfigured: !!character.stageModel && character.stageModel.type !== 'none',
    plotEnabled: plot?.enabled === true,
    mediaInUse: autoRead || !!bgmOn,
  };
  const visibility = resolveVisibleFeatures(visibilityPrefs, usageContext);
  /** 产品主链路入口（联机 / 剧情树）永远可达，其余按智能判定 */
  const surfaceFeature = (key: string) => shouldSurfaceFeature(key, visibility);

  /** 一键切换「精简顶栏 / 显示全部工具」，写回 localStorage 并广播给其它挂载点 */
  const toggleInterfaceDensity = () => {
    const next: FeatureVisibilityPrefs = {
      ...visibilityPrefs,
      interfaceDensity: visibility.density === 'clean' ? 'full' : 'clean',
    };
    setVisibilityPrefs(normalizeFeatureVisibilityPrefs(next));
    saveFeatureVisibilityPrefs(next);
  };

  const handleOpenRoom = () => {
    resetRoomUnread();
    onOpenRoom?.();
  };

  /** 联机入口的徽标：断线 > 未认领指令 > 在线人数 */
  const roomBadge: MoreItem['badge'] = roomStatus.active
    ? roomStatus.linkDown
      ? { text: '断线', tone: 'warn' }
      : roomStatus.unreadDirectives > 0
        ? { text: `${roomStatus.unreadDirectives} 指令`, tone: 'warn' }
        : { text: `${roomStatus.onlineCount} 人`, tone: 'on' }
    : { text: '同房', tone: 'off' };

  // Esc / Android 返回键关闭：和站内其它弹出层保持一致的键位
  useAndroidBack(moreOpen, () => setMoreOpen(false), true, BACK_PRIORITY_SUBMENU);
  useEffect(() => {
    if (!moreOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [moreOpen]);

  const runItem = (fn: () => void) => () => {
    setMoreOpen(false);
    fn();
  };

  const optionalItem = (item: MoreItem | null): MoreItem[] => (item ? [item] : []);

  // 入口定义只写一份：窄屏「更多操作」与宽屏折叠菜单共用，避免两边文案漂移
  const worldbooksItem: MoreItem = {
    key: 'worldbooks',
    icon: <BookOpen className="h-4 w-4" />,
    label: '世界观 / 世界书',
    badge: worldbookName
      ? { text: worldbookName, tone: 'on' }
      : { text: '未绑定', tone: 'off' },
    onSelect: runItem(() => onOpenSettings('worldbooks')),
  };
  const personasItem: MoreItem = {
    key: 'personas',
    icon: <User className="h-4 w-4" />,
    label: '我的身份面具',
    badge: { text: personaName, tone: 'on' },
    onSelect: runItem(() => onOpenSettings('personas')),
  };
  const plotItem: MoreItem = {
    key: 'plot',
    icon: <Route className="h-4 w-4" />,
    label: '剧情玩法',
    badge: plotActive ? { text: '已启用', tone: 'on' } : { text: '未启用', tone: 'off' },
    onSelect: runItem(() => onOpenSettings('plot')),
  };
  const chatFindItem: MoreItem | null = onOpenChatFind
    ? {
        key: 'chat-find',
        icon: <Search className="h-4 w-4" />,
        label: '搜索聊天记录',
        badge: { text: '查找', tone: 'off' },
        onSelect: runItem(onOpenChatFind),
      }
    : null;
  const storyGraphItem: MoreItem | null = onOpenStoryGraph
    ? {
        key: 'story-graph',
        icon: <GitBranch className="h-4 w-4" />,
        label: '剧情树与时间线',
        badge: { text: '时间线', tone: 'off' },
        onSelect: runItem(onOpenStoryGraph),
      }
    : null;
  const roomItem: MoreItem | null = onOpenRoom
    ? {
        key: 'room',
        icon: <Users className="h-4 w-4" />,
        label: '联机同房跑团',
        badge: roomBadge,
        onSelect: runItem(handleOpenRoom),
      }
    : null;
  const theaterItem: MoreItem | null = onToggleTheater
    ? { key: 'theater', icon: <Clapperboard className="h-4 w-4" />, label: 'AI 自主演戏（挂机剧场）', badge: theaterActive ? { text: '演戏中', tone: 'warn' } : { text: '待机', tone: 'off' }, onSelect: runItem(onToggleTheater) }
    : null;
  const autoReadItem: MoreItem = {
    key: 'auto-read',
    icon: autoRead ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />,
    label: '自动朗读',
    badge: autoRead ? { text: '开', tone: 'on' } : { text: '关', tone: 'off' },
    onSelect: runItem(onToggleAutoRead),
  };
  const bgmItem: MoreItem | null = onToggleBgm
    ? {
        key: 'bgm',
        icon: <Music className="h-4 w-4" />,
        label: '背景氛围音',
        badge: bgmOn ? { text: '开', tone: 'on' } : { text: '关', tone: 'off' },
        onSelect: runItem(onToggleBgm),
      }
    : null;
  const pricingItem: MoreItem | null = pricing
    ? {
        key: 'pricing',
        icon: <Clock className="h-4 w-4" />,
        label: '峰谷定价',
        badge: {
          text: pricing.shortLabel || pricing.label,
          tone: pricing.offPeak ? 'on' : 'off',
        },
        onSelect: runItem(() => onOpenSettings('api')),
      }
    : null;
  const themeItem: MoreItem = {
    key: 'theme',
    icon: theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />,
    label: theme === 'light' ? '切换到深色主题' : '切换到浅色主题',
    badge: { text: theme === 'light' ? '浅色' : '深色', tone: 'off' },
    onSelect: runItem(onToggleTheme),
  };
  const workbenchItem: MoreItem | null = onOpenWorkbench
    ? {
        key: 'workbench',
        icon: <Sparkles className="h-4 w-4" />,
        label: 'AI 管家 / 内置手册',
        badge: { text: 'Ctrl K', tone: 'off' },
        onSelect: runItem(onOpenWorkbench),
      }
    : null;

  /** 一键切换「精简顶栏 / 显示全部工具」：两种密度下都放在菜单里，保证可逆 */
  const densityItem: MoreItem = {
    key: 'density-toggle',
    icon: <SlidersHorizontal className="h-4 w-4" />,
    label:
      visibility.density === 'clean' ? '显示全部工具' : '精简顶栏（只看核心）',
    badge: {
      text: visibility.density === 'clean' ? '精简中' : '完整',
      tone: visibility.density === 'clean' ? 'off' : 'on',
    },
    onSelect: runItem(toggleInterfaceDensity),
  };

  /** 窄屏「更多操作」分组：常用功能 → 更多玩法 → 界面与设置 → 界面密度 */
  const narrowSections: MoreSection[] = [
    {
      key: 'core',
      title: '常用功能',
      items: [
        worldbooksItem,
        ...optionalItem(chatFindItem),
        ...optionalItem(storyGraphItem),
        ...optionalItem(roomItem),
        ...optionalItem(workbenchItem),
      ],
    },
    {
      key: 'advanced',
      title: '更多玩法',
      items: [personasItem, plotItem, ...optionalItem(theaterItem)],
    },
    {
      key: 'ui',
      title: '界面与设置',
      items: [autoReadItem, ...optionalItem(bgmItem), ...optionalItem(pricingItem), themeItem],
    },
    { key: 'density', title: '界面密度', items: [densityItem] },
  ].filter((section) => section.items.length > 0);

  /**
   * 宽屏精简态下被折叠的次级入口：只是换位置到「更多玩法」，不是删除；
   * 当前会话用到过的能力（surfaceFeature 为真）继续留在宽屏行内，老用户无感。
   */
  const collapsedWideItems: MoreItem[] =
    visibility.density === 'clean'
      ? [
          ...(surfaceFeature('personas') ? [] : [personasItem]),
          ...(surfaceFeature('plot') ? [] : [plotItem]),
          ...(surfaceFeature('media') ? [] : [autoReadItem, ...optionalItem(bgmItem)]),
          ...(!surfaceFeature('media') ? [themeItem] : []),
        ]
      : [];

  /** 宽屏溢出菜单：始终保留密度开关；精简态再附上被折叠的入口分组 */
  const wideOverflowSections: MoreSection[] = [
    ...(collapsedWideItems.length > 0
      ? [{ key: 'overflow', title: '更多玩法', items: collapsedWideItems }]
      : []),
    { key: 'density', title: '界面密度', items: [densityItem] },
  ];

  const settingsButton = (
    <IconButton
      label={demoMode ? '接口与模型设置（演示模式）' : '接口与模型设置'}
      onClick={() => onOpenSettings('api')}
      className="relative"
    >
      <Settings className="h-4 w-4" />
      {demoMode && (
        <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-warn" />
      )}
    </IconButton>
  );

  /** 分组菜单的通用渲染：窄屏「更多操作」与宽屏「更多玩法」共用，保证结构一致 */
  const renderMoreSections = (sections: MoreSection[]) => (
    <>
      {sections.map((section) => (
        <div key={section.key}>
          <div className="px-2 py-1 text-[11px] text-fg-subtle">{section.title}</div>
          {section.items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              onClick={item.onSelect}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-fg-muted transition-colors hover:bg-hover hover:text-fg cursor-pointer"
            >
              <span className="shrink-0 text-fg-subtle">{item.icon}</span>
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.badge && (
                <span
                  className={cn(
                    'shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] leading-none',
                    BADGE_TONE[item.badge.tone],
                    'max-w-[6.5rem] truncate'
                  )}
                >
                  {item.badge.text}
                </span>
              )}
            </button>
          ))}
        </div>
      ))}
      <ReadingQuickItem />
    </>
  );

  /** 顶栏三段切换按钮：选中态浅紫底 + 紫描边 */
  const segCls = (active: boolean) =>
    cn('inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] leading-none transition-colors', active ? 'bg-accent-soft font-medium text-accent seg-active-ring' : 'text-fg-muted hover:bg-hover hover:text-fg');
  const chatViewActive = !vnMode && !theaterActive;
  /** 分组下拉菜单（窄屏「更多操作」/ 宽屏「更多玩法」共用同一套弹层结构） */
  const renderDropdown = (label: string, sections: MoreSection[]) =>
    moreOpen && (
      <>
        <div className="fixed inset-0 z-20" onClick={() => setMoreOpen(false)} aria-hidden="true" />
        <div role="menu" aria-label={label} className="absolute right-0 top-full z-30 mt-1 max-h-[70vh] w-60 overflow-y-auto rounded-xl border border-line bg-raised p-1 shadow-pop">
          {renderMoreSections(sections)}
        </div>
      </>
    );

  return (
    <header
      className="@container relative z-30 flex shrink-0 flex-wrap items-center justify-between gap-1 border-b border-line bg-raised/90 px-2 pb-2 backdrop-blur-md sm:gap-2 sm:px-2.5"
      style={{ paddingTop: 'max(0.5rem, var(--safe-top, env(safe-area-inset-top, 0px)))' }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-2 sm:@max-[1080px]:basis-full">
        {leadingExtra}
        {showMenuButton && (
          <IconButton
            label="打开存档与剧情分支"
            onClick={onOpenSessions}
            className="lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </IconButton>
        )}

        <button
          type="button"
          onClick={() => onOpenSettings('characters')}
          className="group flex min-w-0 items-center gap-2 overflow-hidden rounded-xl px-0.5 py-0.5 text-left transition-colors hover:bg-hover cursor-pointer sm:gap-2.5 sm:px-1"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-accent-line bg-accent-soft text-base sm:h-9 sm:w-9 sm:text-lg">
            <AvatarInline value={avatarOverride || character.avatar} className="h-full w-full text-lg flex items-center justify-center" />
          </span>
          <span className="min-w-0 overflow-hidden">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-semibold text-fg transition-colors group-hover:text-accent">
                {character.name}
              </span>
              {worldbookName && (
                <span className="hidden max-w-[11rem] shrink-0 items-center gap-1 rounded-md border border-warn-line bg-warn-soft px-1.5 py-0.5 text-[11px] text-warn-fg sm:inline-flex">
                  <BookOpen className="h-3 w-3 shrink-0" />
                  <span className="truncate">{worldbookName}</span>
                </span>
              )}
            </span>
            <span className="block truncate text-[11px] text-fg-subtle">
              {`${worldbookName ? `${worldbookName} / ` : ''}${sessionTitle} · 我是「${personaName}」`}
            </span>
          </span>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-0.5 sm:@max-[1080px]:w-full sm:@max-[1080px]:justify-end sm:@max-[1080px]:border-t sm:@max-[1080px]:border-line/60 sm:@max-[1080px]:pt-1.5">
        {/* 峰谷价：宽屏独立胶囊；窄屏并入余额胶囊的短后缀，峰时不占位；中间列很窄时先收起来 */}
        {pricing && (
          <span className="inline-flex sm:@max-[700px]:hidden">
            <button
              type="button"
              onClick={() => onOpenSettings('api')}
              title={pricing.title}
              aria-label={`峰谷定价 ${pricing.label}`}
              className={cn(
                'shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] tabular-nums transition-colors hover:brightness-110 cursor-pointer sm:px-2 sm:py-1',
                pricing.offPeak
                  ? 'border-success-line bg-success-soft text-success-fg'
                  : 'border-line bg-hover text-fg-subtle',
                balanceLabel ? 'hidden sm:inline-flex' : 'inline-flex'
              )}
            >
              <Clock className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" />
              <span className="hidden whitespace-nowrap leading-none sm:inline">{pricing.label}</span>
              {pricing.shortLabel && (
                <span className="whitespace-nowrap leading-none sm:hidden">{pricing.shortLabel}</span>
              )}
            </button>
          </span>
        )}

        {/* 余额：全端可见（没有值就整块不渲染、不占位），窄屏走短胶囊，点进设置-接口页 */}
        {balanceLabel && (
          <button
            type="button"
            onClick={() => onOpenSettings('api')}
            title={balanceTitle || '查看接口余额（点击进入设置-接口）'}
            aria-label={`余额 ${balanceLabel}`}
            className="flex shrink-0 items-center gap-1 rounded-full border border-success-line bg-success-soft px-1.5 py-0.5 text-[11px] tabular-nums text-success-fg transition-colors hover:brightness-110 cursor-pointer sm:px-2 sm:py-1"
          >
            <Wallet className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" />
            <span className="whitespace-nowrap leading-none">
              {balanceLabel}
              {/* 窄屏把峰谷折数并进同一颗胶囊，避免顶栏再多占 70px */}
              {pricing?.shortLabel && <span className="sm:hidden"> · {pricing.shortLabel}</span>}
            </span>
          </button>
        )}

        {/* 窄屏紧凑栏：管家（带文字）/ 设置 / 更多 */}
        <div className="flex items-center gap-0.5 sm:hidden">
          {onOpenWorkbench && (
            <button type="button" onClick={onOpenWorkbench} title="AI 管家 / 内置手册（Ctrl + K）" aria-label="AI 管家 / 内置手册" className="flex shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-accent-line bg-accent-soft px-2 py-1.5 text-[11px] font-medium text-fg transition-colors hover:brightness-110">
              <Sparkles className="h-4 w-4 text-accent" />
              <span className="whitespace-nowrap"><span className="hidden min-[390px]:inline">AI </span>管家</span>
            </button>
          )}

          {onOpenChatFind && (
            <IconButton label="搜索聊天记录" onClick={onOpenChatFind}>
              <Search className="h-4 w-4" />
            </IconButton>
          )}

          {settingsButton}

          <div className="relative">
            <IconButton
              label="更多操作"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              variant={moreOpen ? 'secondary' : 'ghost'}
              onClick={() => setMoreOpen((v) => !v)}
            >
              <EllipsisVertical className="h-4 w-4" />
            </IconButton>

            {renderDropdown('更多操作', narrowSections)}
          </div>
        </div>

        {/*
          宽屏图标行（渐进式披露）：主链路常驻（世界书 / 剧情树 / 联机房间 / 搜索 / 设置 / AI 管家），
          次级入口按「用到过才显现」自动展开，其余收进「更多玩法」，一键仍可达。
        */}
        <div className="hidden items-center gap-0.5 sm:flex">
          {/* 剧场视图三段切换：对话流 | 舞台（VN）| 挂机剧场（导演台） */}
          <div role="group" aria-label="剧场视图" className="mr-1 flex shrink-0 items-center gap-0.5 rounded-xl border border-line bg-inset/70 p-0.5">
            <button type="button" aria-pressed={chatViewActive} onClick={() => { if (vnMode) onToggleVnMode?.(); if (theaterActive) onToggleTheater?.(); }} className={segCls(chatViewActive)}>
              对话流
            </button>
            {onToggleVnMode && (
              <button type="button" aria-pressed={vnMode} onClick={onToggleVnMode} className={segCls(vnMode)}>
                舞台
              </button>
            )}
            {onToggleTheater && (
              <button type="button" aria-pressed={theaterActive} onClick={onToggleTheater} className={segCls(theaterActive)}>
                {theaterActive && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />}
                挂机剧场
              </button>
            )}
          </div>
          <IconButton label="世界观 / 世界书" onClick={() => onOpenSettings('worldbooks')}>
            <BookOpen className="h-4 w-4" />
          </IconButton>
          {surfaceFeature('personas') && (
            <IconButton label="我的身份面具" onClick={() => onOpenSettings('personas')}>
              <User className="h-4 w-4" />
            </IconButton>
          )}
          {surfaceFeature('plot') && (
            <IconButton
              label={
                plotActive ? '剧情玩法（已启用，点击查看）' : '剧情玩法（点击设定大致剧情与规则）'
              }
              onClick={() => onOpenSettings('plot')}
              variant={plotActive ? 'info' : 'ghost'}
            >
              <Route className="h-4 w-4" />
            </IconButton>
          )}
          {onOpenStoryGraph && (
            <IconButton
              label="剧情树与时间线（Story Graph）"
              onClick={onOpenStoryGraph}
            >
              <GitBranch className="h-4 w-4" />
            </IconButton>
          )}
          {onOpenRoom && (
            <IconButton
              label={
                roomStatus.active
                  ? `联机同房跑团 · ${roomStatus.onlineCount} 人在线${roomStatus.linkDown ? '（连接中断）' : ''}`
                  : '联机同房跑团'
              }
              onClick={handleOpenRoom}
              className="relative"
            >
              <Users className="h-4 w-4" />
              {roomStatus.active && (
                <span
                  className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ${
                    roomStatus.linkDown ? 'bg-danger' : 'bg-success'
                  }`}
                />
              )}
              {!roomStatus.linkDown && roomStatus.unreadDirectives > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-warn px-1 text-[10px] font-semibold text-white">
                  {roomStatus.unreadDirectives}
                </span>
              )}
            </IconButton>
          )}
          {surfaceFeature('media') && (
            <IconButton
              label={autoRead ? '自动朗读已开启（点击关闭）' : '自动朗读已关闭（点击开启）'}
              aria-pressed={autoRead}
              onClick={onToggleAutoRead}
              variant={autoRead ? 'info' : 'ghost'}
            >
              {autoRead ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
            </IconButton>
          )}
          {onToggleBgm && surfaceFeature('media') && (
            <IconButton
              label={bgmOn ? '背景氛围音已开启（点击关闭）' : '开启背景氛围音'}
              aria-pressed={bgmOn}
              onClick={onToggleBgm}
              variant={bgmOn ? 'info' : 'ghost'}
            >
              <Music className="h-4 w-4" />
            </IconButton>
          )}
          {onOpenChatFind && (
            <IconButton label="搜索聊天记录" onClick={onOpenChatFind}>
              <Search className="h-4 w-4" />
            </IconButton>
          )}
          {surfaceFeature('media') && (
            <IconButton
              label={theme === 'light' ? '切换到深色主题' : '切换到浅色主题'}
              onClick={onToggleTheme}
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </IconButton>
          )}
          {/* 更多玩法：精简态收纳被折叠的次级入口 + 一键密度切换；完整态仅保留密度开关 */}
          <div className="relative">
            <IconButton
              label="更多玩法"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              variant={moreOpen ? 'secondary' : 'ghost'}
              onClick={() => setMoreOpen((v) => !v)}
            >
              <SlidersHorizontal className="h-4 w-4" />
            </IconButton>

            {renderDropdown('更多玩法', wideOverflowSections)}
          </div>
          {settingsButton}
          {onOpenWorkbench && (
            <button type="button" onClick={onOpenWorkbench} title="AI 管家 / 内置手册（Ctrl + K）" aria-label="AI 管家 / 内置手册（Ctrl + K）" className="ml-0.5 flex shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-accent-line bg-accent-soft px-2.5 py-1.5 text-[11px] font-medium text-fg transition-colors hover:brightness-110 sm:@max-[700px]:px-1.5">
              <Sparkles className="h-3.5 w-3.5 text-accent" />
              <span className="whitespace-nowrap sm:@max-[700px]:hidden">AI 管家</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
