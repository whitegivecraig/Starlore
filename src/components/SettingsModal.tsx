import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Cpu, Loader2, Palette, Search, Sparkles, X } from 'lucide-react';
import type { SettingsTab } from './chat/types.ts';
import { normalizeSettingsAnchor, settingsAnchorSelector } from '../utils/settingsAnchor.ts';
import { searchSettings, type SettingSearchItem } from '../utils/settingsIndex.ts';
import { PanelErrorBoundary } from './ErrorBoundary.tsx';
import { lazyWithRetry } from './ui/lazyRetry.ts';
import { Modal, Tabs, type TabItem } from './ui/index.ts';
import { cn } from './ui/cn.ts';

const CharactersPanel = lazyWithRetry(() =>
  import('./settings/CharactersPanel.tsx').then((m) => ({ default: m.CharactersPanel }))
);
const WorldbooksPanel = lazyWithRetry(() =>
  import('./settings/WorldbooksPanel.tsx').then((m) => ({ default: m.WorldbooksPanel }))
);
const PersonasPanel = lazyWithRetry(() =>
  import('./settings/PersonasPanel.tsx').then((m) => ({ default: m.PersonasPanel }))
);
const PlotPanel = lazyWithRetry(() =>
  import('./settings/PlotPanel.tsx').then((m) => ({ default: m.PlotPanel }))
);
const MemoryPanel = lazyWithRetry(() =>
  import('./settings/MemoryPanel.tsx').then((m) => ({ default: m.MemoryPanel }))
);
const PromptPresetPanel = lazyWithRetry(() =>
  import('./settings/PromptPresetPanel.tsx').then((m) => ({ default: m.PromptPresetPanel }))
);
const TextRulesPanel = lazyWithRetry(() =>
  import('./settings/TextRulesPanel.tsx').then((m) => ({ default: m.TextRulesPanel }))
);
const ApiPanel = lazyWithRetry(() =>
  import('./settings/ApiPanel.tsx').then((m) => ({ default: m.ApiPanel }))
);
const MediaPanel = lazyWithRetry(() =>
  import('./settings/MediaPanel.tsx').then((m) => ({ default: m.MediaPanel }))
);
const ExtensionsPanel = lazyWithRetry(() =>
  import('./settings/ExtensionsPanel.tsx').then((m) => ({ default: m.ExtensionsPanel }))
);
const SyncAndAboutPanel = lazyWithRetry(() =>
  import('./settings/SyncAndAboutPanel.tsx').then((m) => ({ default: m.SyncAndAboutPanel }))
);

const PanelFallback = () => (
  <div className="flex h-40 items-center justify-center text-xs text-fg-muted">
    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
    加载设置面板…
  </div>
);

interface SettingsModalProps {
  open: boolean;
  activeTab: SettingsTab;
  /** 打开时要定位并高亮的设置锚点（data-setting-anchor），如 api-connection / reading-prefs */
  initialAnchor?: string;
  /** 从连接类报错直达时，自动在「接口与模型」里跑一次 16 token 真对话探测 */
  autoProbe?: boolean;
  /** 从教程 / 横幅直达时，自动展开「快速接入向导」 */
  autoWizard?: boolean;
  onChangeTab: (tab: SettingsTab) => void;
  onClose: () => void;
}

type GroupId = 'roles' | 'story' | 'engine' | 'system';

const GROUPS: TabItem<GroupId>[] = [
  { id: 'roles', label: '角色与世界', shortLabel: '角色', icon: <Sparkles className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'story', label: '剧场与规则', shortLabel: '剧场', icon: <BookOpen className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'engine', label: '模型与媒体', shortLabel: '模型', icon: <Cpu className="h-3.5 w-3.5 shrink-0" /> },
  { id: 'system', label: '外观与系统', shortLabel: '系统', icon: <Palette className="h-3.5 w-3.5 shrink-0" /> },
];

const SUB_TABS: Record<GroupId, Array<{ id: SettingsTab; label: string }>> = {
  roles: [
    { id: 'characters', label: '登场角色' },
    { id: 'personas', label: '我的面具' },
    { id: 'worldbooks', label: '世界书' },
  ],
  story: [
    { id: 'plot', label: '剧情玩法' },
    { id: 'memory', label: '剧情记忆' },
    { id: 'preset', label: '预设编排' },
  ],
  engine: [
    { id: 'api', label: '接口与模型' },
    { id: 'media', label: '生图与语音' },
  ],
  system: [
    { id: 'text', label: '界面与正文' },
    { id: 'extensions', label: '扩展面板' },
    { id: 'sync', label: '同步与关于' },
  ],
};

function groupOfTab(tab: SettingsTab): GroupId {
  if (tab === 'characters' || tab === 'personas' || tab === 'worldbooks') return 'roles';
  if (tab === 'plot' || tab === 'memory' || tab === 'preset') return 'story';
  if (tab === 'api' || tab === 'media') return 'engine';
  return 'system';
}

const DEFAULT_TAB_FOR_GROUP: Record<GroupId, SettingsTab> = {
  roles: 'characters',
  story: 'plot',
  engine: 'api',
  system: 'text',
};

/**
 * 设定工坊：4 个一级大类（带分组标题与说明）+ 顶部紧凑子标签，手机端一屏清爽可见，
 * 同时保持外部 onOpenSettings(tab) 的所有直达入口与既有 Tab 文案完全兼容。
 */
export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  activeTab,
  initialAnchor,
  autoProbe = false,
  autoWizard = false,
  onChangeTab,
  onClose,
}) => {
  const activeGroup = groupOfTab(activeTab);
  const subItems = SUB_TABS[activeGroup];
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const locatedAnchorRef = useRef<string | null>(null);

  const searchHits = useMemo(() => searchSettings(searchQuery, 8), [searchQuery]);

  // 设置弹窗打开且焦点不在输入框时，按 / 快速聚焦搜索框
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      e.preventDefault();
      setMobileSearchOpen(true);
      window.setTimeout(() => searchInputRef.current?.focus(), 0);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  /** 滚动到设置锚点并短暂高亮；面板懒加载时最多重试 15 次 × 60ms */
  const locateAnchor = (rawAnchor: string) => {
    const selector = settingsAnchorSelector(rawAnchor);
    if (!selector) return;
    let tries = 0;
    const locate = () => {
      const root = contentScrollRef.current;
      const target = root?.querySelector<HTMLElement>(selector);
      if (target) {
        const details = target.closest('details') ?? (target.tagName === 'DETAILS' ? (target as HTMLDetailsElement) : null);
        if (details) details.open = true;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('ring-2', 'ring-accent', 'rounded-xl');
        window.setTimeout(() => {
          target.classList.remove('ring-2', 'ring-accent', 'rounded-xl');
        }, 1600);
        return;
      }
      if (tries < 15) {
        tries += 1;
        window.setTimeout(locate, 60);
      }
    };
    window.setTimeout(locate, 50);
  };

  // 外部直达（报错卡片「检查接口连接」/ 等待气泡「去放宽等待上限」等）：打开时定位到指定设置并高亮
  useEffect(() => {
    if (!open) {
      locatedAnchorRef.current = null;
      return;
    }
    const anchor = normalizeSettingsAnchor(initialAnchor);
    if (!anchor || locatedAnchorRef.current === anchor) return;
    locatedAnchorRef.current = anchor;
    locateAnchor(anchor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeTab, initialAnchor]);

  const jumpToSetting = (item: SettingSearchItem) => {
    setSearchQuery('');
    setMobileSearchOpen(false);
    onChangeTab(item.tab);
    if (item.anchor) locateAnchor(item.anchor);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="设定工坊与配置"
      closeLabel="关闭设置"
      maxWidthClass="max-w-4xl xl:max-w-6xl 2xl:max-w-7xl"
      bodyClassName="flex min-h-0 flex-1 overflow-hidden p-0"
    >
      <div className="flex min-h-0 w-full flex-col lg:flex-row">
        <Tabs
          items={GROUPS}
          value={activeGroup}
          onChange={(g) => onChangeTab(DEFAULT_TAB_FOR_GROUP[g])}
          ariaLabel="设置分类"
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* 顶部单行子标签 + 紧凑搜索触发（移动端默认收起搜索框，省出 ~95px 垂直空间） */}
          <div className="relative shrink-0 border-b border-line bg-surface/75 px-3 py-1.5 sm:px-4 sm:py-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar">
                {subItems.map((item) => {
                  const active = item.id === activeTab;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onChangeTab(item.id)}
                      className={cn(
                        'shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer max-md:inline-flex max-md:min-h-11 max-md:items-center',
                        active
                          ? 'bg-accent-solid text-white shadow-sm'
                          : 'text-fg-muted hover:bg-hover hover:text-fg'
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <div className="hidden w-52 shrink-0 items-center sm:flex md:w-60">
                <div className="relative flex w-full items-center">
                  <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-fg-subtle" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索设置（按 /）"
                    aria-label="搜索设置项"
                    className="w-full rounded-lg border border-line bg-inset py-1 pl-8 pr-6 text-xs text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="清空搜索"
                      className="absolute right-1.5 rounded p-0.5 text-fg-subtle hover:text-fg cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileSearchOpen((v) => !v);
                  window.setTimeout(() => searchInputRef.current?.focus(), 20);
                }}
                aria-label="搜索设置项"
                aria-expanded={mobileSearchOpen}
                className={cn(
                  'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border text-fg-muted transition-colors sm:hidden cursor-pointer',
                  mobileSearchOpen ? 'border-accent-line bg-accent-soft text-accent' : 'border-line bg-inset hover:text-fg'
                )}
              >
                <Search className="h-3.5 w-3.5" />
              </button>
            </div>
            {mobileSearchOpen && (
              <div className="relative mt-1.5 flex items-center sm:hidden">
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-fg-subtle" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索设置项（旁路、超时、音色、壁纸…）"
                  aria-label="搜索设置项"
                  autoFocus
                  className="w-full rounded-lg border border-line bg-inset py-1.5 pl-8 pr-7 text-xs text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="清空搜索"
                    className="absolute right-2 rounded p-0.5 text-fg-subtle hover:text-fg cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
            {searchQuery.trim() && (
              <div className="absolute left-3 right-3 top-full z-30 mt-1 rounded-xl border border-line bg-raised p-1 shadow-pop sm:left-4 sm:right-4">
                {searchHits.length > 0 ? (
                  searchHits.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => jumpToSetting(item)}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-hover cursor-pointer"
                    >
                      <span className="truncate font-medium text-fg">{item.label}</span>
                      <span className="shrink-0 text-[11px] text-fg-subtle">{item.path}</span>
                    </button>
                  ))
                ) : (
                  <div className="px-2.5 py-2 text-xs text-fg-subtle">
                    没有找到「{searchQuery.trim()}」——试试换个词，或按 Ctrl/⌘+K 问问 AI 管家。
                  </div>
                )}
              </div>
            )}
          </div>
          <div
            ref={contentScrollRef}
            className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain p-3 sm:p-4"
            style={{ contain: 'layout paint', willChange: 'scroll-position' }}
          >
            <PanelErrorBoundary key={activeTab}>
              <Suspense fallback={<PanelFallback />}>
                {activeTab === 'characters' && <CharactersPanel onCloseModal={onClose} />}
                {activeTab === 'worldbooks' && <WorldbooksPanel />}
                {activeTab === 'personas' && <PersonasPanel />}
                {activeTab === 'plot' && <PlotPanel />}
                {activeTab === 'memory' && <MemoryPanel />}
                {activeTab === 'preset' && <PromptPresetPanel />}
                {activeTab === 'text' && <TextRulesPanel />}
                {activeTab === 'api' && <ApiPanel autoProbe={autoProbe} autoWizard={autoWizard} />}
                {activeTab === 'media' && <MediaPanel />}
                {activeTab === 'extensions' && <ExtensionsPanel />}
                {activeTab === 'sync' && <SyncAndAboutPanel />}
              </Suspense>
            </PanelErrorBoundary>
          </div>
        </div>
      </div>
    </Modal>
  );
};
