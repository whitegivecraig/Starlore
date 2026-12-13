import React, { Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ScrollText, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore.ts';
import { matchWorldbookEntries, replacePlaceholders } from '../utils/promptBuilder.ts';
import { isLocalBaseUrl } from '../utils/llmClient.ts';
import { readCharacterAffection } from '../utils/affection.ts';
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
import { usePricingPhase } from '../hooks/usePricingPhase.ts';
import { buildPeakOffPeakChip } from '../utils/pricingClock.ts';
import { ImageLightbox } from './MessageImage.tsx';
import { ImageJobDock } from './ImageJobDock.tsx';
import { PanelErrorBoundary } from './ErrorBoundary.tsx';
import { lazyWithRetry } from '../utils/lazyRetry.ts';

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
// PC 右侧停靠栏复用同一份内容，只是外壳从抽屉换成常驻列
const SceneStatusBody = lazyWithRetry(() =>
  import('./SceneStatusDrawer.tsx').then((m) => ({ default: m.SceneStatusBody }))
);
import { TopBar } from './chat/TopBar.tsx';
import { SceneStatusBar } from './chat/SceneStatusBar.tsx';
import {
  DemoBanner,
  LiveWorldbookStrip,
  NoticeStack,
} from './chat/Banners.tsx';
import { getSidecarHintReason } from '../utils/sidecarHint.ts';
import type { BubbleVariant } from './chat/MessageItem.tsx';
import { Composer } from './chat/Composer.tsx';
import { LocationCard } from './chat/LocationCard.tsx';
import { MessageList } from './chat/MessageList.tsx';
import { ChatFindBar } from './chat/ChatFindBar.tsx';
import { useChatFind } from './chat/useChatFind.ts';
import { useChatGeneration } from './chat/useChatGeneration.ts';
import { useChatImageJobs } from './chat/useChatImageJobs.ts';
import { useChatScroll } from './chat/useChatScroll.ts';
import { useTheaterAutoPlay } from './chat/useTheaterAutoPlay.ts';
import { useMessageActions } from './chat/useMessageActions.ts';
import { useMessageDisplay } from './chat/useMessageDisplay.ts';
import { useReplySuggestions } from './chat/useReplySuggestions.ts';
import { ReplySuggestBar } from './chat/ReplySuggestBar.tsx';
import { resolveVisibleActions } from '../utils/messageActionBar.ts';
import { useAnchorScrollEffect, useMessageHistoryWindow } from './chat/useMessageHistoryWindow.ts';
import { useSceneAudio } from './chat/useSceneAudio.ts';
import { useSceneScan } from './chat/useSceneScan.ts';
import { resolveMessageSpeaker } from './chat/messageSpeaker.ts';
import { RECENT_MESSAGE_LIMIT } from '../utils/chatHistoryView.ts';
import type { SettingsTab } from './chat/types.ts';
import type { ChatMessage, Character, MessageImage } from '../types/index.ts';
import {
  CHAT_FIND_REQUEST_EVENT,
  ROOM_DIRECTIVE_EVENT,
  TOGGLE_VIEW_EVENT,
  type RoomDirectiveDetail,
} from '../utils/workbenchEvents.ts';
import { composeVisibleTo } from '../utils/worldState.ts';
import {
  BACKDROP_CHANGE_EVENT,
  readBackdropConfig,
  resolveBackdropUrl,
  type BackdropConfig,
} from '../utils/backdropPrefs.ts';

interface ChatViewProps {
  onOpenSessions: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  /** 打开 AI 管家 / 内置手册工作台 */
  onOpenWorkbench?: () => void;
  /** 打开联机同房跑团面板 */
  onOpenRoom?: () => void;
  /** 宽屏常驻侧栏时不需要汉堡按钮 */
  showMenuButton?: boolean;
  /** 设置/会话抽屉等弹层打开时暂停自动优化角色卡 */
  paused?: boolean;
  /**
   * 本场档案开关（受控）：PC 端由 App 的右侧停靠栏状态驱动，窄屏由抽屉状态驱动。
   * 不传时退回组件内部状态，保持旧行为。
   */
  archiveOpen?: boolean;
  onToggleArchive?: () => void;
  /** 右侧停靠栏的挂载点元素；给了就把档案内容 portal 进去，而不是走抽屉 */
  dockSlotEl?: HTMLElement | null;
  /** 顶栏左侧插槽：宽屏多列布局时的拖拽排序把手 */
  leadingExtra?: React.ReactNode;
  /** 停靠栏标题左侧插槽：同上，用于「本场剧场档案」列 */
  dockHeaderExtra?: React.ReactNode;
  /** 只有聊天一列（档案栏关闭）时消息区铺满整列宽度 */
  contentFullWidth?: boolean;
}

export const ChatView: React.FC<ChatViewProps> = ({
  onOpenSessions,
  onOpenSettings,
  onOpenWorkbench,
  onOpenRoom,
  showMenuButton = true,
  paused = false,
  archiveOpen: archiveOpenProp,
  onToggleArchive,
  dockSlotEl = null,
  leadingExtra,
  dockHeaderExtra,
  contentFullWidth = false,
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
    actionBarPrefs,
  } = useAppStore();

  const { theme, toggleTheme } = useTheme();
  const [stageOpen, setStageOpen] = useState(false);
  // 档案面板：优先用外部受控状态（App 统一管理 PC 停靠栏 / 窄屏抽屉）
  const [internalArchiveOpen, setInternalArchiveOpen] = useState(false);
  const archiveOpen = archiveOpenProp ?? internalArchiveOpen;
  const toggleArchive = useCallback(() => {
    if (onToggleArchive) onToggleArchive();
    else setInternalArchiveOpen((v) => !v);
  }, [onToggleArchive]);
  // 停靠列与 ChatView 同批提交，容器元素由 App 通过 ref 回调直接传入，渲染期即可拿到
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

  // BGM / 声景 / 前后台闸门统一收在 useSceneAudio，本组件只关心开关与当前曲目
  const { bgmOn, toggleBgm } = useSceneAudio({
    worldState: activeSession.worldState,
    character: activeCharacter,
    worldbook: activeWorldbook,
    mood: mainAffection.mood,
  });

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
  /** 当前存档内的聊天记录检索：展开状态与查询词 */
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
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

  // 接话选项：卡壳时让 AI 给几条玩家视角的候选，点选只填入输入框
  const replySuggest = useReplySuggestions({
    character: activeCharacter,
    persona: activePersona,
    messages: activeSession.messages,
    demoMode: gen.demoMode,
  });
  const { close: closeReplySuggest } = replySuggest;
  useEffect(() => {
    if (gen.isStreaming) closeReplySuggest();
    // close 是稳定回调，只在开始生成时收起旧候选
  }, [gen.isStreaming, closeReplySuggest]);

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

  // 联机房间：host 收到 guest 指令后填进输入框待 DM 编辑（不自动发送）
  useEffect(() => {
    const onDirective = (e: Event) => {
      const detail = (e as CustomEvent<RoomDirectiveDetail>).detail;
      if (!detail?.text) return;
      const text = detail.characterName
        ? `[${detail.characterName}] ${detail.text}`
        : detail.authorName
          ? `${detail.authorName}：${detail.text}`
          : detail.text;
      const current = inputRef.current;
      const joiner = !current || /[\s\n]$/.test(current) ? '' : '\n';
      const next = `${current}${joiner}${text}`;
      setDrafts((prev) => (prev[activeSession.id] === next ? prev : { ...prev, [activeSession.id]: next }));
    };
    window.addEventListener(ROOM_DIRECTIVE_EVENT, onDirective);
    return () => window.removeEventListener(ROOM_DIRECTIVE_EVENT, onDirective);
  }, [activeSession.id]);

  const theater = useTheaterAutoPlay({
    sessionId: activeSession.id,
    isStreaming: gen.isStreaming,
    speakingId,
    speechLoadingId,
    stepTheaterTurn: gen.stepTheaterTurn,
  });

  // 自动优化角色卡：空闲后 / 剧情累积较长时，按新对话微调当前角色与登场人物
  const autoPaused =
    paused ||
    !!editingMsgId ||
    !!imageTarget ||
    !!lightbox ||
    voiceInput.recording ||
    theater.remaining !== 0;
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

  const {
    historyView,
    messageRange,
    renderKey,
    resetHistoryView,
    loadEarlierMessages,
    jumpToMessage,
    returnToLatest,
  } = useMessageHistoryWindow({
    sessionId: activeSession.id,
    messages: activeSession.messages,
  });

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

  useAnchorScrollEffect(historyView, scrollRef);

  const showCollapse =
    historyView.mode === 'anchor' ||
    (historyView.mode === 'recent' && historyView.limit > RECENT_MESSAGE_LIMIT);

  /** 加载更早消息：先记录滚动基准，插入后保持眼前消息不跳动 */
  const handleLoadEarlier = useCallback(() => {
    holdScrollAnchor();
    loadEarlierMessages();
  }, [holdScrollAnchor, loadEarlierMessages]);

  const handleReturnToLatest = useCallback(() => {
    returnToLatest();
    scrollToBottom(true);
  }, [returnToLatest, scrollToBottom]);

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      releaseFollow();
      jumpToMessage(messageId);
    },
    [releaseFollow, jumpToMessage]
  );

  // 切存档时把正在朗读停掉，避免串场
  useEffect(() => {
    stopSpeech();
  }, [activeSession.id, stopSpeech]);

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

  const messageActions = useMessageActions({
    sessionId: activeSession.id,
    saveEdit,
    openImageStudio,
    handleSpeak,
    pinToBottom,
    resetHistoryView,
    regenerate: gen.regenerate,
    continueWriting: gen.continueWriting,
    suggestReplies: () => {
      if (gen.isStreaming) return;
      pinToBottom();
      void replySuggest.request();
    },
    switchMessageSwipe,
    branchSessionFromMessage,
    deleteMessage,
    toggleMessageVisibility,
    applyVisibility: setMessageVisibility,
    openLightbox: setLightbox,
  });

  const onOpenApiSettingsStable = useCallback(() => onOpenSettings('api'), [onOpenSettings]);
  // 操作条顺序算一次就复用，避免每条消息各自解析偏好
  const actionOrder = useMemo(() => resolveVisibleActions(actionBarPrefs), [actionBarPrefs]);
  const listActions = useMemo(
    () => ({ ...messageActions, onOpenApiSettings: onOpenApiSettingsStable }),
    [messageActions, onOpenApiSettingsStable]
  );

  // 说话人 / 隔离统计 / 知情候选：全量历史扫描统一收在 useSceneScan（内部已延迟到空闲帧）
  const {
    sceneMode,
    openingId,
    deferredMessages,
    isIsolated,
    visibilityCandidates,
    speakerNames,
    multiSpeaker,
    isolatedCount,
    isolatedNames,
    openingName,
  } = useSceneScan({
    session: activeSession,
    activeCharacter,
    activePersona,
    cast: activeSessionCast,
  });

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

  // 顶栏余额速览：只显示与当前接口匹配、且不是本地服务的查询结果
  const balanceChip =
    balance && balance.baseUrl === apiConfig.baseUrl && !isLocalBaseUrl(apiConfig.baseUrl)
      ? balance.items[0]
      : null;

  const { pricing, phase } = usePricingPhase(apiConfig);

  /**
   * 顶栏峰谷速览：谷时直接亮折扣与剩余时间；峰时只在两小时内要进谷时才提示，
   * 其余时间整块不渲染，避免顶栏常驻一条「原价」噪音。
   */
  const pricingChip = useMemo(
    () => (pricing && phase ? buildPeakOffPeakChip(pricing, phase) : null),
    [pricing, phase]
  );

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

  const { displayOf } = useMessageDisplay({
    openingId,
    characterName: activeCharacter.name,
    openingName,
    textRules,
  });

  // 当前存档内的聊天记录检索：输入即搜，命中消息高亮，逐条跳转
  const find = useChatFind({
    open: findOpen,
    query: findQuery,
    messages: activeSession.messages,
    displayOf,
    jumpToMessage,
    releaseFollow,
  });

  // 存档面板点击「消息正文命中」的会话时，带着查询词过来直接开搜
  useEffect(() => {
    const onRequest = (e: Event) => {
      const q = (e as CustomEvent<string>).detail;
      if (typeof q !== 'string' || !q.trim()) return;
      setFindQuery(q.trim());
      setFindOpen(true);
    };
    window.addEventListener(CHAT_FIND_REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(CHAT_FIND_REQUEST_EVENT, onRequest);
  }, []);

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

  /** 开场白后的一键破冰：跑团模式下多给一条「搜寻线索」 */
  const icebreakers = useMemo(
    () => [
      '*环顾四周，打量眼前的情景*',
      '“你好，能聊聊这里刚刚发生了什么吗？”',
      ...(activeSession.plot?.trpgPreset && activeSession.plot.trpgPreset !== 'none'
        ? ['*仔细搜寻周围的线索，看看有什么异常*']
        : []),
    ],
    [activeSession.plot]
  );

  /**
   * 可切换的开场白：默认开场白 + 酒馆卡里的备用开场白（alternate_greetings）。
   * 以前备用开场白只能在角色编辑器里媡一道替换 firstMessage，聊天界面没有入口，导入了等于没用。
   */
  const openingGreetings = useMemo(() => {
    const list = [activeCharacter.firstMessage, ...(activeCharacter.alternateGreetings ?? [])]
      .map((text) => (text ?? '').trim())
      .filter(Boolean);
    return Array.from(new Set(list));
  }, [activeCharacter.firstMessage, activeCharacter.alternateGreetings]);

  const handlePickOpening = useCallback(
    (text: string) => {
      const opening = activeSession.messages[0];
      if (!opening || opening.role !== 'assistant') return;
      // 只在还没聊过时允许换，避免把已经开始的剧情换掉；rawContent 保留 {{user}} 占位符，切面具时还能重渲染
      if (activeSession.messages.length !== 1) return;
      const raw = text.trim();
      if (!raw || raw === (opening.rawContent ?? opening.content)) return;
      updateMessageContent(
        activeSession.id,
        opening.id,
        replacePlaceholders(raw, activeCharacter.name, activePersona.name),
        false,
        { rawContent: raw }
      );
    },
    [
      activeSession.id,
      activeSession.messages,
      activeCharacter.name,
      activePersona.name,
      updateMessageContent,
    ]
  );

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
        pricing={pricingChip}
        autoRead={mediaConfig.voice.autoRead}
        onToggleAutoRead={() =>
          updateMediaConfig({ voice: { autoRead: !mediaConfig.voice.autoRead } })
        }
        bgmOn={bgmOn}
        onToggleBgm={toggleBgm}
        demoMode={gen.demoMode}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenSessions={onOpenSessions}
        onOpenSettings={(tab) => onOpenSettings(tab)}
        onOpenStoryGraph={() => setStoryGraphOpen(true)}
        onOpenRoom={onOpenRoom}
        theaterActive={theater.remaining !== 0}
        onToggleTheater={() => theater.setOpen((v) => !v)}
        onOpenWorkbench={onOpenWorkbench}
        onOpenChatFind={() => setFindOpen((v) => !v)}
        showMenuButton={showMenuButton}
        leadingExtra={leadingExtra}
      />

      {findOpen && (
        <ChatFindBar
          query={findQuery}
          onQueryChange={setFindQuery}
          activeIndex={find.activeIndex}
          hitCount={find.outcome.hits.length}
          occurrences={find.outcome.occurrences}
          onStep={find.step}
          onClose={() => setFindOpen(false)}
        />
      )}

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
        onOpenArchive={toggleArchive}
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
        <MessageList
          scrollRef={scrollRef}
          onScroll={handleScroll}
          messages={activeSession.messages}
          messageRange={messageRange}
          historyMode={historyView.mode}
          showCollapse={showCollapse}
          onLoadEarlier={handleLoadEarlier}
          onCollapse={resetHistoryView}
          displayOf={displayOf}
          highlightQuery={findOpen && findQuery.trim() ? findQuery : undefined}
          highlightMessageId={findOpen && findQuery.trim() ? (find.activeHit?.message.id ?? null) : null}
          variantOf={variantOf}
          isIsolated={isIsolated}
          characterName={activeCharacter.name}
          personaName={activePersona.name}
          stream={{
            isStreaming: gen.isStreaming,
            thinkingChars: gen.thinkingChars,
            waitSeconds: gen.waitSeconds,
            finishReasons: gen.finishReasons,
          }}
          editing={{
            id: editingMsgId,
            text: editingText,
            onChange: setEditingText,
            onStart: startEdit,
            onCancel: cancelEdit,
            onSave: messageActions.onSaveEdit,
          }}
          copiedId={copiedId}
          onCopy={handleCopy}
          speakingId={speakingId}
          speechLoadingId={speechLoadingId}
          actions={listActions}
          actionOrder={actionOrder}
          visibilityCandidates={visibilityCandidates}
          showJumpToBottom={showJumpToBottom}
          onReturnToLatest={handleReturnToLatest}
          copyHint={copyHint}
          icebreakers={icebreakers}
          onPickIcebreaker={setInput}
          showIcebreakers={activeSession.messages.length === 1}
          openingGreetings={openingGreetings}
          onPickOpening={handlePickOpening}
          fullWidth={contentFullWidth}
        />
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

      <ReplySuggestBar
        open={replySuggest.open}
        loading={replySuggest.loading}
        items={replySuggest.items}
        error={replySuggest.error}
        demoFallback={replySuggest.demoFallback}
        onPick={(text) => {
          setInput(text);
          replySuggest.close();
        }}
        onRetry={() => void replySuggest.request()}
        onClose={replySuggest.close}
        fullWidth={contentFullWidth}
      />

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
        fullWidth={contentFullWidth}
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

      {archiveOpen && !dockSlotEl && (
        <PanelErrorBoundary>
          <Suspense fallback={null}>
            <SceneStatusDrawer
              open={archiveOpen}
              matchedEntries={liveEntries}
              onClose={toggleArchive}
              onOpenSettings={(tab) => {
                toggleArchive();
                onOpenSettings(tab);
              }}
              onSendDirective={(text) => {
                if (gen.isStreaming) return;
                toggleArchive();
                void gen.send(text, true);
              }}
            />
          </Suspense>
        </PanelErrorBoundary>
      )}

      {/* PC 右侧停靠：内容portal 进 App 提供的列，头尾固定、中间自己滚 */}
      {archiveOpen && dockSlotEl &&
        createPortal(
          <div className="flex h-full min-h-0 flex-col bg-surface">
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                {dockHeaderExtra}
                <ScrollText className="h-4 w-4 text-accent" />
                本场剧场档案
              </h2>
              <button
                type="button"
                onClick={toggleArchive}
                aria-label="收起本场档案"
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-hover hover:text-fg"
              >
                <X className="h-4 w-4" />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <PanelErrorBoundary>
                <Suspense fallback={null}>
                  <SceneStatusBody
                    matchedEntries={liveEntries}
                    onClose={() => {
                      /* 停靠模式下跳到设置页时保持档案栏打开 */
                    }}
                    onOpenSettings={(tab) => onOpenSettings(tab)}
                    onSendDirective={(text) => {
                      if (gen.isStreaming) return;
                      void gen.send(text, true);
                    }}
                  />
                </Suspense>
              </PanelErrorBoundary>
            </div>
          </div>,
          dockSlotEl,
        )}

      {storyGraphOpen && (
        <PanelErrorBoundary>
          <Suspense fallback={null}>
            <StoryGraphModal
              open
              onClose={() => setStoryGraphOpen(false)}
              onJumpToMessage={handleJumpToMessage}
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
