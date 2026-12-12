import React from 'react';
import { ArrowDown } from 'lucide-react';
import type { ChatMessage } from '../../types/index.ts';
import type { ChatMessageRange } from '../../utils/chatHistoryView.ts';
import type { MessageActionId } from '../../utils/messageActionBar.ts';
import { Button } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';
import { MessageItem, type BubbleVariant } from './MessageItem.tsx';
import type { useMessageActions } from './useMessageActions.ts';

/** 生成流程里与单条消息展示相关的状态子集 */
export interface MessageStreamState {
  isStreaming: boolean;
  thinkingChars: number;
  waitSeconds: number;
  finishReasons: Record<string, string>;
}

interface MessageListProps {
  scrollRef: React.RefObject<HTMLElement | null>;
  onScroll: () => void;
  messages: ChatMessage[];
  messageRange: ChatMessageRange;
  historyMode: 'recent' | 'anchor';
  /** 当前是否处于「展开过更早消息」的状态：显示收起入口 */
  showCollapse: boolean;
  onLoadEarlier: () => void;
  onCollapse: () => void;
  displayOf: (msg: ChatMessage) => string;
  variantOf: (msg: ChatMessage) => BubbleVariant;
  isIsolated: (msg: ChatMessage) => boolean;
  characterName: string;
  personaName: string;
  stream: MessageStreamState;
  editing: {
    id: string | null;
    text: string;
    onChange: (value: string) => void;
    onStart: (msg: ChatMessage, content: string) => void;
    onCancel: () => void;
    onSave: () => void;
  };
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
  speakingId: string | null;
  speechLoadingId: string | null;
  actions: ReturnType<typeof useMessageActions> & { onOpenApiSettings: () => void };
  /** 用户自定义后的操作条顺序（已过滤掉隐藏项） */
  actionOrder: MessageActionId[];
  visibilityCandidates: Array<{ id: string; name: string }>;
  showJumpToBottom: boolean;
  onReturnToLatest: () => void;
  copyHint: string | null;
  icebreakers: string[];
  onPickIcebreaker: (text: string) => void;
  showIcebreakers: boolean;
  /** 只有聊天一列时铺满整列宽度，不再限宽居中 */
  fullWidth?: boolean;
}

/** 消息滚动区：分页入口 + 逐条渲染 + 破冰建议 + 回到底部 / 复制提示浮层 */
export const MessageList: React.FC<MessageListProps> = ({
  scrollRef,
  onScroll,
  messages,
  messageRange,
  historyMode,
  showCollapse,
  onLoadEarlier,
  onCollapse,
  displayOf,
  variantOf,
  isIsolated,
  characterName,
  personaName,
  stream,
  editing,
  copiedId,
  onCopy,
  speakingId,
  speechLoadingId,
  actions,
  actionOrder,
  visibilityCandidates,
  showJumpToBottom,
  onReturnToLatest,
  copyHint,
  icebreakers,
  onPickIcebreaker,
  showIcebreakers,
  /** 只有聊天一列时铺满整列宽度，不再限宽居中 */
  fullWidth = false,
}) => {
  const total = messages.length;
  return (
    <>
      <main
        ref={scrollRef}
        onScroll={onScroll}
        aria-label="对话消息"
        className="flex-1 overflow-y-auto overscroll-y-contain px-3 py-4 sm:px-5"
        style={{ contain: 'layout paint', willChange: 'scroll-position' }}
      >
        <div
          className={cn(
            'mx-auto flex w-full flex-col space-y-4',
            fullWidth ? 'max-w-none' : 'max-w-4xl'
          )}
        >
          {(messageRange.start > 0 || historyMode === 'anchor') && (
            <div className="flex flex-wrap items-center justify-center gap-2 pb-1">
              {messageRange.start > 0 && (
                <Button size="xs" onClick={onLoadEarlier} title="展开更早的历史对话">
                  显示更早消息（还有 {messageRange.start} 条）
                </Button>
              )}
              {showCollapse && (
                <Button
                  size="xs"
                  onClick={onCollapse}
                  title="只保留最近 50 条渲染以保持长对话流畅"
                >
                  收起至最近 50 条
                </Button>
              )}
            </div>
          )}

          {messages.slice(messageRange.start, messageRange.end).map((msg, localIdx) => {
            const index = messageRange.start + localIdx;
            const isUser = msg.role === 'user';
            const isLast = index === total - 1;
            const isPending = !isUser && stream.isStreaming && msg.content === '...';
            const isStreamingThis = !isUser && stream.isStreaming && isLast && !isPending;
            const isEditing = editing.id === msg.id;
            const speakState =
              speechLoadingId === msg.id ? 'loading' : speakingId === msg.id ? 'speaking' : 'idle';

            return (
              <MessageItem
                key={msg.id}
                msg={msg}
                displayContent={displayOf(msg)}
                variant={variantOf(msg)}
                speakerLabel={
                  msg.kind === 'directive'
                    ? '剧情推进'
                    : isUser
                      ? msg.personaName || personaName
                      : msg.speakerName || characterName
                }
                isolated={isIsolated(msg)}
                isPending={isPending}
                streaming={isStreamingThis}
                thinkingChars={isPending ? stream.thinkingChars : 0}
                waitSeconds={isPending ? stream.waitSeconds : 0}
                canRegenerate={index > 0}
                canDelete={total > 1}
                swipeIndex={msg.swipeIndex ?? 0}
                swipeCount={msg.swipes?.length || 1}
                truncated={stream.finishReasons[msg.id] === 'length' && !stream.isStreaming}
                actionsDisabled={stream.isStreaming}
                isEditing={isEditing}
                editingText={isEditing ? editing.text : ''}
                onEditingTextChange={editing.onChange}
                onStartEdit={editing.onStart}
                onCancelEdit={editing.onCancel}
                onSaveEdit={editing.onSave}
                copied={copiedId === msg.id}
                onCopy={onCopy}
                speakState={speakState}
                onSpeak={actions.onSpeak}
                onOpenImageStudio={actions.onOpenImageStudio}
                onOpenLightbox={actions.onOpenLightbox}
                onRegenerate={actions.onRegenerate}
                onContinue={actions.onContinue}
                onSuggestReplies={actions.onSuggestReplies}
                actionOrder={actionOrder}
                onSwitchSwipe={actions.onSwitchSwipe}
                onBranch={actions.onBranch}
                onDelete={actions.onDelete}
                onToggleVisibility={actions.onToggleVisibility}
                visibilityCandidates={visibilityCandidates}
                onSetVisibility={actions.onSetVisibility}
                onOpenApiSettings={actions.onOpenApiSettings}
              />
            );
          })}

          {showIcebreakers &&
            messages[0]?.role === 'assistant' &&
            !stream.isStreaming && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 pl-1 text-[11px] text-fg-muted">
                <span className="text-fg-subtle">快速破冰：</span>
                {icebreakers.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => onPickIcebreaker(suggestion)}
                    title="点击填入输入框，可直接发送或修改"
                    className="rounded-full border border-line bg-surface/80 px-2.5 py-1 text-[11px] text-fg-muted transition-colors hover:border-accent-line hover:text-fg cursor-pointer"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
        </div>
      </main>

      {/* 翻历史时新内容不抢滚动，改由用户自己决定是否回到底部；定位旧消息时始终给出退出口 */}
      {(showJumpToBottom || historyMode === 'anchor') && (
        <Button
          onClick={onReturnToLatest}
          title="回到最新消息"
          className="absolute bottom-3 right-4 z-20 rounded-full shadow-pop backdrop-blur"
        >
          <ArrowDown className="h-3.5 w-3.5" />
          {historyMode === 'anchor' ? '回到最新消息' : '回到底部'}
        </Button>
      )}

      {copyHint && (
        <div
          role="status"
          className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-[var(--radius-control)] border border-line bg-raised px-3 py-1.5 text-[11px] text-fg-muted shadow-pop"
        >
          {copyHint}
        </div>
      )}
    </>
  );
};
