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
import type { SettingsTab } from './types.ts';
import type { Theme } from '../../hooks/useTheme.ts';
import { resetRoomUnread, useRoomStatus } from '../../hooks/useRoomStatus.ts';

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

const BADGE_TONE: Record<'on' | 'off' | 'warn', string> = {
  on: 'border-info-line bg-info-soft text-info-fg',
  off: 'border-line bg-hover text-fg-subtle',
  warn: 'border-warn-line bg-warn-soft text-warn-fg',
};

/**
 * 顶栏：角色身份、世界书/面具入口、自动朗读、余额、主题、设置。
 *
 * 窄屏（< sm）顶栏只留 3 个 IconButton + 1 个「管家」文字入口，其余收进「更多」菜单；
 * 余额胶囊是文字短标签，单独占位、不计入紧凑栏。宽屏恢复完整图标行。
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
  onOpenWorkbench,
  onOpenChatFind,
  showMenuButton = true,
  leadingExtra,
}) => {
  const [moreOpen, setMoreOpen] = useState(false);
  // 联机房间状态：常驻指示（在线人数 / 断线 / 未认领指令），收起面板也看得见
  const roomStatus = useRoomStatus();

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

  // Esc 关闭：和站内其它弹出层保持一致的键位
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

  /** 菜单项：顺序按使用频率从高到低，状态一律用文字徽标直说不含糊 */
  const moreItems: MoreItem[] = [
    {
      key: 'worldbooks',
      icon: <BookOpen className="h-4 w-4" />,
      label: '世界观 / 世界书',
      badge: worldbookName
        ? { text: worldbookName, tone: 'on' }
        : { text: '未绑定', tone: 'off' },
      onSelect: runItem(() => onOpenSettings('worldbooks')),
    },
    {
      key: 'personas',
      icon: <User className="h-4 w-4" />,
      label: '我的身份面具',
      badge: { text: personaName, tone: 'on' },
      onSelect: runItem(() => onOpenSettings('personas')),
    },
    {
      key: 'plot',
      icon: <Route className="h-4 w-4" />,
      label: '剧情玩法',
      badge: plotActive ? { text: '已启用', tone: 'on' } : { text: '未启用', tone: 'off' },
      onSelect: runItem(() => onOpenSettings('plot')),
    },
    ...(onOpenChatFind
      ? [
          {
            key: 'chat-find',
            icon: <Search className="h-4 w-4" />,
            label: '搜索聊天记录',
            badge: { text: '查找', tone: 'off' as const },
            onSelect: runItem(onOpenChatFind),
          },
        ]
      : []),
    ...(onOpenStoryGraph
      ? [
          {
            key: 'story-graph',
            icon: <GitBranch className="h-4 w-4" />,
            label: '剧情树与时间线',
            badge: { text: '时间线', tone: 'off' as const },
            onSelect: runItem(onOpenStoryGraph),
          },
        ]
      : []),
    ...(onOpenRoom
      ? [
          {
            key: 'room',
            icon: <Users className="h-4 w-4" />,
            label: '联机同房跑团',
            badge: roomBadge,
            onSelect: runItem(handleOpenRoom),
          },
        ]
      : []),
    ...(onToggleTheater
      ? [
          {
            key: 'theater',
            icon: <Clapperboard className="h-4 w-4" />,
            label: 'AI 自主演戏（挂机剧场）',
            badge: theaterActive
              ? { text: '演戏中', tone: 'warn' as const }
              : { text: '待机', tone: 'off' as const },
            onSelect: runItem(onToggleTheater),
          },
        ]
      : []),
    {
      key: 'auto-read',
      icon: autoRead ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />,
      label: '自动朗读',
      badge: autoRead ? { text: '开', tone: 'on' } : { text: '关', tone: 'off' },
      onSelect: runItem(onToggleAutoRead),
    },
    ...(onToggleBgm
      ? [
          {
            key: 'bgm',
            icon: <Music className="h-4 w-4" />,
            label: '背景氛围音',
            badge: bgmOn ? { text: '开', tone: 'on' as const } : { text: '关', tone: 'off' as const },
            onSelect: runItem(onToggleBgm),
          },
        ]
      : []),
    ...(pricing
      ? [
          {
            key: 'pricing',
            icon: <Clock className="h-4 w-4" />,
            label: '峰谷定价',
            badge: {
              text: pricing.shortLabel || pricing.label,
              tone: pricing.offPeak ? ('on' as const) : ('off' as const),
            },
            onSelect: runItem(() => onOpenSettings('api')),
          },
        ]
      : []),
    {
      key: 'theme',
      icon: theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />,
      label: theme === 'light' ? '切换到深色主题' : '切换到浅色主题',
      badge: { text: theme === 'light' ? '浅色' : '深色', tone: 'off' },
      onSelect: runItem(onToggleTheme),
    },
    ...(onOpenWorkbench
      ? [
          {
            key: 'workbench',
            icon: <Sparkles className="h-4 w-4" />,
            label: 'AI 管家 / 内置手册',
            badge: { text: 'Ctrl K', tone: 'off' as const },
            onSelect: runItem(onOpenWorkbench),
          },
        ]
      : []),
  ];

  const settingsButton = (
    <IconButton
      label={demoMode ? '模型与全局设置（演示模式）' : '模型与全局设置'}
      onClick={() => onOpenSettings('api')}
      className="relative"
    >
      <Settings className="h-4 w-4" />
      {demoMode && (
        <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-warn" />
      )}
    </IconButton>
  );

  return (
    <header className="relative z-30 flex shrink-0 items-center justify-between gap-2 border-b border-line bg-raised/90 px-2.5 py-2 backdrop-blur-md">
      <div className="flex min-w-0 flex-1 items-center gap-2">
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
          className="group flex min-w-0 items-center gap-2.5 rounded-xl px-1 py-0.5 text-left transition-colors hover:bg-hover cursor-pointer"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-accent-line bg-accent-soft text-lg">
            <AvatarInline value={avatarOverride || character.avatar} className="h-full w-full text-lg flex items-center justify-center" />
          </span>
          <span className="min-w-0">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-sm font-semibold text-fg transition-colors group-hover:text-accent">
                {character.name}
              </span>
              {worldbookName && (
                <span className="hidden shrink-0 items-center gap-1 rounded-md border border-warn-line bg-warn-soft px-1.5 py-0.5 text-[11px] text-warn-fg sm:inline-flex">
                  <BookOpen className="h-3 w-3" />
                  {worldbookName}
                </span>
              )}
            </span>
            <span className="block truncate text-[11px] text-fg-subtle">
              {`${worldbookName ? `${worldbookName} / ` : ''}${sessionTitle} · 我是「${personaName}」`}
            </span>
          </span>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {/* 峰谷价：宽屏独立胶囊；窄屏并入余额胶囊的短后缀，峰时不占位 */}
        {pricing && (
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
            <button
              type="button"
              onClick={onOpenWorkbench}
              title="AI 管家 / 内置手册（Ctrl + K）"
              aria-label="AI 管家 / 内置手册"
              className="flex shrink-0 items-center gap-1 rounded-xl border border-accent-line bg-accent-soft px-2 py-1.5 text-[11px] font-medium text-fg transition-colors hover:brightness-110 cursor-pointer"
            >
              <Sparkles className="h-4 w-4 text-accent" />
              <span className="whitespace-nowrap">
                <span className="hidden min-[390px]:inline">AI </span>管家
              </span>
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

            {moreOpen && (
              <>
                <div
                  className="fixed inset-0 z-20"
                  onClick={() => setMoreOpen(false)}
                  aria-hidden="true"
                />
                <div
                  role="menu"
                  aria-label="更多操作"
                  className="absolute right-0 top-full z-30 mt-1 max-h-[70vh] w-60 overflow-y-auto rounded-xl border border-line bg-raised p-1 shadow-pop"
                >
                  <div className="px-2 py-1 text-[11px] text-fg-subtle">更多功能</div>
                  {moreItems.map((item) => (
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
              </>
            )}
          </div>
        </div>

        {/* 宽屏完整图标行 */}
        <div className="hidden items-center gap-0.5 sm:flex">
          <IconButton label="世界观 / 世界书" onClick={() => onOpenSettings('worldbooks')}>
            <BookOpen className="h-4 w-4" />
          </IconButton>
          <IconButton label="我的身份面具" onClick={() => onOpenSettings('personas')}>
            <User className="h-4 w-4" />
          </IconButton>
          <IconButton
            label={plotActive ? '剧情玩法（已启用，点击查看）' : '剧情玩法（点击设定大致剧情与规则）'}
            onClick={() => onOpenSettings('plot')}
            variant={plotActive ? 'info' : 'ghost'}
          >
            <Route className="h-4 w-4" />
          </IconButton>
          {onOpenStoryGraph && (
            <IconButton
              label="剧情树与时间线（Story Graph）"
              onClick={onOpenStoryGraph}
            >
              <GitBranch className="h-4 w-4" />
            </IconButton>
          )}
          {onToggleTheater && (
            <IconButton
              label={theaterActive ? 'AI 自主演戏中（点击打开导演台）' : 'AI 自主演戏（挂机剧场）'}
              aria-pressed={theaterActive}
              onClick={onToggleTheater}
              variant={theaterActive ? 'info' : 'ghost'}
            >
              <Clapperboard className="h-4 w-4" />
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
          <IconButton
            label={autoRead ? '自动朗读已开启（点击关闭）' : '自动朗读已关闭（点击开启）'}
            aria-pressed={autoRead}
            onClick={onToggleAutoRead}
            variant={autoRead ? 'info' : 'ghost'}
          >
            {autoRead ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </IconButton>
          {onToggleBgm && (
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
          <IconButton
            label={theme === 'light' ? '切换到深色主题' : '切换到浅色主题'}
            onClick={onToggleTheme}
          >
            {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          </IconButton>
          {settingsButton}
          {onOpenWorkbench && (
            <IconButton label="AI 管家 / 内置手册（Ctrl + K）" onClick={onOpenWorkbench}>
              <Sparkles className="h-4 w-4" />
            </IconButton>
          )}
        </div>
      </div>
    </header>
  );
};
