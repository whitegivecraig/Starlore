import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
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
  RefreshCw,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { ChatMessage, MessageImage } from '../../types/index.ts';
import { MessageContent } from '../MessageContent.tsx';
import { MessageImageCard } from '../MessageImage.tsx';
import { Badge, Button, IconButton, Textarea } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';

export type BubbleVariant = 'user' | 'other-user' | 'directive' | 'ai' | 'cast';

interface MessageItemProps {
  msg: ChatMessage;
  displayContent: string;
  variant: BubbleVariant;
  speakerLabel: string;
  isolated?: boolean;
  isOpening?: boolean;
  /** 流式占位（内容还是「...」） */
  isPending?: boolean;
  /** 本条消息正在流式输出中 */
  streaming?: boolean;
  thinkingChars?: number;
  /** 首字已等待的秒数（由生成流程维护，等待上限可调后用来提示用户） */
  waitSeconds?: number;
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
  onSwitchSwipe: (messageId: string, delta: number) => void;
  onBranch: (messageId: string) => void;
  onDelete: (messageId: string) => void;
  /** 切换本条消息的知情范围：私密 ↔ 全场公开 */
  onToggleVisibility?: (msg: ChatMessage) => void;
  onOpenApiSettings?: () => void;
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
  speakerLabel,
  isolated,
  isPending,
  streaming = false,
  thinkingChars = 0,
  waitSeconds = 0,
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
  onSwitchSwipe,
  onBranch,
  onDelete,
  onToggleVisibility,
  onOpenApiSettings,
}) => {
  const isUser = msg.role === 'user';
  const hasImage = !isUser && !!msg.image;
  const visibleTo = msg.visibleToCharacterIds ?? [];
  const isPrivate = visibleTo.length > 0;
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!confirmDelete) return;
    const t = window.setTimeout(() => setConfirmDelete(false), 3000);
    return () => window.clearTimeout(t);
  }, [confirmDelete]);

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
        {variant === 'cast' && <Badge tone="cast">AI 扮演</Badge>}
        {variant === 'directive' && <Badge tone="success">旁白指令</Badge>}
        {isPrivate && onToggleVisibility && (
          <button
            type="button"
            onClick={() => onToggleVisibility(msg)}
            title="这条消息仅部分角色知情，点击改为全场公开"
            aria-label={`私密消息，仅 ${visibleTo.length} 个角色知情，点击改为全场公开`}
            className="cursor-pointer transition-opacity hover:opacity-80"
          >
            <Badge tone="cast">私密 · 仅 {visibleTo.length} 人可见</Badge>
          </button>
        )}
        {isolated && <Badge tone="neutral">已隔离</Badge>}
        <span className="text-[10px] text-fg-subtle tabular-nums">{formatTime(msg.timestamp)}</span>
      </div>

      {/* 气泡 */}
      <div className={cn('bubble', VARIANT_CLASS[variant], hasImage && 'p-2')}>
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
              <span className="hidden text-[10px] opacity-60 sm:inline">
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
          <span className="inline-flex items-center gap-1.5 text-sm text-fg-muted">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
            {thinkingChars > 0
              ? `思考中…（已 ${thinkingChars} 字）`
              : waitSeconds >= 8
                ? `正在处理…（已等 ${waitSeconds} 秒，可在设置里放宽等待上限）`
                : '正在处理…'}
          </span>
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

      {/* 被长度上限截断：就地续写 */}
      {truncated && (
        <div className="mt-1 flex items-center gap-2 px-1">
          <span className="text-[10px] text-warn-fg">回复被长度上限截断</span>
          <Button
            size="xs"
            variant="warn"
            icon={<ArrowRight className="h-3 w-3" />}
            onClick={() => onContinue(msg.id)}
            title="从断点接着写，不重复已写内容"
          >
            继续写
          </Button>
        </div>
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
          <span className="text-[10px] text-success-fg">新登场</span>
          {msg.castNames.map((n) => (
            <Badge key={n} tone="success">
              {n}
            </Badge>
          ))}
        </div>
      )}

      {/* 操作条：触屏常显，桌面悬停/聚焦时出现 */}
      {!isEditing && (
        <div
          className={cn(
            'mt-1 flex items-center gap-0.5 px-1 transition-opacity',
            'opacity-80 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100'
          )}
        >
          {!isUser && swipeCount > 1 && (
            <div className="mr-1 flex items-center gap-0.5 rounded-lg bg-hover px-1 py-0.5 text-[11px] text-fg-muted">
              <IconButton
                size="icon-sm"
                label="上一版本"
                onClick={() => onSwitchSwipe(msg.id, -1)}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </IconButton>
              <span className="px-1 tabular-nums">
                {swipeIndex + 1}/{swipeCount}
              </span>
              <IconButton
                size="icon-sm"
                label="下一版本"
                onClick={() => onSwitchSwipe(msg.id, 1)}
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </IconButton>
            </div>
          )}

          {!isUser && canRegenerate && (
            <IconButton
              size="icon-sm"
              label="重新生成回复"
              onClick={() => onRegenerate(msg.id)}
              disabled={actionsDisabled}
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </IconButton>
          )}

          {!isUser && !isPending && (
            <>
              <IconButton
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
              <IconButton
                size="icon-sm"
                label="为这段剧情配图"
                onClick={() => onOpenImageStudio(msg, displayContent)}
              >
                <ImagePlus className="h-3.5 w-3.5" />
              </IconButton>
            </>
          )}

          {onToggleVisibility && (
            <IconButton
              size="icon-sm"
              label={isPrivate ? '改为全场公开' : '仅对在场角色可见'}
              onClick={() => onToggleVisibility(msg)}
              className={isPrivate ? 'text-cast-fg' : undefined}
            >
              {isPrivate ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </IconButton>
          )}

          <IconButton size="icon-sm" label="编辑消息" onClick={() => onStartEdit(msg, displayContent)}>
            <Edit3 className="h-3.5 w-3.5" />
          </IconButton>

          <IconButton size="icon-sm" label="复制" onClick={() => onCopy(msg.id, displayContent)}>
            {copied ? (
              <Check className="h-3.5 w-3.5 text-success" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </IconButton>

          <IconButton
            size="icon-sm"
            label="从此处分叉新剧情线"
            onClick={() => onBranch(msg.id)}
            className="px-1.5"
          >
            <GitBranch className="h-3.5 w-3.5" />
          </IconButton>

          {canDelete && (
            <span className="ml-1.5">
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
                <IconButton
                  size="icon-sm"
                  label="删除消息"
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </IconButton>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
