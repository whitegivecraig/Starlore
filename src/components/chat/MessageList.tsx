import React from 'react';
import { ArrowDown } from 'lucide-react';
import type { ChatMessage } from '../../types/index.ts';
import type { ChatMessageRange } from '../../utils/chatHistoryView.ts';
import type { MessageActionId } from '../../utils/messageActionBar.ts';
import { computeVarDiff, findPrevVariablesBefore } from '../../utils/varDiff.ts';
import { Button } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';
import { MessageItem, type BubbleVariant } from './MessageItem.tsx';
import type { useMessageActions } from './useMessageActions.ts';
import { useAppEntities } from '../../store/useAppStore.ts';

/** 生成流程里与单条消息展示相关的状态子集 */
export interface MessageStreamState {
  isStreaming: boolean;
  thinkingChars: number;
  waitSeconds: number;
  finishReasons: Record<string, string>;
  /** 当前接口是否本机推理服务：等待期文案用 */
  isLocalBaseUrl: boolean;
  /** 首字等待上限（秒，0=不限）：等待过久时提示当前上限 */
  firstTokenTimeoutSec?: number;
  /** 用户刚手动停止的那条消息 id：气泡下方给出「已停止生成 + 继续写 / 重新生成」 */
  stoppedMsgId?: string | null;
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
  displayOf: (msg: ChatMessage, depth?: number) => string;
  variantOf: (msg: ChatMessage) => BubbleVariant;
  isIsolated: (msg: ChatMessage) => boolean;
  /** 当前存档内检索：命中的关键词；留空不高亮 */
  highlightQuery?: string;
  /** 检索跳转目标消息 id：该条的命中标记用更重的颜色 */
  highlightMessageId?: string | null;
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
  actions: ReturnType<typeof useMessageActions> & { onOpenApiSettings: () => void; onOpenTimeoutSettings: () => void };
  /** 用户自定义后的操作条顺序（已过滤掉隐藏项） */
  actionOrder: MessageActionId[];
  visibilityCandidates: Array<{ id: string; name: string }>;
  showJumpToBottom: boolean;
  onReturnToLatest: () => void;
  copyHint: string | null;
  icebreakers: string[];
  onPickIcebreaker: (text: string) => void;
  showIcebreakers: boolean;
  /** 可切换的开场白（默认开场白 + 酒馆卡的备用开场白）；只在还没聊过时给入口 */
  openingGreetings?: string[];
  onPickOpening?: (text: string) => void;
  /** 只有聊天一列时铺满整列宽度，不再限宽居中 */
  fullWidth?: boolean;
  onOpenArchive?: () => void;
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
  highlightQuery = '',
  highlightMessageId = null,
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
  openingGreetings = [],
  onPickOpening,
  /** 只有聊天一列时铺满整列宽度，不再限宽居中 */
  fullWidth = false,
  onOpenArchive,
}) => {
  const total = messages.length;
  const { activeCharacter, activeSessionCast } = useAppEntities();
  /** 角色/配角消息左侧头像：先按 speakerId / speakerName 找在场配角，找不到就算主角 */
  const avatarOf = (msg: ChatMessage): string | undefined => {
    if (msg.kind === 'directive' || msg.role !== 'assistant') return undefined;
    const name = msg.speakerName?.trim();
    // 同名导入会被重命名为「沈默（2）」，比对时去掉尾部的（N）后缀
    const base = (s: string) => s.trim().replace(/（\d+）$/, '').trim();
    const hit = activeSessionCast.find(
      (c) =>
        (!!msg.speakerId && c.id === msg.speakerId) ||
        (!!name && (c.name.trim() === name || base(c.name) === name))
    );
    if (hit) return hit.avatar || '';
    if (name && name !== activeCharacter.name.trim() && name !== base(activeCharacter.name)) {
      return '';
    }
    return activeCharacter.avatar || '';
  };
  // 开场白备选：只在本场还没开聊时显示，避免聊到一半的剧情被换掉
  const showOpeningPicker =
    !!onPickOpening && openingGreetings.length > 1 && total === 1 && messages[0]?.role === 'assistant';
  return (
    <>
      <main
        ref={scrollRef}
        onScroll={onScroll}
        aria-label="对话消息"
        className="flex-1 overflow-y-auto overscroll-y-contain px-3 pt-4 pb-14 sm:px-5"
        style={{ contain: 'layout paint', willChange: 'scroll-position' }}
      >
        <div
          className={cn(
            'mx-auto flex w-full flex-col space-y-4',
            fullWidth ? 'max-w-none' : 'max-w-[var(--reading-column-max,68rem)]'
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
            const isLastAi = !isUser && (isLast || !messages.slice(index + 1).some((m) => m.role === 'assistant'));
            const isPending = !isUser && stream.isStreaming && msg.content === '...';
            const isStreamingThis = !isUser && stream.isStreaming && isLast && !isPending;
            const isEditing = editing.id === msg.id;
            const speakState =
              speechLoadingId === msg.id ? 'loading' : speakingId === msg.id ? 'speaking' : 'idle';

            return (
              <MessageItem
                key={msg.id}
                msg={msg}
                displayContent={displayOf(msg, Math.max(0, total - 1 - index))}
                variant={variantOf(msg)}
                highlightQuery={highlightQuery}
                highlightActive={highlightMessageId === msg.id}
                speakerLabel={
                  msg.kind === 'directive'
                    ? '剧情推进'
                    : isUser
                      ? msg.personaName || personaName
                      : msg.speakerName || characterName
                }
                speakerAvatar={avatarOf(msg)}
                isolated={isIsolated(msg)}
                isOpening={messageRange.start === 0 && index === 0 && msg.role === 'assistant'}
                isLastAi={isLastAi}
                isPending={isPending}
                streaming={isStreamingThis}
                thinkingChars={isPending ? stream.thinkingChars : 0}
                waitSeconds={isPending ? stream.waitSeconds : 0}
                isLocalBaseUrl={stream.isLocalBaseUrl}
                firstTokenTimeoutSec={stream.firstTokenTimeoutSec}
                stopped={stream.stoppedMsgId === msg.id}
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
                onOpenTimeoutSettings={actions.onOpenTimeoutSettings}
                varDiffs={!isUser && msg.variables ? computeVarDiff(findPrevVariablesBefore(messages, index), msg.variables) : undefined}
                onOpenArchive={onOpenArchive}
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

          {showOpeningPicker && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 pl-1 text-[11px] text-fg-muted">
              <span className="text-fg-subtle">换开场白：</span>
              {openingGreetings.map((greeting, index) => (
                <button
                  key={`${index}-${greeting.slice(0, 12)}`}
                  type="button"
                  onClick={() => onPickOpening?.(greeting)}
                  title={greeting.replace(/\s+/g, ' ').slice(0, 120)}
                  className="rounded-full border border-line bg-surface/80 px-2.5 py-1 text-[11px] text-fg-muted transition-colors hover:border-accent-line hover:text-fg cursor-pointer"
                >
                  {index === 0 ? '默认开场' : `备用 ${index}`}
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
          className="absolute bottom-3 right-4 z-20 rounded-full border-line-strong bg-raised shadow-pop"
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
