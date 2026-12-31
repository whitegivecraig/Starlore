import React, { useState } from 'react';
import {
  BookOpen,
  ChevronRight,
  Copy,
  ExternalLink,
  EyeOff,
  Layers,
  RefreshCw,
  Route,
  ScrollText,
  Sparkles,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import type { Character } from '../../types/index.ts';
import { shouldOfferConnectionCheck } from '../../utils/connectionError.ts';
import { isLocalBaseUrl } from '../../utils/llmClient.ts';
import { AvatarInline } from '../Avatar.tsx';
import { Alert, Button, IconButton, cn } from '../ui/index.ts';
import type { SidecarHintReason } from '../../utils/sidecarHint.ts';
import type { SettingsTab } from './types.ts';
import { useAppConfig, useAppSessionMeta } from '../../store/useAppStore.ts';
import {
  buildDiagnosticsText,
  buildFeedbackMarkdown,
  buildIssueTitle,
  buildIssueUrl,
  isOnline,
} from '../../utils/feedback.ts';
import { copyText } from '../../utils/clipboard.ts';

/* ── 顶部提示条 ─────────────────────────────────────────── */

/** 演示模式 / 本地服务没连上：点一下直达接口连接并展开快速接入向导 */
export const DemoBanner: React.FC<{
  baseUrl: string;
  onOpenSettings: (tab: SettingsTab, anchor?: string, opts?: { openWizard?: boolean }) => void;
}> = ({ baseUrl, onOpenSettings }) => (
  <button
    type="button"
    onClick={() => onOpenSettings('api', 'api-connection', { openWizard: true })}
    className="relative z-10 flex shrink-0 items-center justify-center gap-2 border-b border-warn-line/40 bg-warn-soft/40 px-3 py-1 text-[11px] text-warn-fg/90 transition-colors hover:bg-warn-soft/70 cursor-pointer"
  >
    <Sparkles className="h-3 w-3 shrink-0 opacity-80" />
    <span className="truncate">
      {isLocalBaseUrl(baseUrl)
        ? `还没连上本地服务（${baseUrl.replace(/^https?:\/\//, '')}）：启动后自动识别模型`
        : '当前为离线演示模式，可先体验界面'}
    </span>
    <span className="inline-flex shrink-0 items-center gap-0.5 font-medium underline underline-offset-2">
      {isLocalBaseUrl(baseUrl) ? '检查连接' : '30 秒接入'}
      <ChevronRight className="h-3 w-3" />
    </span>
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
}> = ({ personaName, isolatedNames, isolatedCount, onSwitchToMulti }) => {
  // 没有隔离内容时不占一条横幅，避免空闲态堆叠
  if (isolatedCount <= 0) return null;
  return (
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
};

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
}) => {
  // 没有被裁掉的上下文时不提示，减少空闲态噪音
  if (omittedCount <= 0) return null;
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-b border-line bg-raised/50 px-3 py-1 text-[11px] text-fg-subtle">
      <span className="h-1 w-1 shrink-0 rounded-full bg-fg-subtle" />
      模型只看最近 {Math.max(2, contextWindow || 20)} 条消息，更早的 {omittedCount}{' '}
      条已省略（可在「设置 → 模型与引擎 → 接口与模型」里调大上下文窗口）
    </div>
  );
};

/** 边打字边预览会激活哪些世界书条目，以及记忆接力可解释入口 */
export const LiveWorldbookStrip: React.FC<{
  titles: string[];
  omittedCount?: number;
  onOpenInspector?: () => void;
  fullWidth?: boolean; // 与输入区对齐：默认居中 max-w-4xl，全宽模式跟随输入区铺满
}> = ({ titles, omittedCount = 0, onOpenInspector, fullWidth = false }) => {
  // 输入区上方只留一个「已激活世界书 · N」折叠入口，点开才展开条目，不再把上方撑成一排标签
  const [expanded, setExpanded] = useState(false);
  if (titles.length === 0 && omittedCount <= 0) return null;
  return (
    <div className={cn('relative z-10 mx-auto flex w-full flex-wrap items-center gap-1.5 px-3 pb-1.5', fullWidth ? 'max-w-none' : 'max-w-[var(--reading-column-max,68rem)]')}>
      {titles.length > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          title={titles.join('、')}
          className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-warn-line/70 bg-warn-soft/60 px-2 text-[11px] leading-none text-warn-fg transition-colors hover:bg-warn-soft"
        >
          <BookOpen className="h-3 w-3" />
          已激活世界书 · {titles.length}
          <ChevronRight className={cn('h-3 w-3 transition-transform', expanded && 'rotate-90')} />
        </button>
      )}
      {expanded &&
        titles.map((title) => (
          <span
            key={title}
            className="shrink-0 rounded-full border border-warn-line/70 bg-warn-soft/60 px-2 py-0.5 text-[11px] text-warn-fg"
          >
            {title}
          </span>
        ))}
      {omittedCount > 0 && onOpenInspector && (
        <button
          type="button"
          onClick={onOpenInspector}
          title="查看本轮上下文透视与被摘要/RAG 接力的历史片段"
          className="ml-auto flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-info-line bg-info-soft px-2 py-0.5 text-[11px] text-info-fg transition-colors hover:brightness-110"
        >
          <Layers className="h-3 w-3" />
          记忆接力 +{omittedCount}
        </button>
      )}
    </div>
  );
};

/* ── 输入区上方的动态提示 ───────────────────────────────── */

/**
 * 请求报错时的自救入口：一键去 GitHub 提 Issue（标题带版本与平台），
 * 或复制脱敏环境信息（不含 API Key、接口地址与聊天内容）。
 */
const ErrorFeedbackActions: React.FC<{ errorTitle: string }> = ({ errorTitle }) => {
  // 只读接口配置与会话元信息（阶段模式 / 存档数）：流式正文刷帧不会让横幅重渲
  const { apiConfig } = useAppConfig();
  const { sessions, activeSessionId } = useAppSessionMeta();
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');
  const online = isOnline();

  const diagnostics = () =>
    buildDiagnosticsText({
      apiConfig,
      stageMode: sessions.find((s) => s.id === activeSessionId)?.stageMode,
      sessionCount: sessions.length,
    });

  const flash = (ok: boolean) => {
    setCopied(ok ? 'ok' : 'fail');
    window.setTimeout(() => setCopied('idle'), 2500);
  };

  const handleCopyDiagnostics = async () => {
    flash(await copyText(diagnostics()));
  };

  /** 有网直接开 Issue；没外网就复制完整模板，等能上网再贴 */
  const handleFeedback = async () => {
    const title = buildIssueTitle('bug', errorTitle);
    if (online) {
      window.open(buildIssueUrl({ kind: 'bug', title }), '_blank', 'noopener,noreferrer');
      return;
    }
    flash(
      await copyText(
        buildFeedbackMarkdown({ kind: 'bug', title, diagnostics: diagnostics(), detail: errorTitle })
      )
    );
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button
        size="xs"
        icon={<ExternalLink className="h-3 w-3" />}
        title={
          online
            ? '打开 GitHub Issue，标题自动带上当前版本号与平台'
            : '当前没有外网：点击复制完整反馈模板，等能上网时再贴进 Issue'
        }
        onClick={() => void handleFeedback()}
      >
        {online ? '反馈问题' : copied === 'ok' ? '已复制模板' : '复制反馈模板'}
      </Button>
      <Button
        size="xs"
        icon={<Copy className="h-3 w-3" />}
        title="复制版本、平台、协议、模型名与开关状态（不含 API Key、接口地址与聊天内容）"
        onClick={() => void handleCopyDiagnostics()}
      >
        {copied === 'ok' ? '已复制' : copied === 'fail' ? '复制失败' : '复制环境信息'}
      </Button>
    </div>
  );
};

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
  /** 长剧情旁路模型推荐提示 */
  sidecarHint?: SidecarHintReason | null;
  onDismissSidecarHint?: () => void;
  onConfigureSidecar?: () => void;
  storageError: string | null;
  onExport: () => void;
  error: { title: string; hint: string } | null;
  onDismissError: () => void;
  canRetry: boolean;
  onRetry: () => void;
  canEditResend?: boolean;
  onEditResend?: () => void;
  /** 连接类报错的一键自救：直达「接口与模型 → 接口连接」并自动跑一次真对话探测 */
  onCheckConnection?: () => void;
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
  sidecarHint = null,
  onDismissSidecarHint,
  onConfigureSidecar,
  storageError,
  onExport,
  error,
  onDismissError,
  canRetry,
  onRetry,
  canEditResend = false,
  onEditResend,
  onCheckConnection,
  isStreaming,
}) => {
  const [expandedNotices, setExpandedNotices] = useState(false);
  // 动态提示最多同时露 3 条，其余收进「展开其余提示」，避免输入区上方堆满横幅；
  // 存储写满 / 请求报错属于关键提示，始终完整可见。
  const infoNotices: React.ReactNode[] = [];
  if (castNotice) {
    infoNotices.push(
      <Alert
        key="cast"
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
    );
  }

  if (placeNotice) {
    infoNotices.push(
      <Alert
        key="place"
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
    );
  }

  if (cardNotice) {
    infoNotices.push(
      <Alert
        key="card"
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
    );
  }

  if (plotNotice) {
    infoNotices.push(
      <Alert
        key="plot"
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
    );
  }

  if (summaryNotice) {
    infoNotices.push(
      <Alert
        key="summary"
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
    );
  }

  if (sidecarHint && onConfigureSidecar && onDismissSidecarHint) {
    infoNotices.push(
      <Alert
        key="sidecar"
        tone="info"
        icon={<Sparkles className="mt-px h-3.5 w-3.5 shrink-0" />}
        action={
          <div className="flex items-center gap-1">
            <Button size="xs" variant="info" onClick={onConfigureSidecar}>
              去配置
            </Button>
            <IconButton label="关闭提示" onClick={onDismissSidecarHint} variant="info">
              <X className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        }
      >
        {sidecarHint === 'auto-summary'
          ? '长剧情已开启自动摘要，绑定一个免费/本地小模型专门处理摘要和记忆整理，可明显降低主模型消耗。'
          : '对话已超 30 轮，绑定一个免费/本地小模型作「旁路模型」并配合自动摘要与记忆整理，可明显降低主模型消耗。'}
      </Alert>
    );
  }

  const visibleInfoNotices = expandedNotices ? infoNotices : infoNotices.slice(0, 3);
  const hiddenNoticeCount = Math.max(0, infoNotices.length - visibleInfoNotices.length);

  return (
    <div className="relative z-10 space-y-1.5 px-3 pb-2 empty:hidden">
      {visibleInfoNotices}
      {hiddenNoticeCount > 0 && (
        <button
          type="button"
          onClick={() => setExpandedNotices((v) => !v)}
          className="text-[11px] text-fg-subtle transition-colors hover:text-fg cursor-pointer"
        >
          {expandedNotices ? '收起提示' : `展开其余 ${hiddenNoticeCount} 条提示`}
        </button>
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
          {(canRetry || canEditResend || (onCheckConnection && shouldOfferConnectionCheck(error.title))) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {onCheckConnection && shouldOfferConnectionCheck(error.title) && (
                <Button size="xs" variant="danger" icon={<Wifi className="h-3 w-3" />} onClick={onCheckConnection}>
                  检查接口连接
                </Button>
              )}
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
          <ErrorFeedbackActions errorTitle={error.title} />
        </div>
      </Alert>
    )}
    </div>
  );
};
