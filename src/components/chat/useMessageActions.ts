import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ChatMessage, MessageImage } from '../../types/index.ts';

export interface MessageActionHandlers {
  sessionId: string;
  saveEdit: () => void;
  openImageStudio: (msg: ChatMessage, content: string) => void;
  openLightbox: (image: MessageImage) => void;
  handleSpeak: (msg: ChatMessage, text: string) => void;
  pinToBottom: () => void;
  resetHistoryView: () => void;
  regenerate: (messageId: string) => Promise<void> | void;
  continueWriting: (messageId: string) => Promise<void> | void;
  /** 让 AI 给几条玩家视角的接话候选 */
  suggestReplies: () => void;
  switchMessageSwipe: (sessionId: string, messageId: string, delta: number) => void;
  branchSessionFromMessage: (sessionId: string, messageId: string) => void;
  deleteMessage: (sessionId: string, messageId: string) => void;
  toggleMessageVisibility: (msg: ChatMessage) => void;
  applyVisibility: (sessionId: string, messageId: string, ids?: string[]) => void;
}

/**
 * 消息操作条的稳定回调集。
 *
 * `MessageItem` 是 memo 组件，回调一旦每次渲染都换新身份，整段历史每帧都会重渲染。
 * 这里把所有 handler 收进 ref，对外只给引用恒定的函数。
 */
export function useMessageActions(handlers: MessageActionHandlers) {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });

  const onSaveEdit = useCallback(() => ref.current.saveEdit(), []);

  const onOpenImageStudio = useCallback(
    (msg: ChatMessage, content: string) => ref.current.openImageStudio(msg, content),
    []
  );

  const onOpenLightbox = useCallback(
    (image: MessageImage) => ref.current.openLightbox(image),
    []
  );

  const onSpeak = useCallback(
    (msg: ChatMessage, text: string) => void ref.current.handleSpeak(msg, text),
    []
  );

  const onRegenerate = useCallback((messageId: string) => {
    ref.current.resetHistoryView();
    ref.current.pinToBottom();
    void ref.current.regenerate(messageId);
  }, []);

  const onContinue = useCallback((messageId: string) => {
    ref.current.resetHistoryView();
    ref.current.pinToBottom();
    void ref.current.continueWriting(messageId);
  }, []);

  const onSuggestReplies = useCallback(() => ref.current.suggestReplies(), []);

  const onSwitchSwipe = useCallback(
    (messageId: string, delta: number) =>
      ref.current.switchMessageSwipe(ref.current.sessionId, messageId, delta),
    []
  );

  const onBranch = useCallback(
    (messageId: string) =>
      ref.current.branchSessionFromMessage(ref.current.sessionId, messageId),
    []
  );

  const onDelete = useCallback(
    (messageId: string) => ref.current.deleteMessage(ref.current.sessionId, messageId),
    []
  );

  const onToggleVisibility = useCallback(
    (msg: ChatMessage) => ref.current.toggleMessageVisibility(msg),
    []
  );

  const onSetVisibility = useCallback(
    (msg: ChatMessage, ids: string[] | undefined) =>
      ref.current.applyVisibility(ref.current.sessionId, msg.id, ids),
    []
  );

  return useMemo(
    () => ({
      onSaveEdit,
      onOpenImageStudio,
      onOpenLightbox,
      onSpeak,
      onRegenerate,
      onContinue,
      onSuggestReplies,
      onSwitchSwipe,
      onBranch,
      onDelete,
      onToggleVisibility,
      onSetVisibility,
    }),
    [
      onSaveEdit,
      onOpenImageStudio,
      onOpenLightbox,
      onSpeak,
      onRegenerate,
      onContinue,
      onSuggestReplies,
      onSwitchSwipe,
      onBranch,
      onDelete,
      onToggleVisibility,
      onSetVisibility,
    ]
  );
}
