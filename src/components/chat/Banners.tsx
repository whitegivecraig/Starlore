import React from 'react';
import {
  BookOpen,
  ChevronRight,
  EyeOff,
  RefreshCw,
  Route,
  ScrollText,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import type { Character } from '../../types/index.ts';
import { isLocalBaseUrl } from '../../utils/llmClient.ts';
import { AvatarInline } from '../Avatar.tsx';
import { Alert, Button, IconButton } from '../ui/index.ts';
import type { SettingsTab } from './types.ts';

/* ── 顶部提示条 ─────────────────────────────────────────── */

/** 演示模式 / 本地服务没连上：点一下就能去配置 */
export const DemoBanner: React.FC<{
  baseUrl: string;
  onOpenSettings: (tab: SettingsTab) => void;
}> = ({ baseUrl, onOpenSettings }) => (
  <button
    type="button"
    onClick={() => onOpenSettings('api')}
    className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-line bg-warn-soft px-3 py-1.5 text-left transition-colors hover:brightness-110 cursor-pointer"
  >
    <span className="flex items-center gap-1.5 text-xs text-warn-fg">
      <Sparkles className="h-3.5 w-3.5 shrink-0" />
      {isLocalBaseUrl(baseUrl)
        ? `还没连上本地服务（${baseUrl.replace(/^https?:\/\//, '')}）：启动 LM Studio 的 Local Server 后会自动识别模型`
        : '当前为本地演示模式，可先体验界面；点击此处配置 API Key 接入真实模型'}
    </span>
    <ChevronRight className="h-4 w-4 shrink-0 text-warn-fg" />
  </button>
);

/** 多人同场：列出在场的人，并给一键切回单线的入口 */
export const MultiSpeakerBanner: React.FC<{
  speakerNames: string[];
  activePersonaName: string;
  onSwitchToSolo: () => void;
}> = ({ speakerNames, activePersonaName, onSwitchToSolo }) => (
  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-accent-soft px-3 py-1.5">
    <div className="flex min-w-0 items-center gap-1.5">
      <Users className="h-3.5 w-3.5 shrink-0 text-accent" />
      <span className="truncate text-[11px] leading-relaxed text-fg-muted">
        在场：
        {speakerNames.map((n) => (n === activePersonaName ? `${n}（我）` : n)).join('、')}
        · 多人同场，所有发言都参与上下文
      </span>
    </div>
    <Button size="xs" onClick={onSwitchToSolo} title="只让当前面具的发言进入上下文">
      改为单线隔离
    </Button>
  </div>
);

/** 单线隔离：说明哪些发言被挡在上下文之外 */
export const SoloIsolationBanner: React.FC<{
  personaName: string;
  isolatedNames: string[];
  isolatedCount: number;
  onSwitchToMulti: () => void;
}> = ({ personaName, isolatedNames, isolatedCount, onSwitchToMulti }) => (
  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-raised px-3 py-1.5">
    <div className="flex min-w-0 items-center gap-1.5">
      <EyeOff className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
      <span className="truncate text-[11px] leading-relaxed text-fg-muted">
        当前视角「{personaName}」：
        {isolatedNames.length > 0 ? `「${isolatedNames.join('、')}」的` : '其他面具的'}
        {isolatedCount} 条发言已隔离，只显示不参与上下文
      </span>
    </div>
    <Button size="xs" variant="primary" onClick={onSwitchToMulti} title="让所有面具的发言都进入上下文">
      改为多人同场
    </Button>
  </div>
);

/** 剧情里自动登场的配角 */
export const CastStrip: React.FC<{
  main: Character;
  cast: Character[];
  onOpenCharacters: () => void;
}> = ({ main, cast, onOpenCharacters }) => (
  <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-line bg-success-soft px-3 py-1.5">
    <span className="flex shrink-0 items-center gap-1 text-[11px] text-success-fg">
      <Users className="h-3 w-3" />
      登场人物
    </span>
    <div className="flex shrink-0 items-center gap-1.5">
      <span className="flex items-center gap-1 rounded-full border border-line bg-raised py-0.5 pl-0.5 pr-1.5 text-[11px] text-fg-muted">
        <AvatarInline value={main.avatar} className="flex h-4 w-4 items-center justify-center text-[13px] leading-none" />
        {main.name}
      </span>
      {cast.map((c) => (
        <span
          key={c.id}
          title={c.tagline || '剧情中登场的配角'}
          className="flex items-center gap-1 rounded-full border border-success-line bg-raised py-0.5 pl-0.5 pr-1.5 text-[11px] text-success-fg"
        >
          <AvatarInline value={c.avatar} className="flex h-4 w-4 items-center justify-center text-[13px] leading-none" />
          {c.name}
        </span>
      ))}
    </div>
    <Button size="xs" className="ml-auto shrink-0" onClick={onOpenCharacters} title="在角色列表里查看/完善这些人物">
      角色列表
    </Button>
  </div>
);

/** 上下文被裁剪时明说一声，别让用户以为模型记得一切 */
export const ContextNotice: React.FC<{ omittedCount: number; contextWindow: number }> = ({
  omittedCount,
  contextWindow,
}) => (
  <div className="flex shrink-0 items-center gap-1.5 border-b border-line bg-raised/50 px-3 py-1 text-[11px] text-fg-subtle">
    <span className="h-1 w-1 shrink-0 rounded-full bg-fg-subtle" />
    模型只看最近 {Math.max(2, contextWindow || 20)} 条消息，更早的 {omittedCount}{' '}
    条已省略（可在「设置 → 模型与数据」里调大上下文窗口）
  </div>
);

/** 边打字边预览会激活哪些世界书条目 */
export const LiveWorldbookStrip: React.FC<{ titles: string[] }> = ({ titles }) => (
  <div className="flex items-center gap-1.5 overflow-x-auto px-3 pb-1.5">
    <span className="flex shrink-0 items-center gap-1 text-[11px] text-warn-fg">
      <BookOpen className="h-3 w-3" />
      已激活世界书:
    </span>
    {titles.map((title) => (
      <span
        key={title}
        className="shrink-0 rounded-full border border-warn-line bg-warn-soft px-2 py-0.5 text-[11px] text-warn-fg"
      >
        {title}
      </span>
    ))}
  </div>
);

/* ── 输入区上方的动态提示 ───────────────────────────────── */

interface NoticeStackProps {
  castNotice: string | null;
  onDismissCast: () => void;
  onViewCast: () => void;
  placeNotice: string | null;
  onDismissPlace: () => void;
  onViewPlace: () => void;
  /** 角色卡自动优化完成提示 */
  cardNotice: string | null;
  onDismissCard: () => void;
  onViewCard: () => void;
  /** 阶段目标达成提示 */
  plotNotice: string | null;
  onDismissPlot: () => void;
  onViewPlot: () => void;
  /** 自动总结完成提示 */
  summaryNotice: string | null;
  onDismissSummary: () => void;
  onViewSummary: () => void;
  storageError: string | null;
  onExport: () => void;
  error: { title: string; hint: string } | null;
  onDismissError: () => void;
  canRetry: boolean;
  onRetry: () => void;
  canEditResend?: boolean;
  onEditResend?: () => void;
  isStreaming: boolean;
}

/** 新人物 / 新地点 / 存储写满 / 请求报错：都堆在输入框上方，不挡消息 */
export const NoticeStack: React.FC<NoticeStackProps> = ({
  castNotice,
  onDismissCast,
  onViewCast,
  placeNotice,
  onDismissPlace,
  onViewPlace,
  cardNotice,
  onDismissCard,
  onViewCard,
  plotNotice,
  onDismissPlot,
  onViewPlot,
  summaryNotice,
  onDismissSummary,
  onViewSummary,
  storageError,
  onExport,
  error,
  onDismissError,
  canRetry,
  onRetry,
  canEditResend = false,
  onEditResend,
  isStreaming,
}) => (
  <div className="space-y-1.5 px-3 pb-2 empty:hidden">
    {castNotice && (
      <Alert
        tone="success"
        icon={<Sparkles className="mt-px h-3.5 w-3.5 shrink-0" />}
        action={
          <div className="flex items-center gap-1">
            <Button size="xs" variant="success" onClick={onViewCast}>
              查看
            </Button>
            <IconButton label="关闭提示" onClick={onDismissCast} variant="success">
              <X className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        }
      >
        新人物登场：{castNotice} —— 已自动加入角色列表
      </Alert>
    )}

    {placeNotice && (
      <Alert
        tone="info"
        icon={<BookOpen className="mt-px h-3.5 w-3.5 shrink-0" />}
        action={
          <div className="flex items-center gap-1">
            <Button size="xs" variant="info" onClick={onViewPlace}>
              查看
            </Button>
            <IconButton label="关闭提示" onClick={onDismissPlace} variant="info">
              <X className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        }
      >
        新地点：{placeNotice} —— 已记入世界书
      </Alert>
    )}

    {cardNotice && (
      <Alert
        tone="info"
        icon={<Sparkles className="mt-px h-3.5 w-3.5 shrink-0" />}
        action={
          <div className="flex items-center gap-1">
            <Button size="xs" variant="info" onClick={onViewCard}>
              查看
            </Button>
            <IconButton label="关闭提示" onClick={onDismissCard} variant="info">
              <X className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        }
      >
        {cardNotice}
      </Alert>
    )}

    {plotNotice && (
      <Alert
        tone="success"
        icon={<Route className="mt-px h-3.5 w-3.5 shrink-0" />}
        action={
          <div className="flex items-center gap-1">
            <Button size="xs" variant="success" onClick={onViewPlot}>
              查看
            </Button>
            <IconButton label="关闭提示" onClick={onDismissPlot} variant="success">
              <X className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        }
      >
        {plotNotice}
      </Alert>
    )}

    {summaryNotice && (
      <Alert
        tone="info"
        icon={<ScrollText className="mt-px h-3.5 w-3.5 shrink-0" />}
        action={
          <div className="flex items-center gap-1">
            <Button size="xs" variant="info" onClick={onViewSummary}>
              查看
            </Button>
            <IconButton label="关闭提示" onClick={onDismissSummary} variant="info">
              <X className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        }
      >
        {summaryNotice}
      </Alert>
    )}

    {storageError && (
      <Alert
        tone="warn"
        title="本地存储写不进去"
        action={
          <Button size="xs" variant="warn" onClick={onExport}>
            去导出
          </Button>
        }
      >
        {storageError}
      </Alert>
    )}

    {error && (
      <Alert
        tone="danger"
        title={error.title}
        icon={false}
        action={
          <IconButton label="关闭错误提示" onClick={onDismissError} variant="danger">
            <X className="h-3.5 w-3.5" />
          </IconButton>
        }
      >
        <div className="space-y-1.5">
          <p className="leading-relaxed">{error.hint}</p>
          {(canRetry || canEditResend) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {canRetry && (
                <Button
                  size="xs"
                  variant="danger"
                  icon={<RefreshCw className="h-3 w-3" />}
                  onClick={onRetry}
                  disabled={isStreaming}
                >
                  重试
                </Button>
              )}
              {canEditResend && onEditResend && (
                <Button
                  size="xs"
                  onClick={onEditResend}
                  disabled={isStreaming}
                  title="把刚才发送的文字放回输入框修改后重发"
                >
                  编辑重发
                </Button>
              )}
            </div>
          )}
        </div>
      </Alert>
    )}
  </div>
);
