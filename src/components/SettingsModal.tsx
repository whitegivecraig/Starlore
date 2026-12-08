import React, { lazy, Suspense } from 'react';
import { BookOpen, Cloud, Cpu, Loader2, Sparkles } from 'lucide-react';
import type { SettingsTab } from './chat/types';
import { Modal, Tabs, type TabItem } from './ui';
import { cn } from './ui/cn';

const CharactersPanel = lazy(() =>
  import('./settings/CharactersPanel').then((m) => ({ default: m.CharactersPanel }))
);
const WorldbooksPanel = lazy(() =>
  import('./settings/WorldbooksPanel').then((m) => ({ default: m.WorldbooksPanel }))
);
const PersonasPanel = lazy(() =>
  import('./settings/PersonasPanel').then((m) => ({ default: m.PersonasPanel }))
);
const PlotPanel = lazy(() =>
  import('./settings/PlotPanel').then((m) => ({ default: m.PlotPanel }))
);
const MemoryPanel = lazy(() =>
  import('./settings/MemoryPanel').then((m) => ({ default: m.MemoryPanel }))
);
const PromptPresetPanel = lazy(() =>
  import('./settings/PromptPresetPanel').then((m) => ({ default: m.PromptPresetPanel }))
);
const TextRulesPanel = lazy(() =>
  import('./settings/TextRulesPanel').then((m) => ({ default: m.TextRulesPanel }))
);
const ApiPanel = lazy(() =>
  import('./settings/ApiPanel').then((m) => ({ default: m.ApiPanel }))
);
const MediaPanel = lazy(() =>
  import('./settings/MediaPanel').then((m) => ({ default: m.MediaPanel }))
);
const SyncAndAboutPanel = lazy(() =>
  import('./settings/SyncAndAboutPanel').then((m) => ({ default: m.SyncAndAboutPanel }))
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
  onChangeTab: (tab: SettingsTab) => void;
  onClose: () => void;
}

type GroupId = 'roles' | 'story' | 'engine' | 'sync';

const GROUPS: TabItem<GroupId>[] = [
  { id: 'roles', label: '角色与面具', icon: <Sparkles className="h-3.5 w-3.5" /> },
  { id: 'story', label: '剧本与世界', icon: <BookOpen className="h-3.5 w-3.5" /> },
  { id: 'engine', label: '模型与引擎', icon: <Cpu className="h-3.5 w-3.5" /> },
  { id: 'sync', label: '同步与关于', icon: <Cloud className="h-3.5 w-3.5" /> },
];

const SUB_TABS: Record<GroupId, Array<{ id: SettingsTab; label: string }>> = {
  roles: [
    { id: 'characters', label: '登场角色' },
    { id: 'personas', label: '我的面具' },
  ],
  story: [
    { id: 'worldbooks', label: '世界书' },
    { id: 'plot', label: '剧情玩法' },
    { id: 'memory', label: '剧情记忆' },
  ],
  engine: [
    { id: 'api', label: '接口与模型' },
    { id: 'media', label: '生图与语音' },
    { id: 'preset', label: '预设编排' },
    { id: 'text', label: '正文显示' },
  ],
  sync: [],
};

function groupOfTab(tab: SettingsTab): GroupId {
  if (tab === 'characters' || tab === 'personas') return 'roles';
  if (tab === 'worldbooks' || tab === 'plot' || tab === 'memory') return 'story';
  if (tab === 'sync') return 'sync';
  return 'engine';
}

const DEFAULT_TAB_FOR_GROUP: Record<GroupId, SettingsTab> = {
  roles: 'characters',
  story: 'worldbooks',
  engine: 'api',
  sync: 'sync',
};

/**
 * 设定工坊：4 个一级大类 + 顶部紧凑子标签，手机端一屏清爽可见，
 * 同时保持外部 onOpenSettings(tab) 的所有直达入口完全兼容。
 */
export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  activeTab,
  onChangeTab,
  onClose,
}) => {
  const activeGroup = groupOfTab(activeTab);
  const subItems = SUB_TABS[activeGroup];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="设定工坊与配置"
      closeLabel="关闭设置"
      maxWidthClass="max-w-4xl"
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
          {subItems.length > 0 && (
            <div className="flex shrink-0 flex-wrap gap-1.5 border-b border-line bg-surface/60 px-4 py-2">
              {subItems.map((item) => {
                const active = item.id === activeTab;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onChangeTab(item.id)}
                    className={cn(
                      'rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer',
                      active
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-fg-muted hover:bg-hover hover:text-fg'
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <Suspense fallback={<PanelFallback />}>
              {activeTab === 'characters' && <CharactersPanel onCloseModal={onClose} />}
              {activeTab === 'worldbooks' && <WorldbooksPanel />}
              {activeTab === 'personas' && <PersonasPanel />}
              {activeTab === 'plot' && <PlotPanel />}
              {activeTab === 'memory' && <MemoryPanel />}
              {activeTab === 'preset' && <PromptPresetPanel />}
              {activeTab === 'text' && <TextRulesPanel />}
              {activeTab === 'api' && <ApiPanel />}
              {activeTab === 'media' && <MediaPanel />}
              {activeTab === 'sync' && <SyncAndAboutPanel />}
            </Suspense>
          </div>
        </div>
      </div>
    </Modal>
  );
};
