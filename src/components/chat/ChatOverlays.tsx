/**
 * 聊天视图的舞台层与底部浮层（从 ChatView 抽离）。
 *
 * - ChatStageLayer：舞台停靠条 / VN 全屏，占位在消息区之上，单独导出以保持 DOM 顺序；
 * - ChatOverlays：通知堆栈、世界书条、跑团条、剧场条、接话条、输入区、生图工作台 /
 *   任务坞 / 大图预览、本场档案抽屉与右侧停靠 portal、剧情树弹窗、上下文透视台。
 *
 * 会话 / 角色 / 配置直接订阅 store；跨层共享的生成 / 剧场 / 接话 / 生图对象与少量
 * 受控状态由 ChatView 注入，浮层运行期状态见 useChatOverlayRuntime。
 * 懒加载、错误边界 + Suspense 包裹与原有 props / 文案 / aria-label 全部保持原样。
 */

import React, { Suspense, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, ScrollText, X } from 'lucide-react';
import {
  useAppActions,
  useAppConfig,
  useAppEntities,
  useAppSessions,
} from '../../store/useAppStore.ts';
import { detectEmotion } from '../../utils/emotionSprite.ts';
import { getSidecarHintReason } from '../../utils/sidecarHint.ts';
import {
  MEMORY_REMINDER_STORAGE_KEY,
  shouldShowMemoryReminder,
} from '../../utils/memory/reminderPolicy.ts';
import { readUiPref } from '../../utils/uiPrefs.ts';
import { PanelErrorBoundary } from '../ErrorBoundary.tsx';
import { lazyWithRetry } from '../ui/lazyRetry.ts';
import { useAndroidBack } from '../../hooks/useAndroidBack.ts';
import { BACK_PRIORITY_SUBMENU } from '../../utils/androidBackStack.ts';
import { ImageLightbox } from '../MessageImage.tsx';
import { ImageJobDock } from '../ImageJobDock.tsx';
import { NoticeStack, LiveWorldbookStrip } from './Banners.tsx';
import { RepetitionHintBar } from './RepetitionHintBar.tsx';
import { RecoveryBanner } from './RecoveryBanner.tsx';
import { WriterLeaseBanner } from './WriterLeaseBanner.tsx';
import { Composer } from './Composer.tsx';
import { ReplySuggestBar } from './ReplySuggestBar.tsx';
import { useChatOverlayRuntime } from './useChatWorkbenchEvents.ts';
import type { SettingsTab } from './types.ts';
import type { Character, MessageImage } from '../../types/index.ts';
import type { useChatGeneration } from './useChatGeneration.ts';
import type { useTheaterAutoPlay } from './useTheaterAutoPlay.ts';
import type { useReplySuggestions } from './useReplySuggestions.ts';
import type { useChatImageJobs } from './useChatImageJobs.ts';

// 以下面板只在打开时才需要，统一走 lazyWithRetry（分块失败自动重试）
const ImageStudio = lazyWithRetry(() => import('../ImageStudio.tsx').then((m) => ({ default: m.ImageStudio })));
const StageDock = lazyWithRetry(() => import('../StageDock.tsx').then((m) => ({ default: m.StageDock })));
const StageVnView = lazyWithRetry(() => import('../StageVnView.tsx').then((m) => ({ default: m.StageVnView })));
const StoryGraphModal = lazyWithRetry(() => import('../StoryGraphModal.tsx').then((m) => ({ default: m.StoryGraphModal })));
const ContextInspectorModal = lazyWithRetry(() => import('../ContextInspectorModal.tsx').then((m) => ({ default: m.ContextInspectorModal })));
// 记忆引擎提醒：只在满足策略时挂载，整体懒加载，首屏主包 0 字节
const MemoryReminderModal = lazyWithRetry(() => import('./MemoryReminderModal.tsx').then((m) => ({ default: m.MemoryReminderModal })));
// 跑团条：只有出现待判定检定或打开骰盘时才渲染
const TrpgBar = lazyWithRetry(() => import('./TrpgBar.tsx').then((m) => ({ default: m.TrpgBar })));
// 剧场导演条：只在挂机剧场打开时才渲染
const TheaterBar = lazyWithRetry(() => import('./TheaterBar.tsx').then((m) => ({ default: m.TheaterBar })));
// 场景档案抽屉带着沙盒扩展面板（SandboxFrame + extensionRegistry），只在点开时才需要
const SceneStatusDrawer = lazyWithRetry(() => import('../SceneStatusDrawer.tsx').then((m) => ({ default: m.SceneStatusDrawer })));
// PC 右侧停靠栏复用同一份内容，只是外壳从抽屉换成常驻列
const SceneStatusBody = lazyWithRetry(() => import('../SceneStatusDrawer.tsx').then((m) => ({ default: m.SceneStatusBody })));

/** 懒加载浮层占位骨架，避免首次打开时界面无反馈 */
const OverlayLoading: React.FC<{ compact?: boolean }> = ({ compact = false }) => (
  <div
    role="status"
    aria-live="polite"
    className={
      compact
        ? 'flex h-10 items-center justify-center rounded-xl border border-line bg-surface/90 px-3 text-xs text-fg-muted'
        : 'flex h-32 items-center justify-center rounded-2xl border border-line bg-surface/90 px-4 text-xs text-fg-muted'
    }
  >
    <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin text-accent" />
    正在打开…
  </div>
);

/** 底部条带浮层外壳：层级 + 错误边界 + 懒加载占位 */
const OverlayPanel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="relative z-10 shrink-0">
    <PanelErrorBoundary>
      <Suspense fallback={<OverlayLoading compact />}>{children}</Suspense>
    </PanelErrorBoundary>
  </div>
);

/** 居中模态 / 抽屉外壳：错误边界 + 懒加载占位 */
const OverlayModal: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <PanelErrorBoundary>
    <Suspense fallback={<OverlayLoading />}>{children}</Suspense>
  </PanelErrorBoundary>
);

export interface ChatStageLayerProps {
  stageOpen: boolean;
  onCloseStage: () => void;
  stageCharacter: Character;
  lastAssistantText: string;
  mainAffectionMood: string;
  speakingId: string | null;
  onOpenSettings: (tab?: SettingsTab, anchor?: string, opts?: { autoProbe?: boolean }) => void;
}

/** 舞台停靠条与 VN 全屏：占位在消息区之上，故与底部浮层分开导出 */
export const ChatStageLayer: React.FC<ChatStageLayerProps> = ({
  stageOpen,
  onCloseStage,
  stageCharacter,
  lastAssistantText,
  mainAffectionMood,
  speakingId,
  onOpenSettings,
}) => {
  // 只订阅需要的切片：本组件不碰消息正文以外的配置项，流式吐字时不被无关字段带着重渲
  const { activeSession } = useAppSessions();
  const { activeCharacter, activeSessionCast } = useAppEntities();
  const { updateSessionMeta } = useAppActions();
  const lastAssistant = useMemo(() => {
    const msgs = activeSession.messages;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].role === 'assistant') return msgs[i];
    }
    return undefined;
  }, [activeSession.messages]);
  const latestMessage =
    lastAssistant ?? activeSession.messages[activeSession.messages.length - 1] ?? null;

  return (
    <>
      {stageOpen && stageCharacter.stageModel?.type !== 'none' && (
        <div className="relative z-10 shrink-0">
          <Suspense fallback={null}>
            <StageDock character={stageCharacter} lastAssistantText={lastAssistantText}
              mood={mainAffectionMood} isSpeaking={speakingId !== null} onClose={onCloseStage}
              onEditStage={() => onOpenSettings('characters')} />
          </Suspense>
        </div>
      )}

      {activeSession.stageMode === 'vn' && (
        <Suspense fallback={null}>
          <StageVnView
            presentCharacters={(() => {
              const allCast = [activeCharacter, ...activeSessionCast];
              const presentIds = activeSession.worldState?.presentCharacterIds;
              if (presentIds && presentIds.length > 0) {
                const matched = presentIds
                  .map((id) => allCast.find((c) => c.id === id))
                  .filter((c): c is NonNullable<typeof c> => Boolean(c));
                if (matched.length > 0) return matched;
              }
              return allCast;
            })()}
            activeSpeakerId={stageCharacter.id}
            currentEmotion={detectEmotion(lastAssistantText, mainAffectionMood)}
            latestMessage={latestMessage}
            onSwitchToChat={() => updateSessionMeta(activeSession.id, { stageMode: 'chat' })}
          />
        </Suspense>
      )}
    </>
  );
};

export interface ChatOverlaysProps {
  /** 生成状态：流式、错误提示、通知与发送都挂在这上面 */
  gen: ReturnType<typeof useChatGeneration>;
  theater: ReturnType<typeof useTheaterAutoPlay>;
  replySuggest: ReturnType<typeof useReplySuggestions>;
  imageJobs: ReturnType<typeof useChatImageJobs>;

  speechError: string | null;
  onDismissSpeechError: () => void;

  /** 输入区受控状态 */
  input: string;
  setInput: (value: string) => void;
  onSend: () => void;
  directiveMode: boolean;
  onToggleDirective: () => void;

  /** 大图预览 */
  lightbox: MessageImage | null;
  onCloseLightbox: () => void;
  onPreviewImage: (image: MessageImage) => void;

  /** 本场档案：窄屏抽屉 / PC 右侧停靠栏 */
  archiveOpen: boolean;
  toggleArchive: () => void;
  /** 需要在本场档案中定位的 ext_ctx 变量键（手机端胶囊条点击进入） */
  archiveFocusKey?: string | null;
  onArchiveFocusConsumed?: () => void;
  dockSlotEl: HTMLElement | null;
  dockHeaderExtra?: React.ReactNode;

  /** 各类浮层的开合 */
  storyGraphOpen: boolean;
  onCloseStoryGraph: () => void;
  onJumpToMessage: (messageId: string) => void;
  inspectorOpen: boolean;
  onCloseInspector: () => void;
  onOpenInspector: () => void;

  /** 自动优化 / 总结的暂停判定输入 */
  paused: boolean;
  isEditing: boolean;

  /** ChatView 已算好的派生值 */
  liveEntries: string[];

  pinToBottom: () => void;
  onOpenSettings: (tab?: SettingsTab, anchor?: string, opts?: { autoProbe?: boolean }) => void;
  contentFullWidth: boolean;
}

export const ChatOverlays: React.FC<ChatOverlaysProps> = ({
  gen, theater, replySuggest, imageJobs,
  speechError, onDismissSpeechError,
  input, setInput, onSend, directiveMode, onToggleDirective,
  lightbox, onCloseLightbox, onPreviewImage,
  archiveOpen, toggleArchive, archiveFocusKey, onArchiveFocusConsumed, dockSlotEl, dockHeaderExtra,
  storyGraphOpen, onCloseStoryGraph, onJumpToMessage,
  inspectorOpen, onCloseInspector, onOpenInspector,
  paused, isEditing, liveEntries, pinToBottom,
  onOpenSettings, contentFullWidth,
}) => {
  const { activeSession } = useAppSessions();
  const { activeCharacter, activePersona, activeSessionCast, personas } = useAppEntities();
  const { apiConfig, mediaConfig, storageError } = useAppConfig();
  const { updateSessionMeta, setMessageImage } = useAppActions();
  // 记忆引擎提醒：忽略标记持久化在 localStorage，跨会话生效
  const [memoryReminderDismissed, setMemoryReminderDismissed] = useState(
    () => readUiPref(MEMORY_REMINDER_STORAGE_KEY) === '1'
  );
  const showMemoryReminder = shouldShowMemoryReminder({
    demoMode: gen.demoMode,
    autoSummary: apiConfig.autoSummary,
    autoFactGuard: apiConfig.autoFactGuard,
    messageCount: activeSession.messages.length,
    contextWindow: apiConfig.contextWindow,
    dismissed: memoryReminderDismissed,
  });

  const {
    diceTrayOpen, setDiceTrayOpen,
    sidecarHintDismissed, dismissSidecarHint,
    voiceInput,
    autoCard, autoMemory,
    pendingChecks, handleQuickCheck,
  } = useChatOverlayRuntime({
    gen, theater,
    imageTarget: imageJobs.imageTarget,
    activeSession, apiConfig,
    input, setInput, paused, isEditing, lightbox, pinToBottom,
  });

  useAndroidBack(diceTrayOpen, () => setDiceTrayOpen(false), true, BACK_PRIORITY_SUBMENU);

  const {
    imageTarget, setImageTarget,
    imageJobs: jobs,
    startImageJob, adoptImageJob, retryImageJob, dismissImageJob,
  } = imageJobs;

  return (
    <>
      <NoticeStack
        castNotice={gen.castNotice} onDismissCast={gen.dismissCastNotice}
        onViewCast={() => { onOpenSettings('characters'); gen.dismissCastNotice(); }}
        placeNotice={gen.placeNotice} onDismissPlace={gen.dismissPlaceNotice}
        onViewPlace={() => { onOpenSettings('worldbooks'); gen.dismissPlaceNotice(); }}
        cardNotice={autoCard.cardNotice} onDismissCard={autoCard.dismissCardNotice}
        onViewCard={() => { onOpenSettings('characters'); autoCard.dismissCardNotice(); }}
        plotNotice={gen.plotNotice} onDismissPlot={gen.dismissPlotNotice}
        onViewPlot={() => { onOpenSettings('plot'); gen.dismissPlotNotice(); }}
        summaryNotice={autoMemory.summaryNotice} onDismissSummary={autoMemory.dismissSummaryNotice}
        onViewSummary={() => { onOpenSettings('memory'); autoMemory.dismissSummaryNotice(); }}
        sidecarHint={getSidecarHintReason({
          demoMode: gen.demoMode,
          sidecarEnabled: apiConfig.sidecar?.enabled,
          autoSummary: apiConfig.autoSummary,
          messageCount: activeSession.messages.length,
          dismissed: sidecarHintDismissed,
        })}
        onDismissSidecarHint={dismissSidecarHint}
        onConfigureSidecar={() => onOpenSettings('api')}
        storageError={storageError}
        onExport={() => onOpenSettings('api')}
        error={gen.errorMsg?.sessionId === activeSession.id ? gen.errorMsg : null}
        onDismissError={gen.dismissError}
        canRetry={gen.canRetry}
        onRetry={() => void gen.retry()}
        canEditResend={gen.canEditResend}
        onEditResend={() => { const text = gen.popFailedSendForEdit(); if (text !== null) setInput(text); }}
        onCheckConnection={() => onOpenSettings('api', 'api-connection', { autoProbe: true })}
        isStreaming={gen.isStreaming}
      />

      {/* 启动恢复诊断 / 跨标签页只读提示：平时不渲染，条件满足才出现 */}
      <RecoveryBanner />
      <WriterLeaseBanner />

      {/* 长线复读轻提醒：只在生成结束后出现一次，不挡路 */}
      <RepetitionHintBar isStreaming={gen.isStreaming} onRegenerate={(id) => void gen.regenerate(id)} />

      {(liveEntries.length > 0 || gen.omittedCount > 0) && (
        <LiveWorldbookStrip titles={liveEntries} omittedCount={gen.omittedCount}
          onOpenInspector={onOpenInspector} fullWidth={contentFullWidth} />
      )}

      {(pendingChecks.length > 0 || diceTrayOpen) && (
        <OverlayPanel>
          <TrpgBar pendingChecks={pendingChecks} diceTrayOpen={diceTrayOpen} isStreaming={gen.isStreaming}
            onQuickCheck={handleQuickCheck}
            onSendRollSummary={(summaryText) => { theater.stopIfRunning(); pinToBottom(); void gen.send(summaryText, true); }}
            onCloseTray={() => setDiceTrayOpen(false)} />
        </OverlayPanel>
      )}

      {(theater.open || theater.remaining !== 0) && (
        <OverlayPanel>
          <TheaterBar open={theater.open} remaining={theater.remaining} goal={theater.goal} total={theater.total}
            delaySec={theater.delaySec} speakerId={theater.speakerId} autoRead={mediaConfig.voice.autoRead}
            isStreaming={gen.isStreaming} mainCharacter={activeCharacter} cast={activeSessionCast}
            onChangeGoal={theater.setGoal} onChangeTotal={theater.setTotal} onChangeDelaySec={theater.setDelaySec}
            onChangeSpeakerId={theater.setSpeakerId} onStart={theater.start}
            onStop={() => { theater.stop(); gen.stop(); }} onClose={() => theater.setOpen(false)}
            onOpen={() => theater.setOpen(true)} />
        </OverlayPanel>
      )}

      <ReplySuggestBar open={replySuggest.open} loading={replySuggest.loading} items={replySuggest.items}
        error={replySuggest.error} demoFallback={replySuggest.demoFallback}
        onPick={(text) => { setInput(text); replySuggest.close(); }}
        onRetry={() => void replySuggest.request()} onClose={replySuggest.close}
        fullWidth={contentFullWidth} />

      <Composer
        value={input} onChange={setInput} onSend={onSend} isStreaming={gen.isStreaming} onStop={gen.stop}
        directiveMode={directiveMode} onToggleDirective={onToggleDirective}
        onSendDirective={(text) => { if (!gen.isStreaming) void gen.send(text, true); }}
        privateMode={gen.privateMode} onTogglePrivate={() => gen.setPrivateMode(!gen.privateMode)}
        diceTrayOpen={diceTrayOpen} onToggleDiceTray={() => setDiceTrayOpen((v) => !v)}
        personas={personas} activePersona={activePersona}
        onSwitchPersona={(personaId) => updateSessionMeta(activeSession.id, { personaId })}
        character={activeCharacter} cast={activeSessionCast}
        replyAsId={gen.replyAsId} onChangeReplyAs={gen.setReplyAsId} responderName={gen.responder.name}
        voiceInput={voiceInput} speechError={speechError} onDismissSpeechError={onDismissSpeechError}
        fullWidth={contentFullWidth}
      />

      {imageTarget && (
        <Suspense fallback={null}>
          <ImageStudio open title="为这段剧情配图"
            hint={imageTarget.direct
              ? 'AI 正在读角色卡和这段剧情来决定镜头、构图与光线；不满意可以自己改，或让它重新分镜。'
              : '已按当前角色外观与这段正文拼好提示词，可以改成你想要的镜头。'}
            initialPrompt={imageTarget.prompt} direct={imageTarget.direct}
            onSubmit={startImageJob} onClose={() => setImageTarget(null)}
            onPick={(image) => { setMessageImage(activeSession.id, imageTarget.messageId, image); setImageTarget(null); }} />
        </Suspense>
      )}

      <ImageJobDock jobs={jobs} onAdopt={adoptImageJob} onRetry={retryImageJob}
        onDismiss={dismissImageJob} onPreview={onPreviewImage} />

      {lightbox && <ImageLightbox image={lightbox} onClose={onCloseLightbox} />}

      {archiveOpen && !dockSlotEl && (
        <OverlayModal>
          <SceneStatusDrawer open={archiveOpen} matchedEntries={liveEntries}
            onClose={() => { onArchiveFocusConsumed?.(); toggleArchive(); }}
            focusExtCtxKey={archiveFocusKey}
            onFocusExtCtxConsumed={onArchiveFocusConsumed}
            onOpenSettings={(tab) => { toggleArchive(); onOpenSettings(tab); }}
            onSendDirective={(text) => { if (gen.isStreaming) return; toggleArchive(); void gen.send(text, true); }} />
        </OverlayModal>
      )}

      {/* PC 右侧停靠：内容 portal 进 App 提供的列，头尾固定、中间自己滚 */}
      {archiveOpen && dockSlotEl &&
        createPortal(
          <div className="flex h-full min-h-0 flex-col bg-surface">
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                {dockHeaderExtra}
                <ScrollText className="h-4 w-4 text-accent" />
                本场剧场档案
              </h2>
              <button type="button" onClick={toggleArchive} aria-label="收起本场档案"
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-hover hover:text-fg">
                <X className="h-4 w-4" />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <OverlayModal>
                <SceneStatusBody matchedEntries={liveEntries}
                  focusExtCtxKey={archiveFocusKey}
                  onFocusExtCtxConsumed={onArchiveFocusConsumed}
                  onClose={() => { /* 停靠模式下跳到设置页时保持档案栏打开 */ }}
                  onOpenSettings={(tab) => onOpenSettings(tab)}
                  onSendDirective={(text) => { if (gen.isStreaming) return; void gen.send(text, true); }} />
              </OverlayModal>
            </div>
          </div>,
          dockSlotEl,
        )}

      {storyGraphOpen && (
        <OverlayModal>
          <StoryGraphModal open onClose={onCloseStoryGraph} onJumpToMessage={onJumpToMessage} />
        </OverlayModal>
      )}

      {inspectorOpen && (
        <OverlayModal>
          <ContextInspectorModal open onClose={onCloseInspector}
            onOpenSettings={(tab) => { onCloseInspector(); onOpenSettings(tab); }} />
        </OverlayModal>
      )}

      {showMemoryReminder && (
        <OverlayModal>
          <MemoryReminderModal open onClose={() => setMemoryReminderDismissed(true)} />
        </OverlayModal>
      )}
    </>
  );
};
