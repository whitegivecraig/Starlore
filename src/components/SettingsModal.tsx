import React, { lazy, Suspense } from 'react';
import { BookOpen, Brain, Cpu, Layers, Loader2, Palette, Replace, Route, Sparkles, User } from 'lucide-react';
import type { SettingsTab } from './chat/types';
import { Modal, Tabs, type TabItem } from './ui';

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

const TABS: TabItem<SettingsTab>[] = [
  { id: 'characters', label: '角色卡', icon: <Sparkles className="h-3.5 w-3.5" /> },
  { id: 'worldbooks', label: '世界书', icon: <BookOpen className="h-3.5 w-3.5" /> },
  { id: 'personas', label: '我的面具', icon: <User className="h-3.5 w-3.5" /> },
  { id: 'plot', label: '剧情玩法', icon: <Route className="h-3.5 w-3.5" /> },
  { id: 'memory', label: '剧情记忆', icon: <Brain className="h-3.5 w-3.5" /> },
  { id: 'preset', label: '预设编排', icon: <Layers className="h-3.5 w-3.5" /> },
  { id: 'text', label: '正文显示', icon: <Replace className="h-3.5 w-3.5" /> },
  { id: 'api', label: '模型与数据', icon: <Cpu className="h-3.5 w-3.5" /> },
  { id: 'media', label: '生图与语音', icon: <Palette className="h-3.5 w-3.5" /> },
];

/**
 * 设定工坊：窄屏是顶部标签 + 底部抽屉，宽屏是左导航 + 右侧内容的两栏布局。
 * 面板内容各自滚动，切换分类不会丢滚动位置之外的状态。
 */
export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  activeTab,
  onChangeTab,
  onClose,
}) => (
  <Modal
    open={open}
    onClose={onClose}
    title="设定工坊与配置"
    closeLabel="关闭设置"
    maxWidthClass="max-w-4xl"
    bodyClassName="flex min-h-0 flex-1 overflow-hidden p-0"
  >
    <div className="flex min-h-0 w-full flex-col lg:flex-row">
      <Tabs items={TABS} value={activeTab} onChange={onChangeTab} ariaLabel="设置分类" />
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
        </Suspense>
      </div>
    </div>
  </Modal>
);
