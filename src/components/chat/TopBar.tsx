import React from 'react';
import {
  BookOpen,
  Clapperboard,
  GitBranch,
  Menu,
  Moon,
  Music,
  Route,
  Settings,
  Sparkles,
  Sun,
  User,
  Volume2,
  VolumeX,
  Wallet,
} from 'lucide-react';
import type { Character } from '../../types';
import { AvatarInline } from '../Avatar';
import { IconButton } from '../ui';
import type { SettingsTab } from './types';
import type { Theme } from '../../hooks/useTheme';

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
  theaterActive?: boolean;
  onToggleTheater?: () => void;
  /** 打开 AI 管家 / 内置手册工作台（Ctrl/Cmd + K） */
  onOpenWorkbench?: () => void;
  /** 宽屏常驻侧栏时不需要汉堡按钮 */
  showMenuButton?: boolean;
}

/** 顶栏：角色身份、世界书/面具入口、自动朗读、余额、主题、设置 */
export const TopBar: React.FC<TopBarProps> = ({
  character,
  sessionTitle,
  personaName,
  worldbookName,
  plotActive = false,
  balanceLabel,
  balanceTitle,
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
  theaterActive = false,
  onToggleTheater,
  onOpenWorkbench,
  showMenuButton = true,
}) => (
  <header className="z-10 flex shrink-0 items-center justify-between gap-2 border-b border-line bg-raised/90 px-2.5 py-2 backdrop-blur-md">
    <div className="flex min-w-0 items-center gap-2">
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
      {balanceLabel && (
        <button
          type="button"
          onClick={() => onOpenSettings('api')}
          title={balanceTitle}
          className="hidden items-center gap-1 rounded-lg border border-success-line bg-success-soft px-2 py-1 text-success-fg transition-colors hover:brightness-110 sm:flex cursor-pointer"
        >
          <Wallet className="h-3.5 w-3.5" />
          <span className="text-[11px] tabular-nums">{balanceLabel}</span>
        </button>
      )}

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
      <IconButton
        label={theme === 'light' ? '切换到深色主题' : '切换到浅色主题'}
        onClick={onToggleTheme}
      >
        {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
      </IconButton>
      <IconButton
        label="模型与全局设置"
        onClick={() => onOpenSettings('api')}
        className="relative"
      >
        <Settings className="h-4 w-4" />
        {demoMode && (
          <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-warn" />
        )}
      </IconButton>
      {onOpenWorkbench && (
        <IconButton label="AI 管家 / 内置手册（Ctrl + K）" onClick={onOpenWorkbench}>
          <Sparkles className="h-4 w-4" />
        </IconButton>
      )}
    </div>
  </header>
);
