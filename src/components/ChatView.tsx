import React, { Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store/useAppStore.ts';
import { matchWorldbookEntries, replacePlaceholders } from '../utils/promptBuilder.ts';
import { isLocalBaseUrl } from '../utils/llmClient.ts';
import { readCharacterAffection } from '../utils/affection.ts';
import { parseRollCommand } from '../utils/trpgEngine.ts';
import { resolveEmotionAvatar } from '../utils/emotionSprite.ts';
import { resolveCurrentLocationStatus } from '../utils/locationCard.ts';
import { currencySymbol, formatBalanceTime } from '../utils/balanceFormat.ts';
import { copyText } from '../utils/clipboard.ts';
import { readUiPrefBool, writeUiPref } from '../utils/uiPrefs.ts';
import { useSpeech } from '../hooks/useSpeech.ts';
import { useVoiceDirector } from '../hooks/useVoiceDirector.ts';
import { useTheme } from '../hooks/useTheme.ts';
import { usePricingPhase } from '../hooks/usePricingPhase.ts';
import { useEdgeSwipe } from '../hooks/useEdgeSwipe.ts';
import { useArchiveExtCtxFocus } from '../hooks/useArchiveExtCtxFocus.ts';
import { DemoBanner } from './chat/Banners.tsx';
import type { BubbleVariant } from './chat/MessageItem.tsx';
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
import { resolveVisibleActions } from '../utils/messageActionBar.ts';
import { useAnchorScrollEffect, useMessageHistoryWindow } from './chat/useMessageHistoryWindow.ts';
import { useSceneAudio } from './chat/useSceneAudio.ts';
import { useSceneScan } from './chat/useSceneScan.ts';
import { resolveMessageSpeaker } from './chat/messageSpeaker.ts';
import { RECENT_MESSAGE_LIMIT } from '../utils/chatHistoryView.ts';
import type { SettingsTab } from './chat/types.ts';
import type { ChatMessage, Character, MessageImage } from '../types/index.ts';
import { composeVisibleTo } from '../utils/worldState.ts';
import { resolveBackdropUrl } from '../utils/backdropPrefs.ts';
import { useChatWorkbenchEvents } from './chat/useChatWorkbenchEvents.ts';
import { useDrafts } from './chat/useDrafts.ts';
import { lazyWithRetry } from './ui/lazyRetry.ts';
const ChatStageLayer = lazyWithRetry(() =>
  import('./chat/ChatOverlays.tsx').then((m) => ({ default: m.ChatStageLayer }))
);
const ChatOverlays = lazyWithRetry(() =>
  import('./chat/ChatOverlays.tsx').then((m) => ({ default: m.ChatOverlays }))
);
// 顶栏 / 舞台层 / 底部浮层都属于「首屏之后马上要、但晚几百毫秒也无所谓」的大块，按需加载
const TopBar = lazyWithRetry(() => import('./chat/TopBar.tsx').then((m) => ({ default: m.TopBar })));
const SceneStatusBar = lazyWithRetry(() => import('./chat/SceneStatusBar.tsx').then((m) => ({ default: m.SceneStatusBar })));

interface ChatViewProps {
  onOpenSessions: () => void;
  onOpenSettings: (tab?: SettingsTab, anchor?: string, opts?: { autoProbe?: boolean; openWizard?: boolean }) => void;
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
  // 点手机端扩展状态胶囊：若档案还关着先打开，再交给抽屉定位到对应 ext_ctx 变量
  const { extCtxFocusKey, openExtCtx, clearExtCtxFocus } = useArchiveExtCtxFocus(archiveOpen, toggleArchive);
  // 手机端单手操作：界面任意位置右滑开存档列表，左滑开本场档案（避开系统边缘返回手势）
  const chatRootRef = useEdgeSwipe<HTMLDivElement>({
    enabled: !archiveOpen,
    mode: 'any',
    onSwipeFromLeft: onOpenSessions,
    onSwipeFromRight: toggleArchive,
  });
  const [storyGraphOpen, setStoryGraphOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  const [locationCardOpen, setLocationCardOpen] = useState<boolean>(() =>
    readUiPrefBool('starlore-location-card-open', false)
  );
  const toggleLocationCard = useCallback((next?: boolean) => {
    setLocationCardOpen((prev) => {
      const target = typeof next === 'boolean' ? next : !prev;
      writeUiPref('starlore-location-card-open', target ? 'true' : 'false');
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
      // 同名导入的配角会被重命名为「林小满（2）」，比对时兼容（N）后缀
      const byName = activeSessionCast.find((c) => { const n = c.name.trim().toLowerCase(); return n === lower || n.replace(/（\d+）$/, '') === lower; });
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

  /** 每个存档独立的草稿（内存 + 本机草稿保护，见 chat/useDrafts）：切存档回来还能接着写 */
  const { setDrafts, input, setInput } = useDrafts(activeSession.id);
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
  const imageJobs = useChatImageJobs({
    activeSession,
    activeCharacter,
    activeSessionCast,
    activeWorldbook,
    personas,
    apiConfig,
    imageConfig: mediaConfig.image,
    setMessageImage,
  });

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

  const theater = useTheaterAutoPlay({
    sessionId: activeSession.id,
    isStreaming: gen.isStreaming,
    speakingId,
    speechLoadingId,
    stepTheaterTurn: gen.stepTheaterTurn,
  });

  const handleToggleView = useCallback(
    (view: string) => {
      if (view === 'storyGraph') setStoryGraphOpen(true);
      else if (view === 'theater') theater.setOpen((v) => !v);
    },
    [theater]
  );
  const handleChatFindRequest = useCallback((query: string) => {
    setFindQuery(query);
    setFindOpen(true);
  }, []);

  const { backdrop, viewport } = useChatWorkbenchEvents({
    sessionId: activeSession.id,
    setDraft: setDrafts,
    inputRef,
    onToggleView: handleToggleView,
    onChatFindRequest: handleChatFindRequest,
  });
  const activeBackdropUrl = useMemo(
    () => resolveBackdropUrl(backdrop, viewport.w, viewport.h),
    [backdrop, viewport.w, viewport.h]
  );
  const [failedBackdropUrl, setFailedBackdropUrl] = useState<string | null>(null);
  const visibleBackdropUrl =
    activeBackdropUrl && activeBackdropUrl !== failedBackdropUrl ? activeBackdropUrl : undefined;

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
    openImageStudio: imageJobs.openImageStudio,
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

  const onOpenApiSettingsStable = useCallback(() => onOpenSettings('api', 'api-connection'), [onOpenSettings]);
  const onOpenTimeoutSettingsStable = useCallback(() => onOpenSettings('api', 'api-generation'), [onOpenSettings]);
  // 操作条顺序算一次就复用，避免每条消息各自解析偏好
  const actionOrder = useMemo(() => resolveVisibleActions(actionBarPrefs), [actionBarPrefs]);
  const listActions = useMemo(
    () => ({ ...messageActions, onOpenApiSettings: onOpenApiSettingsStable, onOpenTimeoutSettings: onOpenTimeoutSettingsStable }),
    [messageActions, onOpenApiSettingsStable, onOpenTimeoutSettingsStable]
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
  const balanceChip = balance && balance.baseUrl === apiConfig.baseUrl && !isLocalBaseUrl(apiConfig.baseUrl) ? balance.items[0] : null;

  const { chip: pricingChip } = usePricingPhase(apiConfig);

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
    <div ref={chatRootRef} className="relative flex h-dvh w-full min-w-0 flex-col overflow-x-clip bg-surface" style={{ height: 'var(--app-vv-h, 100dvh)' }}>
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
      <Suspense fallback={<div className="h-12 shrink-0 border-b border-line bg-surface" />}>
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
        onToggleAutoRead={() => updateMediaConfig({ voice: { autoRead: !mediaConfig.voice.autoRead } })}
        bgmOn={bgmOn}
        onToggleBgm={toggleBgm}
        demoMode={gen.demoMode}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenSessions={onOpenSessions}
        onOpenSettings={(tab) => onOpenSettings(tab)}
        onOpenStoryGraph={() => setStoryGraphOpen(true)}
        onOpenRoom={onOpenRoom}
        theaterActive={theater.remaining !== 0 || theater.open}
        onToggleTheater={() => theater.setOpen((v) => !v)}
        vnMode={activeSession.stageMode === 'vn'}
        onToggleVnMode={() => updateSessionMeta(activeSession.id, { stageMode: activeSession.stageMode === 'vn' ? 'chat' : 'vn' })}
        onOpenWorkbench={onOpenWorkbench}
        onOpenChatFind={() => setFindOpen((v) => !v)}
        showMenuButton={showMenuButton}
        leadingExtra={leadingExtra}
      />
      </Suspense>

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

      <Suspense fallback={<div className="h-8 shrink-0 border-b border-line bg-surface/85" />}><SceneStatusBar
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
        variables={activeSession.variables} onOpenExtCtx={openExtCtx}
      /></Suspense>

      <Suspense fallback={null}>
      <ChatStageLayer
        stageOpen={stageOpen}
        onCloseStage={() => setStageOpen(false)}
        stageCharacter={stageCharacter}
        lastAssistantText={lastAssistantText}
        mainAffectionMood={mainAffection.mood}
        speakingId={speakingId}
        onOpenSettings={onOpenSettings}
      />
      </Suspense>

      {gen.demoMode && (
        <DemoBanner baseUrl={apiConfig.baseUrl} onOpenSettings={onOpenSettings} />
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
            isLocalBaseUrl: isLocalBaseUrl(apiConfig.baseUrl),
            firstTokenTimeoutSec: apiConfig.firstTokenTimeoutSec,
            stoppedMsgId: gen.stoppedNotice?.msgId ?? null,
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
          onOpenArchive={toggleArchive}
        />
      </div>

      <Suspense fallback={null}>
      <ChatOverlays
        gen={gen}
        theater={theater}
        replySuggest={replySuggest}
        imageJobs={imageJobs}
        speechError={speechError}
        onDismissSpeechError={dismissSpeechError}
        input={input}
        setInput={setInput}
        onSend={handleSend}
        directiveMode={directiveMode}
        onToggleDirective={() => setDirectiveMode((v) => !v)}
        lightbox={lightbox}
        onCloseLightbox={() => setLightbox(null)}
        onPreviewImage={setLightbox}
        archiveOpen={archiveOpen}
        toggleArchive={toggleArchive}
        archiveFocusKey={extCtxFocusKey} onArchiveFocusConsumed={clearExtCtxFocus}
        dockSlotEl={dockSlotEl}
        dockHeaderExtra={dockHeaderExtra}
        storyGraphOpen={storyGraphOpen}
        onCloseStoryGraph={() => setStoryGraphOpen(false)}
        onJumpToMessage={handleJumpToMessage}
        inspectorOpen={inspectorOpen}
        onCloseInspector={() => setInspectorOpen(false)}
        onOpenInspector={() => setInspectorOpen(true)}
        paused={paused}
        isEditing={!!editingMsgId}
        liveEntries={liveEntries}
        pinToBottom={pinToBottom}
        onOpenSettings={onOpenSettings}
        contentFullWidth={contentFullWidth}
      />
      </Suspense>
    </div>
  );
};
