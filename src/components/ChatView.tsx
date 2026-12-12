import React, { Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { useAppStore } from '../store/useAppStore.ts';
import {
  matchWorldbookEntries,
  replacePlaceholders,
  resolveSceneMode,
} from '../utils/promptBuilder.ts';
import { isLocalBaseUrl } from '../utils/llmClient.ts';
import { stripNpcMarkers } from '../utils/npcCast.ts';
import { stripPlotProgress } from '../utils/plotPlan.ts';
import { stripStreamingVariableTags } from '../utils/macroEngine.ts';
import { readCharacterAffection } from '../utils/affection.ts';
import { applyTextRules } from '../utils/regexRules.ts';
import {
  AMBIENT_CHANGE_EVENT,
  ambientPlayer,
  bgmPlayer,
  readAmbientPrefs,
  resolveAmbientGain,
  resolveAmbientKindFromWorldState,
  resolveSceneBgmUrl,
  type AmbientPrefs,
} from '../utils/bgmPlayer.ts';
import { parseCheckRequests, parseRollCommand, rollDiceExpression } from '../utils/trpgEngine.ts';
import { detectEmotion, resolveEmotionAvatar } from '../utils/emotionSprite.ts';
import { resolveCurrentLocationStatus } from '../utils/locationCard.ts';
import { currencySymbol, formatBalanceTime } from '../utils/balanceFormat.ts';
import { copyText } from '../utils/clipboard.ts';
import { useSpeech } from '../hooks/useSpeech.ts';
import { useVoiceDirector } from '../hooks/useVoiceDirector.ts';
import { useVoiceInput } from '../hooks/useVoiceInput.ts';
import { useAutoCardRefine } from '../hooks/useAutoCardRefine.ts';
import { useAutoSummary } from '../hooks/useAutoSummary.ts';
import { useTheme } from '../hooks/useTheme.ts';
import { ImageLightbox } from './MessageImage.tsx';
import { ImageJobDock } from './ImageJobDock.tsx';
import { PanelErrorBoundary } from './ErrorBoundary.tsx';
import { lazyWithRetry } from '../utils/lazyRetry.ts';

// 按消息对象引用缓存清洗后的展示文本：未变化的历史消息在打字/流式时 O(1) 命中，不重复跑正则
const msgDisplayCache = new WeakMap<ChatMessage, { key: string; text: string }>();

const ImageStudio = lazyWithRetry(() =>
  import('./ImageStudio.tsx').then((m) => ({ default: m.ImageStudio }))
);
const StageDock = lazyWithRetry(() =>
  import('./StageDock.tsx').then((m) => ({ default: m.StageDock }))
);
const StageVnView = lazyWithRetry(() =>
  import('./StageVnView.tsx').then((m) => ({ default: m.StageVnView }))
);
const StoryGraphModal = lazyWithRetry(() =>
  import('./StoryGraphModal.tsx').then((m) => ({ default: m.StoryGraphModal }))
);
const ContextInspectorModal = lazyWithRetry(() =>
  import('./ContextInspectorModal.tsx').then((m) => ({ default: m.ContextInspectorModal }))
);
// 跑团条：只有出现待判定检定或打开骰盘时才渲染
const TrpgBar = lazyWithRetry(() =>
  import('./chat/TrpgBar.tsx').then((m) => ({ default: m.TrpgBar }))
);
// 剧场导演条：只在挂机剧场打开时才渲染
const TheaterBar = lazyWithRetry(() =>
  import('./chat/TheaterBar.tsx').then((m) => ({ default: m.TheaterBar }))
);
// 场景档案抽屉带着沙盒扩展面板（SandboxFrame + extensionRegistry），只在点开时才需要
const SceneStatusDrawer = lazyWithRetry(() =>
  import('./SceneStatusDrawer.tsx').then((m) => ({ default: m.SceneStatusDrawer }))
);
import { Button } from './ui/index.ts';
import { TopBar } from './chat/TopBar.tsx';
import { SceneStatusBar } from './chat/SceneStatusBar.tsx';
import {
  DemoBanner,
  LiveWorldbookStrip,
  NoticeStack,
} from './chat/Banners.tsx';
import { getSidecarHintReason } from '../utils/sidecarHint.ts';
import { MessageItem, type BubbleVariant } from './chat/MessageItem.tsx';
import { Composer } from './chat/Composer.tsx';
import { LocationCard } from './chat/LocationCard.tsx';
import { useChatGeneration } from './chat/useChatGeneration.ts';
import { useChatImageJobs } from './chat/useChatImageJobs.ts';
import { useChatScroll } from './chat/useChatScroll.ts';
import { useTheaterAutoPlay } from './chat/useTheaterAutoPlay.ts';
import { resolveMessageSpeaker } from './chat/messageSpeaker.ts';
import {
  EARLIER_MESSAGE_PAGE_SIZE,
  RECENT_MESSAGE_LIMIT,
  expandEarlierMessageRange,
  resolveAroundMessageRange,
  resolveRecentMessageRange,
  type ChatMessageRange,
} from '../utils/chatHistoryView.ts';
import type { SettingsTab } from './chat/types.ts';
import type { ChatMessage, Character, MessageImage } from '../types/index.ts';
import { TOGGLE_VIEW_EVENT } from '../utils/workbenchEvents.ts';
import { composeVisibleTo } from '../utils/worldState.ts';
import {
  BACKDROP_CHANGE_EVENT,
  readBackdropConfig,
  resolveBackdropUrl,
  type BackdropConfig,
} from '../utils/backdropPrefs.ts';

/** 当前存档的消息渲染窗口 */
type ChatHistoryWindow =
  | { mode: 'recent'; limit: number }
  | { mode: 'anchor'; anchorId: string; earlierPages: number };

/** 默认窗口用常量，避免每次渲染都生成新对象导致 memo / effect 反复触发 */
const DEFAULT_HISTORY_WINDOW: ChatHistoryWindow = {
  mode: 'recent',
  limit: RECENT_MESSAGE_LIMIT,
};

interface ChatViewProps {
  onOpenSessions: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  /** 打开 AI 管家 / 内置手册工作台 */
  onOpenWorkbench?: () => void;
  /** 宽屏常驻侧栏时不需要汉堡按钮 */
  showMenuButton?: boolean;
  /** 设置/会话抽屉等弹层打开时暂停自动优化角色卡 */
  paused?: boolean;
}

export const ChatView: React.FC<ChatViewProps> = ({
  onOpenSessions,
  onOpenSettings,
  onOpenWorkbench,
  showMenuButton = true,
  paused = false,
}) => {
  const {
    activeSession,
    activeCharacter,
    activePersona,
    activeWorldbook,
    activeSessionCast,
    personas,
    apiConfig,
    mediaConfig,
    updateMediaConfig,
    updateMessageContent,
    switchMessageSwipe,
    deleteMessage,
    setMessageImage,
    setMessageVisibility,
    branchSessionFromMessage,
    updateSessionMeta,
    balance,
    storageError,
    textRules,
  } = useAppStore();

  const { theme, toggleTheme } = useTheme();
  const [bgmOn, setBgmOn] = useState(false);
  const [sceneStatusOpen, setSceneStatusOpen] = useState(false);
  const [stageOpen, setStageOpen] = useState(false);
  const [storyGraphOpen, setStoryGraphOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [diceTrayOpen, setDiceTrayOpen] = useState(false);
  const [backdrop, setBackdrop] = useState<BackdropConfig>(() => readBackdropConfig());
  const [viewport, setViewport] = useState(() =>
    typeof window !== 'undefined'
      ? { w: window.innerWidth, h: window.innerHeight }
      : { w: 1024, h: 768 }
  );
  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    const onBackdrop = () => setBackdrop(readBackdropConfig());
    window.addEventListener('resize', onResize);
    window.addEventListener(BACKDROP_CHANGE_EVENT, onBackdrop);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener(BACKDROP_CHANGE_EVENT, onBackdrop);
    };
  }, []);
  const activeBackdropUrl = useMemo(
    () => resolveBackdropUrl(backdrop, viewport.w, viewport.h),
    [backdrop, viewport.w, viewport.h]
  );
  const [failedBackdropUrl, setFailedBackdropUrl] = useState<string | null>(null);
  const visibleBackdropUrl =
    activeBackdropUrl && activeBackdropUrl !== failedBackdropUrl ? activeBackdropUrl : undefined;
  const [locationCardOpen, setLocationCardOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('starlore-location-card-open') === 'true';
    } catch {
      return false;
    }
  });
  const [sidecarHintDismissed, setSidecarHintDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('starlore-sidecar-hint-dismissed') === 'true';
    } catch {
      return false;
    }
  });
  const dismissSidecarHint = useCallback(() => {
    setSidecarHintDismissed(true);
    try {
      window.localStorage.setItem('starlore-sidecar-hint-dismissed', 'true');
    } catch {
      /* ignore */
    }
  }, []);
  const toggleLocationCard = useCallback((next?: boolean) => {
    setLocationCardOpen((prev) => {
      const target = typeof next === 'boolean' ? next : !prev;
      try {
        window.localStorage.setItem('starlore-location-card-open', target ? 'true' : 'false');
      } catch {
        /* ignore */
      }
      return target;
    });
  }, []);
  /**
   * 长对话渲染窗口：
   * - recent：只渲染最近 N 条（默认 50），点「显示更早」逐步向前扩；
   * - anchor：从剧情图定位旧消息时，只渲染目标前后各 20 条，不为一条消息挂载全部后续历史。
   */
  const [historyViews, setHistoryViews] = useState<Record<string, ChatHistoryWindow>>({});
  const historyView: ChatHistoryWindow =
    historyViews[activeSession.id] ?? DEFAULT_HISTORY_WINDOW;

  const mainAffection = useMemo(
    () => readCharacterAffection(activeSession.variables, activeCharacter.name, activeCharacter),
    [activeSession.variables, activeCharacter]
  );

  const lastAssistantMsg = useMemo(() => {
    const msgs = activeSession.messages;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].role === 'assistant') return msgs[i];
    }
    return undefined;
  }, [activeSession.messages]);
  const lastAssistantText = lastAssistantMsg?.content ?? '';

  // 多人场景或剧场自主演戏时，舞台自动跟随最新发言的角色立绘/模型
  const stageCharacter = useMemo(() => {
    if (!lastAssistantMsg) return activeCharacter;
    if (lastAssistantMsg.speakerId) {
      const byId = activeSessionCast.find((c) => c.id === lastAssistantMsg.speakerId);
      if (byId) return byId;
    }
    if (lastAssistantMsg.speakerName) {
      const lower = lastAssistantMsg.speakerName.trim().toLowerCase();
      const byName = activeSessionCast.find((c) => c.name.trim().toLowerCase() === lower);
      if (byName) return byName;
    }
    return activeCharacter;
  }, [lastAssistantMsg, activeSessionCast, activeCharacter]);

  const activeBgmUrl =
    resolveSceneBgmUrl(
      activeSession.worldState,
      activeCharacter,
      activeWorldbook,
      mainAffection.mood
    ) || undefined;
  useEffect(() => {
    if (bgmOn) {
      void bgmPlayer.crossfade(activeBgmUrl);
    }
  }, [bgmOn, activeBgmUrl]);

  useEffect(() => () => bgmPlayer.stop(), []);

  // 声景 2.0：环境白噪音层独立于 BGM，按世界状态（天气/地点）自动选音色，音量单独可调
  const [ambientPrefs, setAmbientPrefs] = useState<AmbientPrefs>(() => readAmbientPrefs());
  useEffect(() => {
    const sync = () => setAmbientPrefs(readAmbientPrefs());
    window.addEventListener(AMBIENT_CHANGE_EVENT, sync);
    return () => window.removeEventListener(AMBIENT_CHANGE_EVENT, sync);
  }, []);
  useEffect(() => {
    if (!ambientPrefs.enabled) {
      ambientPlayer.stop();
      return;
    }
    const kind = resolveAmbientKindFromWorldState(activeSession.worldState) ?? ambientPrefs.kind;
    ambientPlayer.play(kind, {
      volume: resolveAmbientGain(ambientPrefs.kindVolume, ambientPrefs.masterVolume),
    });
  }, [ambientPrefs, activeSession.worldState]);
  useEffect(() => () => ambientPlayer.stop(), []);

  /** 每个存档独立的草稿：切存档回来还能接着写 */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  /** 复制失败时的临时提示（http 访问下剪贴板可能被浏览器拒绝） */
  const [copyHint, setCopyHint] = useState<string | null>(null);
  /** 一次性开关：开启后这条输入作为旁白指令发送，发完自动关掉 */
  const [directiveMode, setDirectiveMode] = useState(false);
  /** 大图预览 */
  const [lightbox, setLightbox] = useState<MessageImage | null>(null);
  const {
    imageTarget,
    setImageTarget,
    imageJobs,
    startImageJob,
    openImageStudio,
    adoptImageJob,
    retryImageJob,
    dismissImageJob,
  } = useChatImageJobs({
    activeSession,
    activeCharacter,
    activeSessionCast,
    activeWorldbook,
    personas,
    apiConfig,
    imageConfig: mediaConfig.image,
    setMessageImage,
  });

  const input = drafts[activeSession.id] ?? '';
  const setInput = (value: string) => {
    setDrafts((prev) =>
      prev[activeSession.id] === value ? prev : { ...prev, [activeSession.id]: value }
    );
  };

  const {
    speak,
    stop: stopSpeech,
    speakingId,
    loadingId: speechLoadingId,
    error: speechError,
    dismissError: dismissSpeechError,
  } = useSpeech(mediaConfig, apiConfig);

  const voiceDirector = useVoiceDirector();

  const gen = useChatGeneration({ speak, resolveVoice: voiceDirector.resolve });

  // 语音输入回填时要拿到「此刻」的草稿，不能用闭包里的旧值
  const inputRef = useRef(input);
  useEffect(() => {
    inputRef.current = input;
  }, [input]);
  const voiceInput = useVoiceInput({
    voice: mediaConfig.voice,
    apiConfig,
    onText: (text) => {
      const current = inputRef.current;
      const joiner = !current || /[\s\n]$/.test(current) ? '' : ' ';
      setInput(`${current}${joiner}${text}`);
    },
  });

  // 自动优化角色卡：空闲后 / 剧情累积较长时，按新对话微调当前角色与登场人物
  const autoPaused =
    paused || !!editingMsgId || !!imageTarget || !!lightbox || voiceInput.recording;
  const autoCard = useAutoCardRefine({
    isStreaming: gen.isStreaming,
    paused: autoPaused,
    demoMode: gen.demoMode,
    input,
  });
  const autoMemory = useAutoSummary({
    isStreaming: gen.isStreaming,
    paused: autoPaused,
    demoMode: gen.demoMode,
    input,
  });

  const lastMessageContent =
    activeSession.messages[activeSession.messages.length - 1]?.content ?? '';

  // 当前要挂载的消息区间：默认最近 50 条；定位旧消息时只展开目标附近
  const messageRange = useMemo<ChatMessageRange>(() => {
    const messages = activeSession.messages;
    const total = messages.length;
    if (historyView.mode === 'anchor') {
      const index = messages.findIndex((m) => m.id === historyView.anchorId);
      const around = index >= 0 ? resolveAroundMessageRange(total, index) : null;
      if (around) {
        return historyView.earlierPages > 0
          ? expandEarlierMessageRange(around, historyView.earlierPages * EARLIER_MESSAGE_PAGE_SIZE)
          : around;
      }
    }
    const limit = historyView.mode === 'recent' ? historyView.limit : RECENT_MESSAGE_LIMIT;
    return resolveRecentMessageRange(total, limit);
  }, [activeSession.messages, historyView]);

  const renderKey = `${messageRange.start}:${messageRange.end}`;
  const {
    scrollRef,
    showJumpToBottom,
    handleScroll,
    scrollToBottom,
    pinToBottom,
    releaseFollow,
    holdScrollAnchor,
  } = useChatScroll({
    sessionId: activeSession.id,
    messageCount: activeSession.messages.length,
    lastContent: lastMessageContent,
    renderKey,
  });

  const resetHistoryView = useCallback(() => {
    setHistoryViews((prev) => {
      const current = prev[activeSession.id];
      if (!current || current.mode === 'recent') return prev;
      return { ...prev, [activeSession.id]: { mode: 'recent', limit: RECENT_MESSAGE_LIMIT } };
    });
  }, [activeSession.id]);

  /** 向前加载一页历史：先记录滚动基准，插入后保持眼前消息不跳动 */
  const loadEarlierMessages = useCallback(() => {
    holdScrollAnchor();
    setHistoryViews((prev) => {
      const current: ChatHistoryWindow =
        prev[activeSession.id] ?? { mode: 'recent', limit: RECENT_MESSAGE_LIMIT };
      if (current.mode === 'anchor') {
        return {
          ...prev,
          [activeSession.id]: { ...current, earlierPages: current.earlierPages + 1 },
        };
      }
      return {
        ...prev,
        [activeSession.id]: { mode: 'recent', limit: current.limit + EARLIER_MESSAGE_PAGE_SIZE },
      };
    });
  }, [activeSession.id, holdScrollAnchor]);

  /** 从剧情图定位到某条旧消息：只渲染它附近，避免为一条消息挂载整段后续历史 */
  const jumpToMessage = useCallback(
    (messageId: string) => {
      if (!activeSession.messages.some((m) => m.id === messageId)) return;
      releaseFollow();
      setHistoryViews((prev) => ({
        ...prev,
        [activeSession.id]: { mode: 'anchor', anchorId: messageId, earlierPages: 0 },
      }));
    },
    [activeSession.id, activeSession.messages, releaseFollow]
  );

  const returnToLatest = useCallback(() => {
    setHistoryViews((prev) => ({
      ...prev,
      [activeSession.id]: { mode: 'recent', limit: RECENT_MESSAGE_LIMIT },
    }));
    scrollToBottom(true);
  }, [activeSession.id, scrollToBottom]);

  // 定位窗口渲染完成后再滚到目标；连滚两次，兼容屏幕外消息首次渲染尺寸与预估高度不同
  useEffect(() => {
    if (historyView.mode !== 'anchor') return;
    const anchorId = historyView.anchorId;
    let second = 0;
    const first = requestAnimationFrame(() => {
      const el = scrollRef.current?.querySelector(`[data-msg-id="${anchorId}"]`);
      el?.scrollIntoView({ block: 'center' });
      second = requestAnimationFrame(() => {
        el?.scrollIntoView({ block: 'center' });
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [historyView, scrollRef]);

  // 切存档时把正在朗读停掉，避免串场
  useEffect(() => {
    stopSpeech();
  }, [activeSession.id, stopSpeech]);

  const theater = useTheaterAutoPlay({
    sessionId: activeSession.id,
    isStreaming: gen.isStreaming,
    speakingId,
    speechLoadingId,
    stepTheaterTurn: gen.stepTheaterTurn,
  });

  // AI 管家在 App 层发起视图开关，这里接住并落到本地状态上
  useEffect(() => {
    const onToggleView = (e: Event) => {
      const view = (e as CustomEvent<string>).detail;
      if (view === 'storyGraph') setStoryGraphOpen(true);
      else if (view === 'theater') theater.setOpen((v) => !v);
    };
    window.addEventListener(TOGGLE_VIEW_EVENT, onToggleView);
    return () => window.removeEventListener(TOGGLE_VIEW_EVENT, onToggleView);
  }, [theater]);

  // 边打字边预览会激活哪些世界书条目：用 useDeferredValue 延迟低优先级匹配，避免大世界书卡顿打字与流式渲染
  const recentForLive = activeSession.messages.slice(-6).map((m) => m.content).join('\n');
  const deferredLiveText = useDeferredValue(`${recentForLive}\n${input}`);
  const liveEntries = useMemo(
    () => matchWorldbookEntries(activeWorldbook, deferredLiveText),
    [activeWorldbook, deferredLiveText]
  );

  const handleSend = () => {
    const text = input.trim();
    if (!text || gen.isStreaming) return;
    theater.stopIfRunning();
    // 正在看历史时发言：先回到最新窗口，否则新回复会落在渲染区间之外
    resetHistoryView();
    const roll = parseRollCommand(text);
    if (roll) {
      if (gen.missingModel) {
        void gen.send(roll.summaryText, true);
        return;
      }
      pinToBottom();
      setInput('');
      setDirectiveMode(false);
      void gen.send(roll.summaryText, true);
      return;
    }
    if (gen.missingModel) {
      // 让生成逻辑去报「还没选模型」，输入框内容原样保留
      void gen.send(text, directiveMode);
      return;
    }
    pinToBottom();
    setInput('');
    setDirectiveMode(false);
    void gen.send(text, directiveMode);
  };

  const startEdit = useCallback((msg: ChatMessage, content: string) => {
    setEditingMsgId(msg.id);
    setEditingText(content);
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingMsgId(null);
  }, []);

  const saveEdit = () => {
    if (!editingMsgId) return;
    const extra =
      editingMsgId === openingId
        ? { rawContent: editingText, personaId: undefined }
        : undefined;
    updateMessageContent(activeSession.id, editingMsgId, editingText, false, extra);
    setEditingMsgId(null);
    setEditingText('');
  };

  const handleCopy = useCallback(async (id: string, text: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedId(id);
      setCopyHint(null);
      setTimeout(() => setCopiedId(null), 1500);
      return;
    }
    setCopyHint('复制失败：浏览器没给剪贴板权限，请手动选中文字复制');
    setTimeout(() => setCopyHint(null), 4000);
  }, []);

  /** 这条消息是哪个角色在说：决定朗读用哪张角色卡（纯逻辑见 chat/messageSpeaker） */
  const characterForMessage = (msg: ChatMessage): Character | null =>
    resolveMessageSpeaker(msg, activeSessionCast, activeCharacter);

  const handleSpeak = async (msg: ChatMessage, text: string) => {
    if (speakingId === msg.id || speechLoadingId === msg.id) {
      stopSpeech();
      return;
    }
    const character = characterForMessage(msg);
    // 先问导演「这个人该怎么念」，再出声；推断结果会缓存到角色卡上
    const profile = character ? await voiceDirector.resolve(character) : null;
    void speak({ id: msg.id, text, profile });
  };

  /** 私密 ↔ 公开：私密消息直接放开；公开消息收敛到在场角色（含发言人） */
  const toggleMessageVisibility = (msg: ChatMessage) => {
    if (msg.visibleToCharacterIds && msg.visibleToCharacterIds.length > 0) {
      setMessageVisibility(activeSession.id, msg.id, undefined);
      return;
    }
    setMessageVisibility(
      activeSession.id,
      msg.id,
      composeVisibleTo({
        presentCharacterIds: activeSession.worldState?.presentCharacterIds,
        targetCharacterId: msg.speakerId || activeCharacter.id,
      })
    );
  };

  const actionsRef = useRef({
    saveEdit,
    openImageStudio,
    handleSpeak,
    pinToBottom,
    resetHistoryView,
    regenerate: gen.regenerate,
    continueWriting: gen.continueWriting,
    switchMessageSwipe,
    branchSessionFromMessage,
    deleteMessage,
    sessionId: activeSession.id,
    toggleMessageVisibility,
  });
  useEffect(() => {
    actionsRef.current = {
      saveEdit,
      openImageStudio,
      handleSpeak,
      pinToBottom,
      resetHistoryView,
      regenerate: gen.regenerate,
      continueWriting: gen.continueWriting,
      switchMessageSwipe,
      branchSessionFromMessage,
      deleteMessage,
      sessionId: activeSession.id,
      toggleMessageVisibility,
    };
  });

  const onSaveEditStable = useCallback(() => actionsRef.current.saveEdit(), []);
  const onOpenImageStudioStable = useCallback(
    (msg: ChatMessage, content: string) => actionsRef.current.openImageStudio(msg, content),
    []
  );
  const onSpeakStable = useCallback(
    (msg: ChatMessage, text: string) => void actionsRef.current.handleSpeak(msg, text),
    []
  );
  const onOpenLightboxStable = useCallback((img: MessageImage) => setLightbox(img), []);
  const onRegenerateStable = useCallback((msgId: string) => {
    actionsRef.current.resetHistoryView();
    actionsRef.current.pinToBottom();
    void actionsRef.current.regenerate(msgId);
  }, []);
  const onContinueStable = useCallback((msgId: string) => {
    actionsRef.current.resetHistoryView();
    actionsRef.current.pinToBottom();
    void actionsRef.current.continueWriting(msgId);
  }, []);
  const onSwitchSwipeStable = useCallback(
    (msgId: string, delta: number) =>
      actionsRef.current.switchMessageSwipe(actionsRef.current.sessionId, msgId, delta),
    []
  );
  const onBranchStable = useCallback(
    (msgId: string) =>
      actionsRef.current.branchSessionFromMessage(actionsRef.current.sessionId, msgId),
    []
  );
  const onDeleteStable = useCallback(
    (msgId: string) => actionsRef.current.deleteMessage(actionsRef.current.sessionId, msgId),
    []
  );
  const onOpenApiSettingsStable = useCallback(() => onOpenSettings('api'), [onOpenSettings]);
  const onToggleVisibilityStable = useCallback(
    (msg: ChatMessage) => actionsRef.current.toggleMessageVisibility(msg),
    []
  );

  const sceneMode = resolveSceneMode(activeSession);
  const openingId =
    activeSession.messages[0]?.role === 'assistant' ? activeSession.messages[0].id : null;

  // 说话人 / 隔离统计要扫全量历史；流式输出时每帧扫一遍会掉帧，用延迟值让它在空闲时更新
  const deferredMessages = useDeferredValue(activeSession.messages);
  const sceneScan = useMemo(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    let firstPersonaName: string | undefined;
    for (const m of deferredMessages) {
      if (!firstPersonaName && m.role === 'user' && m.personaName) {
        firstPersonaName = m.personaName;
      }
      if (m.kind === 'directive' || m.role !== 'user' || !m.personaId) continue;
      if (seen.has(m.personaId)) continue;
      seen.add(m.personaId);
      names.push(m.personaName || activePersona.name);
    }
    if (!seen.has(activePersona.id)) names.push(activePersona.name);

    let isolatedCount = 0;
    const isolatedNameSet = new Set<string>();
    if (sceneMode === 'solo') {
      for (const m of deferredMessages) {
        if (
          m.kind === 'directive' ||
          m.id === openingId ||
          !m.personaId ||
          m.personaId === activePersona.id
        ) {
          continue;
        }
        isolatedCount += 1;
        if (m.personaName) isolatedNameSet.add(m.personaName);
      }
    }

    return {
      speakerNames: names,
      multiSpeaker: sceneMode === 'multi' && names.length > 1,
      isolatedCount,
      isolatedNames: Array.from(isolatedNameSet),
      openingName:
        sceneMode === 'multi' ? firstPersonaName || activePersona.name : activePersona.name,
    };
  }, [deferredMessages, sceneMode, openingId, activePersona.id, activePersona.name]);
  const { speakerNames, multiSpeaker, isolatedCount, isolatedNames, openingName } = sceneScan;

  // 地点卡只在展开时才解析；否则长对话里每帧从尾部逐条跑正则找地点标记，纯属浪费
  const locationStatus = useMemo(
    () =>
      locationCardOpen
        ? resolveCurrentLocationStatus({
            variables: activeSession.variables,
            messages: deferredMessages,
            worldbook: activeWorldbook,
            matchedEntryTitles: liveEntries,
          })
        : null,
    [locationCardOpen, activeSession.variables, deferredMessages, activeWorldbook, liveEntries]
  );

  // 只有「单线隔离」模式才会把其他面具的发言挡在上下文外
  const isIsolated = useCallback(
    (m: ChatMessage) =>
      sceneMode === 'solo' &&
      m.kind !== 'directive' &&
      m.id !== openingId &&
      !!m.personaId &&
      m.personaId !== activePersona.id,
    [sceneMode, openingId, activePersona.id]
  );

  // 顶栏余额速览：只显示与当前接口匹配、且不是本地服务的查询结果
  const balanceChip =
    balance && balance.baseUrl === apiConfig.baseUrl && !isLocalBaseUrl(apiConfig.baseUrl)
      ? balance.items[0]
      : null;

  const variantOf = (msg: ChatMessage): BubbleVariant => {
    if (msg.kind === 'directive') return 'directive';
    if (msg.role === 'user') {
      // 多人同场时，别人说的话用中性色气泡，避免和「我」的发言混淆
      const otherSpeaker =
        sceneMode === 'multi' && !!msg.personaId && msg.personaId !== activePersona.id;
      return otherSpeaker ? 'other-user' : 'user';
    }
    return msg.speakerName ? 'cast' : 'ai';
  };

  const displayRuleKey = useMemo(
    () =>
      `${openingId ?? ''}|${activeCharacter.name}|${openingName}|${textRules
        .map((r) => `${r.id}:${r.enabled}:${r.find}:${r.replace}:${r.isRegex}`)
        .join(';')}`,
    [openingId, activeCharacter.name, openingName, textRules]
  );

  const displayOf = (msg: ChatMessage) => {
    const cached = msgDisplayCache.get(msg);
    if (cached && cached.key === displayRuleKey) return cached.text;
    // 开场白按当前面具重新渲染，保证界面与发给模型的称呼一致
    const raw =
      msg.id === openingId && msg.rawContent
        ? replacePlaceholders(msg.rawContent, activeCharacter.name, openingName)
        : msg.content;
    // 登记标记是给程序看的，流式过程中会逐字出现，展示层再兜底剥一次
    const cleaned =
      msg.role === 'user'
        ? raw
        : stripStreamingVariableTags(stripPlotProgress(stripNpcMarkers(raw)));
    // 正文替换规则只影响显示，不改存档原文
    const result = textRules.length > 0 ? applyTextRules(cleaned, textRules) : cleaned;
    msgDisplayCache.set(msg, { key: displayRuleKey, text: result });
    return result;
  };

  const pendingChecks = useMemo(() => {
    if (gen.isStreaming) return [];
    const preset = activeSession.plot?.enabled ? activeSession.plot.trpgPreset : 'none';
    if (!preset || preset === 'none') return [];
    return parseCheckRequests(lastAssistantText);
  }, [gen.isStreaming, activeSession.plot, lastAssistantText]);

  const handleQuickCheck = (label: string, target: number, mode: 'dc' | 'coc') => {
    if (gen.isStreaming) return;
    const roll =
      mode === 'coc'
        ? rollDiceExpression(`coc ${target}`)
        : rollDiceExpression('1d20');
    if (!roll) return;
    const resultLine =
      mode === 'dc'
        ? `${roll.summaryText}（检定「${label}」DC ${target} → ${roll.total >= target ? '成功' : '失败'}）`
        : `${roll.summaryText}（检定「${label}」）`;
    pinToBottom();
    void gen.send(resultLine, true);
  };

  return (
    <div className="relative flex h-dvh w-full min-w-0 flex-col overflow-x-clip bg-surface">
      {visibleBackdropUrl && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
          <img
            src={visibleBackdropUrl}
            alt=""
            onError={() => setFailedBackdropUrl(visibleBackdropUrl)}
            className="h-full w-full object-cover"
            style={{
              filter: backdrop.blurPx > 0 ? `blur(${backdrop.blurPx}px)` : undefined,
              transform: backdrop.blurPx > 0 ? 'scale(1.03)' : undefined,
              willChange: backdrop.blurPx > 0 ? 'transform, filter' : undefined,
            }}
          />
          <div
            className="absolute inset-0 bg-surface"
            style={{ opacity: backdrop.overlayOpacity / 100 }}
          />
        </div>
      )}
      <TopBar
        character={activeCharacter}
        avatarOverride={resolveEmotionAvatar(activeCharacter, lastAssistantText, mainAffection.mood)}
        sessionTitle={activeSession.title}
        personaName={activePersona.name}
        worldbookName={activeWorldbook?.name}
        plotActive={activeSession.plot?.enabled === true}
        balanceLabel={
          balanceChip && balance
            ? `${currencySymbol(balanceChip.currency)}${balanceChip.amount}`
            : null
        }
        balanceTitle={
          balance
            ? `${balance.provider} 余额 · ${formatBalanceTime(balance.checkedAt)}查询（点击重新查询）`
            : undefined
        }
        autoRead={mediaConfig.voice.autoRead}
        onToggleAutoRead={() =>
          updateMediaConfig({ voice: { autoRead: !mediaConfig.voice.autoRead } })
        }
        bgmOn={bgmOn}
        onToggleBgm={() => {
          if (bgmOn) {
            bgmPlayer.stop();
            setBgmOn(false);
          } else {
            bgmPlayer.start(activeBgmUrl);
            setBgmOn(true);
          }
        }}
        demoMode={gen.demoMode}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenSessions={onOpenSessions}
        onOpenSettings={(tab) => onOpenSettings(tab)}
        onOpenStoryGraph={() => setStoryGraphOpen(true)}
        theaterActive={theater.remaining !== 0}
        onToggleTheater={() => theater.setOpen((v) => !v)}
        onOpenWorkbench={onOpenWorkbench}
        showMenuButton={showMenuButton}
      />

      <SceneStatusBar
        characterName={activeCharacter.name}
        trackAffection={activeSession.trackAffection !== false}
        mainAffection={mainAffection}
        sceneMode={sceneMode}
        multiSpeaker={multiSpeaker}
        speakerNames={speakerNames}
        isolatedCount={isolatedCount}
        isolatedNames={isolatedNames}
        activeCast={activeSessionCast}
        omittedCount={gen.omittedCount}
        contextWindow={apiConfig.contextWindow}
        liveEntriesCount={liveEntries.length}
        worldState={activeSession.worldState}
        stageEnabled={stageCharacter.stageModel?.type !== 'none'}
        stageOpen={stageOpen}
        onToggleStage={() => setStageOpen((v) => !v)}
        vnMode={activeSession.stageMode === 'vn'}
        onToggleVnMode={() =>
          updateSessionMeta(activeSession.id, {
            stageMode: activeSession.stageMode === 'vn' ? 'chat' : 'vn',
          })
        }
        locationCardOpen={locationCardOpen}
        onToggleLocationCard={() => toggleLocationCard()}
        onOpenArchive={() => setSceneStatusOpen(true)}
        onToggleSceneMode={() =>
          updateSessionMeta(activeSession.id, {
            sceneMode: sceneMode === 'multi' ? 'solo' : 'multi',
          })
        }
        onOpenCharacters={() => onOpenSettings('characters')}
        onOpenInspector={() => setInspectorOpen(true)}
      />

      {stageOpen && stageCharacter.stageModel?.type !== 'none' && (
        <div className="relative z-10 shrink-0">
          <Suspense fallback={null}>
            <StageDock
              character={stageCharacter}
              lastAssistantText={lastAssistantText}
              mood={mainAffection.mood}
              isSpeaking={speakingId !== null}
              onClose={() => setStageOpen(false)}
              onEditStage={() => onOpenSettings('characters')}
            />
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
            currentEmotion={detectEmotion(lastAssistantText, mainAffection.mood)}
            latestMessage={
              lastAssistantMsg ?? activeSession.messages[activeSession.messages.length - 1] ?? null
            }
            onSwitchToChat={() => updateSessionMeta(activeSession.id, { stageMode: 'chat' })}
          />
        </Suspense>
      )}

      {gen.demoMode && (
        <DemoBanner baseUrl={apiConfig.baseUrl} onOpenSettings={(tab) => onOpenSettings(tab)} />
      )}

      {/* 消息区容器：相对定位，使「回到底部」、地点浮卡与提示紧贴区域内而不被长输入框遮挡 */}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col">
        {locationCardOpen && locationStatus && (
          <LocationCard
            status={locationStatus}
            onClose={() => toggleLocationCard(false)}
            onOpenWorldbooks={() => onOpenSettings('worldbooks')}
          />
        )}
        <main
          ref={scrollRef}
          onScroll={handleScroll}
          aria-label="对话消息"
          className="flex-1 overflow-y-auto overscroll-y-contain px-3 py-4 sm:px-5"
          style={{ contain: 'layout paint', willChange: 'scroll-position' }}
        >
          <div className="mx-auto flex w-full max-w-4xl flex-col space-y-4">
          {(messageRange.start > 0 || historyView.mode === 'anchor') && (
            <div className="flex flex-wrap items-center justify-center gap-2 pb-1">
              {messageRange.start > 0 && (
                <Button
                  size="xs"
                  onClick={loadEarlierMessages}
                  title="展开更早的历史对话"
                >
                  显示更早消息（还有 {messageRange.start} 条）
                </Button>
              )}
              {(historyView.mode === 'anchor' ||
                (historyView.mode === 'recent' && historyView.limit > RECENT_MESSAGE_LIMIT)) && (
                <Button
                  size="xs"
                  onClick={() =>
                    setHistoryViews((prev) => ({
                      ...prev,
                      [activeSession.id]: { mode: 'recent', limit: RECENT_MESSAGE_LIMIT },
                    }))
                  }
                  title="只保留最近 50 条渲染以保持长对话流畅"
                >
                  收起至最近 50 条
                </Button>
              )}
            </div>
          )}
          {(() => {
            const total = activeSession.messages.length;
            return activeSession.messages
              .slice(messageRange.start, messageRange.end)
              .map((msg, localIdx) => {
                const index = messageRange.start + localIdx;
              const isUser = msg.role === 'user';
              const displayContent = displayOf(msg);
              const isLast = index === total - 1;
              const isPending = !isUser && gen.isStreaming && msg.content === '...';
              const isStreamingThis = !isUser && gen.isStreaming && isLast && !isPending;
              const isEditing = editingMsgId === msg.id;
              const speakState =
                speechLoadingId === msg.id ? 'loading' : speakingId === msg.id ? 'speaking' : 'idle';

              return (
                <MessageItem
                  key={msg.id}
                  msg={msg}
                  displayContent={displayContent}
                  variant={variantOf(msg)}
                  speakerLabel={
                    msg.kind === 'directive'
                      ? '剧情推进'
                      : isUser
                        ? msg.personaName || activePersona.name
                        : msg.speakerName || activeCharacter.name
                  }
                  isolated={isIsolated(msg)}
                  isPending={isPending}
                  streaming={isStreamingThis}
                  thinkingChars={isPending ? gen.thinkingChars : 0}
                  waitSeconds={isPending ? gen.waitSeconds : 0}
                  canRegenerate={index > 0}
                  canDelete={total > 1}
                  swipeIndex={msg.swipeIndex ?? 0}
                  swipeCount={msg.swipes?.length || 1}
                  truncated={gen.finishReasons[msg.id] === 'length' && !gen.isStreaming}
                  actionsDisabled={gen.isStreaming}
                  isEditing={isEditing}
                  editingText={isEditing ? editingText : ''}
                  onEditingTextChange={setEditingText}
                  onStartEdit={startEdit}
                  onCancelEdit={cancelEdit}
                  onSaveEdit={onSaveEditStable}
                  copied={copiedId === msg.id}
                  onCopy={handleCopy}
                  speakState={speakState}
                  onSpeak={onSpeakStable}
                  onOpenImageStudio={onOpenImageStudioStable}
                  onOpenLightbox={onOpenLightboxStable}
                  onRegenerate={onRegenerateStable}
                  onContinue={onContinueStable}
                  onSwitchSwipe={onSwitchSwipeStable}
                  onBranch={onBranchStable}
                  onDelete={onDeleteStable}
                  onToggleVisibility={onToggleVisibilityStable}
                  onOpenApiSettings={onOpenApiSettingsStable}
                />
              );
            });
          })()}

          {activeSession.messages.length === 1 &&
            activeSession.messages[0]?.role === 'assistant' &&
            !gen.isStreaming && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 pl-1 text-[11px] text-fg-muted">
                <span className="text-fg-subtle">快速破冰：</span>
                {[
                  '*环顾四周，打量眼前的情景*',
                  `“你好，能聊聊这里刚刚发生了什么吗？”`,
                  ...(activeSession.plot?.trpgPreset &&
                  activeSession.plot.trpgPreset !== 'none'
                    ? ['*仔细搜寻周围的线索，看看有什么异常*']
                    : []),
                ].map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => setInput(suggestion)}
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
        {(showJumpToBottom || historyView.mode === 'anchor') && (
          <Button
            onClick={returnToLatest}
            title="回到最新消息"
            className="absolute bottom-3 right-4 z-20 rounded-full shadow-pop backdrop-blur"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            {historyView.mode === 'anchor' ? '回到最新消息' : '回到底部'}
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
      </div>

      <NoticeStack
        castNotice={gen.castNotice}
        onDismissCast={gen.dismissCastNotice}
        onViewCast={() => {
          onOpenSettings('characters');
          gen.dismissCastNotice();
        }}
        placeNotice={gen.placeNotice}
        onDismissPlace={gen.dismissPlaceNotice}
        onViewPlace={() => {
          onOpenSettings('worldbooks');
          gen.dismissPlaceNotice();
        }}
        cardNotice={autoCard.cardNotice}
        onDismissCard={autoCard.dismissCardNotice}
        onViewCard={() => {
          onOpenSettings('characters');
          autoCard.dismissCardNotice();
        }}
        plotNotice={gen.plotNotice}
        onDismissPlot={gen.dismissPlotNotice}
        onViewPlot={() => {
          onOpenSettings('plot');
          gen.dismissPlotNotice();
        }}
        summaryNotice={autoMemory.summaryNotice}
        onDismissSummary={autoMemory.dismissSummaryNotice}
        onViewSummary={() => {
          onOpenSettings('memory');
          autoMemory.dismissSummaryNotice();
        }}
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
        onEditResend={() => {
          const text = gen.popFailedSendForEdit();
          if (text !== null) setInput(text);
        }}
        isStreaming={gen.isStreaming}
      />

      {(liveEntries.length > 0 || gen.omittedCount > 0) && (
        <LiveWorldbookStrip
          titles={liveEntries}
          omittedCount={gen.omittedCount}
          onOpenInspector={() => setInspectorOpen(true)}
        />
      )}

      {(pendingChecks.length > 0 || diceTrayOpen) && (
        <div className="relative z-10 shrink-0">
          <PanelErrorBoundary>
            <Suspense fallback={null}>
              <TrpgBar
                pendingChecks={pendingChecks}
                diceTrayOpen={diceTrayOpen}
                isStreaming={gen.isStreaming}
                onQuickCheck={handleQuickCheck}
                onSendRollSummary={(summaryText) => {
                  theater.stopIfRunning();
                  pinToBottom();
                  void gen.send(summaryText, true);
                }}
                onCloseTray={() => setDiceTrayOpen(false)}
              />
            </Suspense>
          </PanelErrorBoundary>
        </div>
      )}

      {(theater.open || theater.remaining !== 0) && (
        <div className="relative z-10 shrink-0">
          <PanelErrorBoundary>
            <Suspense fallback={null}>
              <TheaterBar
              open={theater.open}
              remaining={theater.remaining}
              goal={theater.goal}
              total={theater.total}
              delaySec={theater.delaySec}
              speakerId={theater.speakerId}
              autoRead={mediaConfig.voice.autoRead}
              isStreaming={gen.isStreaming}
              mainCharacter={activeCharacter}
              cast={activeSessionCast}
              onChangeGoal={theater.setGoal}
              onChangeTotal={theater.setTotal}
              onChangeDelaySec={theater.setDelaySec}
              onChangeSpeakerId={theater.setSpeakerId}
              onStart={theater.start}
              onStop={() => {
                theater.stop();
                gen.stop();
              }}
              onClose={() => theater.setOpen(false)}
              />
            </Suspense>
          </PanelErrorBoundary>
        </div>
      )}

      <Composer
        value={input}
        onChange={setInput}
        onSend={handleSend}
        isStreaming={gen.isStreaming}
        onStop={gen.stop}
        directiveMode={directiveMode}
        onToggleDirective={() => setDirectiveMode((v) => !v)}
        privateMode={gen.privateMode}
        onTogglePrivate={() => gen.setPrivateMode(!gen.privateMode)}
        diceTrayOpen={diceTrayOpen}
        onToggleDiceTray={() => setDiceTrayOpen((v) => !v)}
        personas={personas}
        activePersona={activePersona}
        onSwitchPersona={(personaId) => updateSessionMeta(activeSession.id, { personaId })}
        character={activeCharacter}
        cast={activeSessionCast}
        replyAsId={gen.replyAsId}
        onChangeReplyAs={gen.setReplyAsId}
        responderName={gen.responder.name}
        voiceInput={voiceInput}
        speechError={speechError}
        onDismissSpeechError={dismissSpeechError}
      />

      {imageTarget && (
        <Suspense fallback={null}>
          <ImageStudio
            open
            title="为这段剧情配图"
            hint={
              imageTarget.direct
                ? 'AI 正在读角色卡和这段剧情来决定镜头、构图与光线；不满意可以自己改，或让它重新分镜。'
                : '已按当前角色外观与这段正文拼好提示词，可以改成你想要的镜头。'
            }
            initialPrompt={imageTarget.prompt}
            direct={imageTarget.direct}
            onSubmit={startImageJob}
            onClose={() => setImageTarget(null)}
            onPick={(image) => {
              setMessageImage(activeSession.id, imageTarget.messageId, image);
              setImageTarget(null);
            }}
          />
        </Suspense>
      )}

      <ImageJobDock
        jobs={imageJobs}
        onAdopt={adoptImageJob}
        onRetry={retryImageJob}
        onDismiss={dismissImageJob}
        onPreview={(image) => setLightbox(image)}
      />

      {lightbox && <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />}

      {sceneStatusOpen && (
        <PanelErrorBoundary>
          <Suspense fallback={null}>
            <SceneStatusDrawer
              open={sceneStatusOpen}
              matchedEntries={liveEntries}
              onClose={() => setSceneStatusOpen(false)}
              onOpenSettings={(tab) => onOpenSettings(tab)}
              onSendDirective={(text) => {
                if (gen.isStreaming) return;
                setSceneStatusOpen(false);
                void gen.send(text, true);
              }}
            />
          </Suspense>
        </PanelErrorBoundary>
      )}

      {storyGraphOpen && (
        <PanelErrorBoundary>
          <Suspense fallback={null}>
            <StoryGraphModal
              open
              onClose={() => setStoryGraphOpen(false)}
              onJumpToMessage={jumpToMessage}
            />
          </Suspense>
        </PanelErrorBoundary>
      )}

      {inspectorOpen && (
        <PanelErrorBoundary>
          <Suspense fallback={null}>
            <ContextInspectorModal
              open
              onClose={() => setInspectorOpen(false)}
              onOpenSettings={(tab) => {
                setInspectorOpen(false);
                onOpenSettings(tab);
              }}
            />
          </Suspense>
        </PanelErrorBoundary>
      )}
    </div>
  );
};
