import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Heart } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import {
  matchWorldbookEntries,
  replacePlaceholders,
  resolveOpeningName,
  resolveSceneMode,
} from '../utils/promptBuilder';
import { isLocalBaseUrl } from '../utils/llmClient';
import { stripNpcMarkers } from '../utils/npcCast';
import { stripPlotProgress } from '../utils/plotPlan';
import { stripStreamingVariableTags } from '../utils/macroEngine';
import { readCharacterAffection } from '../utils/affection';
import { applyTextRules } from '../utils/regexRules';
import { bgmPlayer } from '../utils/bgmPlayer';
import { resolveEmotionAvatar } from '../utils/emotionSprite';
import { currencySymbol, formatBalanceTime } from '../utils/balanceClient';
import { copyText } from '../utils/clipboard';
import {
  buildImagePrompt,
  formatMediaError,
  generateImage,
  sceneTextForImage,
} from '../utils/mediaClient';
import { uid } from '../utils/id';
import { directSceneImage, type SceneDirection } from '../utils/mediaDirector';
import { useSpeech } from '../hooks/useSpeech';
import { useVoiceDirector } from '../hooks/useVoiceDirector';
import { useVoiceInput } from '../hooks/useVoiceInput';
import { useAutoCardRefine } from '../hooks/useAutoCardRefine';
import { useAutoSummary } from '../hooks/useAutoSummary';
import { useTheme } from '../hooks/useTheme';
import { ImageLightbox } from './MessageImage';
import { ImageJobDock, type ImageJob } from './ImageJobDock';

const ImageStudio = lazy(() =>
  import('./ImageStudio').then((m) => ({ default: m.ImageStudio }))
);
import { Badge, Button } from './ui';
import { SceneStatusDrawer } from './SceneStatusDrawer';
import { TopBar } from './chat/TopBar';
import {
  DemoBanner,
  LiveWorldbookStrip,
  NoticeStack,
} from './chat/Banners';
import { MessageItem, type BubbleVariant } from './chat/MessageItem';
import { Composer } from './chat/Composer';
import { useChatGeneration } from './chat/useChatGeneration';
import { useChatScroll } from './chat/useChatScroll';
import type { SettingsTab } from './chat/types';
import type { ChatMessage, Character, MessageImage } from '../types';

interface ChatViewProps {
  onOpenSessions: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  /** 宽屏常驻侧栏时不需要汉堡按钮 */
  showMenuButton?: boolean;
  /** 设置/会话抽屉等弹层打开时暂停自动优化角色卡 */
  paused?: boolean;
}

export const ChatView: React.FC<ChatViewProps> = ({
  onOpenSessions,
  onOpenSettings,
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
    branchSessionFromMessage,
    updateSessionMeta,
    balance,
    storageError,
    textRules,
  } = useAppStore();

  const { theme, toggleTheme } = useTheme();
  const [bgmOn, setBgmOn] = useState(false);
  const [sceneStatusOpen, setSceneStatusOpen] = useState(false);
  /** 长对话分页：按存档记录展开条数，默认只渲染最近 50 条，避免长对话卡顿 */
  const [visibleLimits, setVisibleLimits] = useState<Record<string, number>>({});
  const visibleLimit = visibleLimits[activeSession.id] ?? 50;

  const mainAffection = useMemo(
    () => readCharacterAffection(activeSession.variables, activeCharacter.name, activeCharacter),
    [activeSession.variables, activeCharacter]
  );

  const lastAssistantText = useMemo(() => {
    const msgs = activeSession.messages;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].role === 'assistant') return msgs[i].content;
    }
    return '';
  }, [activeSession.messages]);

  const activeBgmUrl = activeCharacter.bgmUrl || activeWorldbook?.bgmUrl;
  useEffect(() => {
    if (bgmOn) {
      bgmPlayer.start(activeBgmUrl);
    }
  }, [bgmOn, activeBgmUrl]);

  useEffect(() => () => bgmPlayer.stop(), []);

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
  /** 正在为哪条消息配图（附默认提示词 + 交给 AI 分镜的入口） */
  const [imageTarget, setImageTarget] = useState<{
    messageId: string;
    prompt: string;
    direct?: () => Promise<SceneDirection>;
  } | null>(null);
  /** 后台配图任务：关掉生图工作台也继续跑，跑完在右下角提醒 */
  const [imageJobs, setImageJobs] = useState<ImageJob[]>([]);
  const imageAborts = useRef<Map<string, AbortController>>(new Map());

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
  const { scrollRef, showJumpToBottom, handleScroll, scrollToBottom, pinToBottom } =
    useChatScroll({
      sessionId: activeSession.id,
      messageCount: activeSession.messages.length,
      lastContent: lastMessageContent,
    });

  // 切存档时把正在朗读的停掉，避免串场
  useEffect(() => {
    stopSpeech();
  }, [activeSession.id, stopSpeech]);

  // 边打字边预览会激活哪些世界书条目，不用等生成完才知道
  const liveEntries = useMemo(() => {
    const recent = activeSession.messages.slice(-6).map((m) => m.content).join('\n');
    return matchWorldbookEntries(activeWorldbook, `${recent}\n${input}`);
  }, [activeSession.messages, activeWorldbook, input]);

  const handleSend = () => {
    const text = input.trim();
    if (!text || gen.isStreaming) return;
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

  /**
   * 生图动辄十几二十秒，让用户守着弹窗不现实：提交后立刻关掉工作台，
   * 任务在内存里继续跑，完成或失败都在右下角浮一张卡片。
   */
  const runImageJob = useCallback(
    (job: ImageJob) => {
      const controller = new AbortController();
      imageAborts.current.set(job.id, controller);
      void generateImage({
        image: mediaConfig.image,
        apiConfig,
        prompt: job.prompt,
        size: job.size,
        signal: controller.signal,
      })
        .then((image) => {
          setImageJobs((prev) =>
            prev.map((item) => (item.id === job.id ? { ...item, status: 'done', image } : item))
          );
        })
        .catch((err) => {
          if ((err as Error)?.name === 'AbortError') return;
          const friendly = formatMediaError(err, 'image');
          setImageJobs((prev) =>
            prev.map((item) =>
              item.id === job.id
                ? { ...item, status: 'error', error: `${friendly.title}：${friendly.hint}` }
                : item
            )
          );
        })
        .finally(() => {
          imageAborts.current.delete(job.id);
        });
    },
    [apiConfig, mediaConfig.image]
  );

  const startImageJob = useCallback(
    ({ prompt, size }: { prompt: string; size: string }) => {
      if (!imageTarget) return;
      const job: ImageJob = {
        id: uid('imgjob'),
        sessionId: activeSession.id,
        sessionTitle: activeSession.title,
        messageId: imageTarget.messageId,
        prompt,
        size,
        status: 'running',
      };
      // 最多同时挂 3 张，新任务挤掉最旧的，免得堆满屏幕
      setImageJobs((prev) => [...prev.slice(-2), job]);
      setImageTarget(null);
      runImageJob(job);
    },
    [activeSession.id, activeSession.title, imageTarget, runImageJob]
  );

  /** 这条消息的主人公：决定生图用谁的外貌、朗读用谁的音色 */
  const imageSubjectFor = (msg: ChatMessage) => {
    if (msg.speakerId && msg.speakerName) {
      const cast = activeSessionCast.find((c) => c.id === msg.speakerId);
      if (cast) {
        return {
          name: cast.name,
          description: [cast.appearance, cast.tagline, cast.personality]
            .filter(Boolean)
            .join('；'),
        };
      }
      const persona = personas.find((p) => p.id === msg.speakerId);
      if (persona) return { name: persona.name, description: persona.description };
      return { name: msg.speakerName, description: '' };
    }
    return {
      name: activeCharacter.name,
      description: [
        activeCharacter.appearance,
        activeCharacter.tagline,
        activeCharacter.personality,
      ]
        .filter(Boolean)
        .join('；'),
    };
  };

  /** 这条消息是哪个角色在说：决定朗读/配图用哪张角色卡 */
  const characterForMessage = (msg: ChatMessage): Character | null => {
    if (msg.speakerId) {
      // 面具发言没有角色卡，落回全局默认声音
      return activeSessionCast.find((c) => c.id === msg.speakerId) ?? null;
    }
    return activeCharacter;
  };

  const openImageStudio = (msg: ChatMessage, content: string) => {
    const index = activeSession.messages.findIndex((m) => m.id === msg.id);
    const previousText =
      index > 0 ? activeSession.messages[index - 1]?.content.trim() : undefined;
    setImageTarget({
      messageId: msg.id,
      // 先给一份同步拼好的草稿，打开就能看到；AI 分镜回来后再替换
      prompt: buildImagePrompt({
        subject: imageSubjectFor(msg),
        scene: sceneTextForImage(content),
        stylePrompt: mediaConfig.image.stylePrompt,
      }),
      direct: mediaConfig.image.autoPrompt
        ? (fresh?: boolean) =>
            directSceneImage({
              character: characterForMessage(msg) ?? activeCharacter,
              text: content,
              previousText,
              worldbook: activeWorldbook,
              stylePrompt: mediaConfig.image.stylePrompt,
              apiConfig,
              fresh,
            })
        : undefined,
    });
  };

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

  const actionsRef = useRef({
    saveEdit,
    openImageStudio,
    handleSpeak,
    pinToBottom,
    regenerate: gen.regenerate,
    continueWriting: gen.continueWriting,
    switchMessageSwipe,
    branchSessionFromMessage,
    deleteMessage,
    sessionId: activeSession.id,
  });
  useEffect(() => {
    actionsRef.current = {
      saveEdit,
      openImageStudio,
      handleSpeak,
      pinToBottom,
      regenerate: gen.regenerate,
      continueWriting: gen.continueWriting,
      switchMessageSwipe,
      branchSessionFromMessage,
      deleteMessage,
      sessionId: activeSession.id,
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
    actionsRef.current.pinToBottom();
    void actionsRef.current.regenerate(msgId);
  }, []);
  const onContinueStable = useCallback((msgId: string) => {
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

  const sceneMode = resolveSceneMode(activeSession);
  const openingId =
    activeSession.messages[0]?.role === 'assistant' ? activeSession.messages[0].id : null;

  // 场景里出现过的说话人（含当前面具）
  const speakerNames = (() => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const m of activeSession.messages) {
      if (m.kind === 'directive' || m.role !== 'user' || !m.personaId) continue;
      if (seen.has(m.personaId)) continue;
      seen.add(m.personaId);
      names.push(m.personaName || activePersona.name);
    }
    if (!seen.has(activePersona.id)) names.push(activePersona.name);
    return names;
  })();
  const multiSpeaker = sceneMode === 'multi' && speakerNames.length > 1;

  // 只有「单线隔离」模式才会把其他面具的发言挡在上下文外
  const isIsolated = (m: ChatMessage) =>
    sceneMode === 'solo' &&
    m.kind !== 'directive' &&
    m.id !== openingId &&
    !!m.personaId &&
    m.personaId !== activePersona.id;
  const isolatedMessages = activeSession.messages.filter(isIsolated);
  const isolatedCount = isolatedMessages.length;
  const isolatedNames = Array.from(
    new Set(isolatedMessages.map((m) => m.personaName).filter(Boolean) as string[])
  );
  const openingName = resolveOpeningName(activeSession.messages, activePersona.name, sceneMode);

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

  const displayOf = (msg: ChatMessage) => {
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
    return textRules.length > 0 ? applyTextRules(cleaned, textRules) : cleaned;
  };

  return (
    <div className="relative flex h-dvh w-full flex-col bg-surface">
      <TopBar
        character={activeCharacter}
        avatarOverride={resolveEmotionAvatar(activeCharacter, lastAssistantText)}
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
        showMenuButton={showMenuButton}
      />

      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ink/8 bg-surface/80 px-3 py-1.5 text-xs backdrop-blur-sm">
        <button
          type="button"
          onClick={() => setSceneStatusOpen(true)}
          className="flex min-w-0 items-center gap-2 rounded-full bg-ink/[0.04] px-2.5 py-1 text-left transition hover:bg-ink/[0.08]"
          title="查看本场剧场档案与好感度"
        >
          <Heart className="h-3.5 w-3.5 shrink-0 text-rose-500" />
          {activeSession.trackAffection !== false ? (
            <>
              <span className="truncate font-medium text-ink">{activeCharacter.name}</span>
              <Badge tone={mainAffection.tier.tone}>
                {mainAffection.tier.label} · {mainAffection.score}
              </Badge>
              {mainAffection.mood && (
                <span className="hidden truncate text-[11px] text-muted sm:inline">
                  心情：{mainAffection.mood}
                </span>
              )}
            </>
          ) : (
            <span className="truncate text-muted">好感追踪已暂停</span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {(multiSpeaker || (sceneMode === 'solo' && isolatedCount > 0)) && (
            <button
              type="button"
              onClick={() =>
                updateSessionMeta(activeSession.id, {
                  sceneMode: sceneMode === 'multi' ? 'solo' : 'multi',
                })
              }
              title={
                sceneMode === 'multi'
                  ? `多人同场（${speakerNames.join('、')}），点击切换为单线隔离`
                  : `单线隔离中（已隔离${isolatedNames.length ? `「${isolatedNames.join('、')}」的` : ''} ${isolatedCount} 条），点击切换为多人同场`
              }
              className="rounded-full border border-line bg-raised px-2 py-0.5 text-[11px] text-fg-muted transition hover:border-accent/50 hover:text-fg cursor-pointer"
            >
              {sceneMode === 'multi' ? `同场 ${speakerNames.length}` : `单线 · 隐${isolatedCount}`}
            </button>
          )}
          {activeSessionCast.length > 0 && (
            <button
              type="button"
              onClick={() => onOpenSettings('characters')}
              title={`本场配角：${activeSessionCast.map((c) => c.name).join('、')}`}
              className="hidden rounded-full border border-success-line bg-success-soft px-2 py-0.5 text-[11px] text-success-fg transition hover:brightness-110 sm:inline-flex cursor-pointer"
            >
              配角 {activeSessionCast.length}
            </button>
          )}
          {gen.omittedCount > 0 && (
            <span
              title={`模型仅看最近 ${Math.max(2, apiConfig.contextWindow || 20)} 条及预算内历史，更早 ${gen.omittedCount} 条已由摘要/RAG 接力`}
              className="hidden rounded-full bg-ink/[0.04] px-2 py-0.5 text-[11px] text-fg-subtle md:inline-flex"
            >
              摘要/RAG +{gen.omittedCount}
            </span>
          )}
          <button
            type="button"
            onClick={() => setSceneStatusOpen(true)}
            className="shrink-0 rounded-full px-2 py-0.5 text-[11px] text-muted transition hover:bg-ink/[0.06] hover:text-ink cursor-pointer"
          >
            本场档案
            {liveEntries.length > 0 ? ` · ${liveEntries.length}` : ''}
          </button>
        </div>
      </div>

      {gen.demoMode && (
        <DemoBanner baseUrl={apiConfig.baseUrl} onOpenSettings={(tab) => onOpenSettings(tab)} />
      )}

      {/* 消息区容器：相对定位，使「回到底部」与提示紧贴底部工具区上方而不被长输入框遮挡 */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <main
          ref={scrollRef}
          onScroll={handleScroll}
          aria-label="对话消息"
          className="flex-1 space-y-4 overflow-y-auto px-3 py-4 sm:px-5"
        >
          {activeSession.messages.length > visibleLimit && (
            <div className="flex justify-center pb-1">
              <Button
                size="xs"
                onClick={() =>
                  setVisibleLimits((prev) => ({
                    ...prev,
                    [activeSession.id]: (prev[activeSession.id] ?? 50) + 40,
                  }))
                }
                title="展开更早的历史对话"
              >
                显示更早消息（还有 {activeSession.messages.length - visibleLimit} 条）
              </Button>
            </div>
          )}
          {(() => {
            const total = activeSession.messages.length;
            const startIndex = Math.max(0, total - visibleLimit);
            const slice = activeSession.messages.slice(startIndex);
            return slice.map((msg, localIdx) => {
              const index = startIndex + localIdx;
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
                  onOpenApiSettings={onOpenApiSettingsStable}
                />
              );
            });
          })()}
        </main>

        {/* 翻历史时新内容不抢滚动，改由用户自己决定是否回到底部 */}
        {showJumpToBottom && (
          <Button
            onClick={() => scrollToBottom(true)}
            title="回到最新消息"
            className="absolute bottom-3 right-4 z-20 rounded-full shadow-pop backdrop-blur"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            回到底部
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

      {liveEntries.length > 0 && <LiveWorldbookStrip titles={liveEntries} />}

      <Composer
        value={input}
        onChange={setInput}
        onSend={handleSend}
        isStreaming={gen.isStreaming}
        onStop={gen.stop}
        directiveMode={directiveMode}
        onToggleDirective={() => setDirectiveMode((v) => !v)}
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
        onAdopt={(id) => {
          const job = imageJobs.find((item) => item.id === id);
          if (!job?.image) return;
          setMessageImage(job.sessionId, job.messageId, job.image);
          setImageJobs((prev) => prev.filter((item) => item.id !== id));
        }}
        onRetry={(id) => {
          const job = imageJobs.find((item) => item.id === id);
          if (!job) return;
          const next: ImageJob = {
            ...job,
            status: 'running',
            image: undefined,
            error: undefined,
          };
          setImageJobs((prev) => prev.map((item) => (item.id === id ? next : item)));
          runImageJob(next);
        }}
        onDismiss={(id) => {
          imageAborts.current.get(id)?.abort();
          imageAborts.current.delete(id);
          setImageJobs((prev) => prev.filter((item) => item.id !== id));
        }}
        onPreview={(image) => setLightbox(image)}
      />

      {lightbox && <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />}

      <SceneStatusDrawer
        open={sceneStatusOpen}
        matchedEntries={liveEntries}
        onClose={() => setSceneStatusOpen(false)}
        onOpenSettings={(tab) => onOpenSettings(tab)}
      />
    </div>
  );
};
