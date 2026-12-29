import React, { Suspense, useState } from 'react';
import {
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  GitBranch,
  ImagePlus,
  Loader2,
  MessageSquarePlus,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { ChatMessage, MessageImage } from '../../types/index.ts';
import type { MessageActionId } from '../../utils/messageActionBar.ts';
import { MessageContent } from '../MessageContent.tsx';
import { MessageImageCard } from '../MessageImage.tsx';
import { Badge, Button, IconButton, Textarea } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';
import { MessageMoreMenu } from './MessageMoreMenu.tsx';
import { useMessageMoreMenu } from './useMessageMoreMenu.ts';
import { StreamPendingBody, StoppedNotice } from './StreamLazy.tsx';
import { VarDiffChips } from './VarDiffChips.tsx';
import type { VarDiffItem } from '../../utils/varDiff.ts';
import { lazyWithRetry } from '../ui/lazyRetry.ts';

const VisibilityPicker = lazyWithRetry(() =>
  import('./VisibilityPicker.tsx').then((m) => ({ default: m.VisibilityPicker }))
);

export type BubbleVariant = 'user' | 'other-user' | 'directive' | 'ai' | 'cast';

interface MessageItemProps {
  msg: ChatMessage;
  displayContent: string;
  variant: BubbleVariant;
  /** 当前存档内检索：命中的关键词；留空不高亮 */
  highlightQuery?: string;
  /** 本条消息是否为检索跳转目标（命中标记加粗一档） */
  highlightActive?: boolean;
  speakerLabel: string;
  isolated?: boolean;
  isOpening?: boolean; isLastAi?: boolean;
  /** 流式占位（内容还是「...」） */
  isPending?: boolean;
  /** 本条消息正在流式输出中 */
  streaming?: boolean;
  thinkingChars?: number;
  /** 首字已等秒数 / 是否本地推理服务 / 首字上限（秒，0=不限）：等待期文案用 */
  waitSeconds?: number;
  isLocalBaseUrl?: boolean;
  firstTokenTimeoutSec?: number;
  /** 本轮被用户手动停止：气泡下方给出「继续写 / 重新生成」下一步 */
  stopped?: boolean;
  canRegenerate?: boolean;
  canDelete?: boolean;
  swipeIndex?: number;
  swipeCount?: number;
  /** 被 max_tokens 截断 */
  truncated?: boolean;
  actionsDisabled?: boolean;
  // 编辑
  isEditing: boolean;
  editingText: string;
  onEditingTextChange: (value: string) => void;
  onStartEdit: (msg: ChatMessage, content: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  // 动作
  copied: boolean;
  onCopy: (id: string, text: string) => void;
  speakState: 'idle' | 'loading' | 'speaking';
  onSpeak: (msg: ChatMessage, text: string) => void;
  onOpenImageStudio: (msg: ChatMessage, content: string) => void;
  onOpenLightbox: (image: MessageImage) => void;
  onRegenerate: (messageId: string) => void;
  onContinue: (messageId: string) => void;
  /** 让 AI 给几条玩家视角的接话候选（填入输入框，不直接发送） */
  onSuggestReplies: () => void;
  /** 用户自定义后的操作条顺序（已过滤掉隐藏项） */
  actionOrder: MessageActionId[];
  onSwitchSwipe: (messageId: string, delta: number) => void;
  onBranch: (messageId: string) => void;
  onDelete: (messageId: string) => void;
  /** 切换本条消息的知情范围：私密 ↔ 全场公开 */
  onToggleVisibility?: (msg: ChatMessage) => void;
  /** 战争迷雾：可勾选的知情角色；不传时保持原来的「私密 ↔ 公开」一键切换 */
  visibilityCandidates?: Array<{ id: string; name: string }>;
  /** 直接写入本条消息的知情角色；undefined = 全场公开 */
  onSetVisibility?: (msg: ChatMessage, ids: string[] | undefined) => void;
  onOpenApiSettings?: () => void;
  /** 「去放宽等待上限」：直达 设置 → 模型与引擎 → 接口与模型 → 常用生成与上下文预算 */
  onOpenTimeoutSettings?: () => void;
  varDiffs?: readonly VarDiffItem[];
  onOpenArchive?: () => void;
}

const VARIANT_CLASS: Record<BubbleVariant, string> = {
  user: 'bubble-user',
  'other-user': 'bubble-other',
  directive: 'bubble-directive',
  ai: 'bubble-ai',
  cast: 'bubble-cast',
};

const formatTime = (ts: number) =>
  new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** 一条消息：说话人标签 + 气泡 + 下方操作条 */
export const MessageItem: React.FC<MessageItemProps> = React.memo(({
  msg,
  displayContent,
  variant,
  highlightQuery,
  highlightActive = false,
  speakerLabel,
  isolated,
  isOpening = false, isLastAi = false,
  isPending,
  streaming = false,
  thinkingChars = 0,
  waitSeconds = 0, isLocalBaseUrl = false, firstTokenTimeoutSec, stopped = false,
  canRegenerate,
  canDelete,
  swipeIndex = 0,
  swipeCount = 1,
  truncated,
  actionsDisabled,
  isEditing,
  editingText,
  onEditingTextChange,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  copied,
  onCopy,
  speakState,
  onSpeak,
  onOpenImageStudio,
  onOpenLightbox,
  onRegenerate,
  onContinue,
  onSuggestReplies,
  actionOrder,
  onSwitchSwipe,
  onBranch,
  onDelete,
  onToggleVisibility,
  visibilityCandidates,
  onSetVisibility,
  onOpenApiSettings, onOpenTimeoutSettings, varDiffs, onOpenArchive,
}) => {
  const isUser = msg.role === 'user';
  const hasImage = !isUser && !!msg.image;
  const visibleTo = msg.visibleToCharacterIds ?? [];
  const isPrivate = visibleTo.length > 0;
  /** 知情范围勾选面板：开着时把公开消息显示成「全员勾选」 */
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draftVisibility, setDraftVisibility] = useState<string[]>([]);

  const candidates = visibilityCandidates ?? [];
  const canPick = candidates.length > 0 && !!onSetVisibility;

  const openPicker = () => {
    if (!canPick) {
      onToggleVisibility?.(msg);
      return;
    }
    setDraftVisibility(isPrivate ? [...visibleTo] : candidates.map((c) => c.id));
    setPickerOpen((prev) => !prev);
  };

  const savePicker = () => {
    if (!onSetVisibility) return;
    // 全员或一个都没勾 = 全场公开（不写冗余白名单）
    const next =
      draftVisibility.length === 0 || draftVisibility.length === candidates.length
        ? undefined
        : draftVisibility;
    onSetVisibility(msg, next);
    setPickerOpen(false);
  };

  const {
    confirmDelete, setConfirmDelete, moreOpen, setMoreOpen,
    primaryActions, overflowActions, handleMenuAction, gestureHandlers, compact, menuVariant,
  } = useMessageMoreMenu({
    actionOrder, isUser, isPending, isEditing, swipeCount, canRegenerate, canDelete,
    canVisibility: !!onToggleVisibility || canPick,
    onDelete: () => onDelete(msg.id),
    onRunAction: (id) => {
      if (id === 'regenerate') onRegenerate(msg.id);
      else if (id === 'continue') onContinue(msg.id);
      else if (id === 'replySuggest') onSuggestReplies();
      else if (id === 'speak') onSpeak(msg, displayContent);
      else if (id === 'image') onOpenImageStudio(msg, displayContent);
      else if (id === 'visibility') openPicker();
      else if (id === 'edit') onStartEdit(msg, displayContent);
      else if (id === 'copy') onCopy(msg.id, displayContent);
      else if (id === 'branch') onBranch(msg.id);
    },
  });

  /**
   * 操作条按钮按用户偏好（显隐 + 顺序）渲染。
   * 返回 null 表示这条消息不适用该操作（例如主角发言没有「重新生成」）。
   */
  const renderAction = (id: MessageActionId): React.ReactNode => {
    switch (id) {
      case 'swipe':
        if (isUser || swipeCount <= 1) return null;
        return (
          <div
            key="swipe"
            className="mr-1 flex items-center gap-0.5 rounded-lg bg-hover px-1 py-0.5 text-[11px] text-fg-muted"
          >
            <IconButton size="icon-sm" label="上一版本" onClick={() => onSwitchSwipe(msg.id, -1)}>
              <ChevronLeft className="h-3.5 w-3.5" />
            </IconButton>
            <span className="px-1 tabular-nums">
              {swipeIndex + 1}/{swipeCount}
            </span>
            <IconButton size="icon-sm" label="下一版本" onClick={() => onSwitchSwipe(msg.id, 1)}>
              <ChevronRight className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        );
      case 'regenerate':
        if (isUser || !canRegenerate) return null;
        return (
          <IconButton
            key="regenerate"
            size="icon-sm"
            label="重新生成回复"
            onClick={() => onRegenerate(msg.id)}
            disabled={actionsDisabled}
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </IconButton>
        );
      case 'continue':
        if (isUser || isPending) return null;
        return (
          <IconButton
            key="continue"
            size="icon-sm"
            label="继续写下去"
            onClick={() => onContinue(msg.id)}
            disabled={actionsDisabled}
          >
            <Play className="h-3.5 w-3.5" />
          </IconButton>
        );
      case 'replySuggest':
        if (isUser || isPending) return null;
        return (
          <IconButton
            key="replySuggest"
            size="icon-sm"
            label="帮我想几条接话"
            onClick={onSuggestReplies}
            disabled={actionsDisabled}
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
          </IconButton>
        );
      case 'speak':
        if (isUser || isPending) return null;
        return (
          <IconButton
            key="speak"
            size="icon-sm"
            label={speakState === 'speaking' ? '停止朗读' : '朗读这段回复'}
            onClick={() => onSpeak(msg, displayContent)}
            className={speakState === 'speaking' ? 'text-info' : undefined}
          >
            {speakState === 'loading' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : speakState === 'speaking' ? (
              <Square className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" />
            )}
          </IconButton>
        );
      case 'image':
        if (isUser || isPending) return null;
        return (
          <IconButton
            key="image"
            size="icon-sm"
            label="为这段剧情配图"
            onClick={() => onOpenImageStudio(msg, displayContent)}
          >
            <ImagePlus className="h-3.5 w-3.5" />
          </IconButton>
        );
      case 'visibility':
        if (!onToggleVisibility && !canPick) return null;
        return (
          <IconButton
            key="visibility"
            size="icon-sm"
            label={isPrivate ? '调整知情角色' : '仅对在场角色可见'}
            onClick={openPicker}
            className={isPrivate ? 'text-cast-fg' : undefined}
          >
            {isPrivate ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </IconButton>
        );
      case 'edit':
        return (
          <IconButton
            key="edit"
            size="icon-sm"
            label="编辑消息"
            onClick={() => onStartEdit(msg, displayContent)}
          >
            <Edit3 className="h-3.5 w-3.5" />
          </IconButton>
        );
      case 'copy':
        return (
          <IconButton key="copy" size="icon-sm" label="复制" onClick={() => onCopy(msg.id, displayContent)}>
            {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
          </IconButton>
        );
      case 'branch':
        return (
          <IconButton
            key="branch"
            size="icon-sm"
            label="从此处分叉新剧情线"
            onClick={() => onBranch(msg.id)}
            className="px-1.5"
          >
            <GitBranch className="h-3.5 w-3.5" />
          </IconButton>
        );
      case 'delete':
        if (!canDelete) return null;
        return (
          <span key="delete" className="ml-1.5">
            {confirmDelete ? (
              <Button
                size="xs"
                variant="danger"
                onClick={() => {
                  setConfirmDelete(false);
                  onDelete(msg.id);
                }}
              >
                确认删除
              </Button>
            ) : (
              <IconButton size="icon-sm" label="删除消息" onClick={() => setConfirmDelete(true)}>
                <Trash2 className="h-3.5 w-3.5" />
              </IconButton>
            )}
          </span>
        );
      default:
        return null;
    }
  };

  return (
    <div
      data-msg-id={msg.id}
      className={cn(
        'starlore-msg-item group flex flex-col animate-msg-in',
        isUser ? 'items-end' : 'items-start',
        isolated && 'opacity-45 transition-opacity hover:opacity-85'
      )}
    >
      {/* 说话人 */}
      <div className="mb-1 flex items-center gap-1.5 px-1">
        <span className="text-[11px] font-medium text-fg-muted">{speakerLabel}</span>
        {isOpening && <Badge tone="neutral">开场白</Badge>}
        {variant === 'cast' && <Badge tone="cast">AI 扮演</Badge>}
        {variant === 'directive' && <Badge tone="success">旁白指令</Badge>}
        {isPrivate && (onToggleVisibility || canPick) && (
          <button
            type="button"
            onClick={openPicker}
            title={
              canPick ? '点击调整这条消息的知情角色' : '这条消息仅部分角色知情，点击改为全场公开'
            }
            aria-label={`私密消息，仅 ${visibleTo.length} 个角色知情，点击调整知情范围`}
            className="cursor-pointer transition-opacity hover:opacity-80"
          >
            <Badge tone="cast">私密 · 仅 {visibleTo.length} 人可见</Badge>
          </button>
        )}
        {isolated && <Badge tone="neutral">已隔离</Badge>}
        <span className="text-[11px] text-fg-subtle tabular-nums">{formatTime(msg.timestamp)}</span>
      </div>

      {/* 气泡 */}
      <div className={cn('bubble', VARIANT_CLASS[variant], hasImage && 'p-2')} {...gestureHandlers}>
        {isEditing ? (
          <div className="min-w-[240px] space-y-2">
            <Textarea
              value={editingText}
              onChange={(e) => onEditingTextChange(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  onSaveEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCancelEdit();
                }
              }}
              rows={4}
              autoFocus
              className="bg-black/25"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="hidden text-[11px] opacity-60 sm:inline">
                Ctrl+Enter 保存 · Esc 取消
              </span>
              <div className="ml-auto flex gap-2">
                <Button size="xs" icon={<X className="h-3.5 w-3.5" />} onClick={onCancelEdit}>
                  取消
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  icon={<Check className="h-3.5 w-3.5" />}
                  onClick={onSaveEdit}
                >
                  保存
                </Button>
              </div>
            </div>
          </div>
        ) : isPending ? (
          <StreamPendingBody thinkingChars={thinkingChars} waitSeconds={waitSeconds}
            isLocalBaseUrl={isLocalBaseUrl} firstTokenTimeoutSec={firstTokenTimeoutSec}
            onOpenTimeoutSettings={onOpenTimeoutSettings} />
        ) : (
          <>
            {hasImage && msg.image && (
              <div className="mb-2">
                <MessageImageCard image={msg.image} onOpen={() => onOpenLightbox(msg.image!)} />
              </div>
            )}
            <div className={hasImage ? 'px-1.5 pb-0.5' : undefined}>
              <MessageContent
                content={displayContent}
                tone={variant === 'ai' || variant === 'cast' ? 'surface' : 'accent'}
                streaming={streaming}
                highlightQuery={highlightQuery}
                highlightActive={highlightActive}
                showFooterSlot={isLastAi}
              />
            </div>
          </>
        )}
      </div>

      {/* 导演 2.0：私密内心独白，默认折叠，不与正文抢注意力 */}
      {!isUser && !isPending && msg.innerThought && (
        <details className="mt-1 w-full px-1 text-[11px]">
          <summary className="inline-flex cursor-pointer select-none items-center gap-1 text-fg-subtle transition-colors hover:text-fg-muted">
            <Brain className="h-3 w-3" />
            内心独白
          </summary>
          <p className="mt-1 whitespace-pre-wrap rounded-[var(--radius-control)] border border-line/60 bg-inset/70 px-2.5 py-1.5 italic leading-relaxed text-fg-muted">
            {msg.innerThought}
          </p>
        </details>
      )}

      {truncated && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5 px-1 text-[11px] text-warn-fg">
          <span>回复被长度上限截断</span>
          <button type="button" onClick={() => onContinue(msg.id)} disabled={actionsDisabled}
            className="rounded-lg border border-warn-line bg-warn-soft px-2 py-0.5 font-medium text-warn-fg transition hover:brightness-110 disabled:cursor-default disabled:opacity-45 cursor-pointer">
            继续写下去
          </button>
        </div>
      )}
      {stopped && !isUser && !isPending && (
        <StoppedNotice disabled={actionsDisabled} canContinue={actionOrder.includes('continue')}
          canRegenerate={!!canRegenerate && actionOrder.includes('regenerate')}
          onContinue={() => onContinue(msg.id)} onRegenerate={() => onRegenerate(msg.id)} />
      )}

      {/* 离线演示模式生成的假回复：直接内联引导配置真实 API */}
      {!isUser && msg.isDemo && !isPending && onOpenApiSettings && (
        <div className="mt-1 px-1">
          <button
            type="button"
            onClick={onOpenApiSettings}
            className="inline-flex items-center gap-1 rounded-lg border border-warn-line bg-warn-soft px-2 py-0.5 text-[11px] text-warn-fg transition hover:brightness-110 cursor-pointer"
          >
            当前为离线演示回复 · 点此配置 API
          </button>
        </div>
      )}

      {/* 这条回复里新登场的人物 */}
      {!isUser && msg.castNames && msg.castNames.length > 0 && (
        <div className="mt-1 flex flex-wrap items-center gap-1 px-1">
          <span className="text-[11px] text-success-fg">新登场</span>
          {msg.castNames.map((n) => (
            <Badge key={n} tone="success">
              {n}
            </Badge>
          ))}
        </div>
      )}
      {!isUser && !isPending && varDiffs && varDiffs.length > 0 && (
        <VarDiffChips diffs={varDiffs} onOpenArchive={onOpenArchive} />
      )}

      {/* 操作条：主操作 + 更多菜单（触屏常显，桌面悬停/聚焦时出现） */}
      {!isEditing && (
        <div
          className={cn(
            `mt-1 flex ${compact ? 'flex-nowrap' : 'flex-wrap'} items-center gap-x-0.5 gap-y-1 px-1 transition-opacity`,
            moreOpen ? 'opacity-100' : 'opacity-80 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100'
          )}
        >
          {/* 顺序与显隐来自用户偏好（设置 → 模型与引擎 → 界面与正文 → 消息操作条） */}
          {primaryActions.map((id) => renderAction(id))}
          <MessageMoreMenu
            open={moreOpen}
            onToggle={() => setMoreOpen((v) => !v)}
            onClose={() => setMoreOpen(false)}
            items={overflowActions}
            copied={copied}
            speakState={speakState}
            isPrivate={isPrivate}
            confirmDelete={confirmDelete}
            actionsDisabled={actionsDisabled}
            onAction={handleMenuAction} variant={menuVariant}
          />
        </div>
      )}

      {/* 知情范围勾选：一个都不勾就是全场公开（按需加载） */}
      {pickerOpen && canPick && (
        <Suspense fallback={null}>
          <VisibilityPicker
            candidates={candidates}
            draft={draftVisibility}
            onChangeDraft={setDraftVisibility}
            onSave={savePicker}
            onClose={() => setPickerOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
});
