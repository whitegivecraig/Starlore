import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../../store/useAppStore.ts';
import { buildPromptMessages, resolveSceneMode, type Responder } from '../../utils/promptBuilder.ts';
import { formatApiError, isLocalBaseUrl, resolveLocalModel, streamChatCompletion, streamDemoReply } from '../../utils/llmClient.ts';
import { runStreamWithEmptyRetry } from '../../utils/emptyReplyGuard.ts';
import { stripPlotProgress } from '../../utils/plotPlan.ts';
import { stripStreamingVariableTags } from '../../utils/macroEngine.ts';
import { worldMemoryText } from '../../utils/sessionMemory.ts';
import { dedupeContinuation } from '../../utils/continuation.ts';
import { resolveCharacterApiConfig, resolveInnerThoughtEnabled } from '../../utils/directorEngine.ts';
import { composeVisibleTo } from '../../utils/worldState.ts';
import { resolveVariablesBeforeMessage } from '../../store/domains/sessionActions.ts';
import { stripSpeakerMarker } from '../../utils/speakerMarker.ts';
import type { ChatMessage, Character } from '../../types/index.ts';
import {
  buildAutoResponder,
  buildMainResponder,
  createStreamFrameBuffer,
  createWorldEvolver,
  prefetchRagHits,
  requestInnerThought,
  resolveResponderById,
  resolveResponderByName as resolveResponderByNameHelper,
  resolveResponderFromMessage,
  resolveTheaterTurnPlan,
  runSpotlightRelay,
} from './generationHelpers.ts';
import type { SpeechProfile } from '../../hooks/useSpeech.ts';
import { AUTO_REPLY, type GenerationAttempt } from './types.ts';
import { settleTurn, type TurnPostHookDeps } from './turnPipeline.ts';
import { haptic } from '../../utils/haptics.ts';

type Speak = (params: {
  id: string;
  text: string;
  profile?: SpeechProfile | null;
}) => void | Promise<void>;

interface UseChatGenerationOptions {
  /** 自动朗读用；由聊天视图的 useSpeech 提供 */
  speak: Speak;
  /** 朗读前按角色卡解析声音设定；没连上模型时内部会退回关键词规则 */
  resolveVoice?: (character: Character) => Promise<SpeechProfile | null>;
}

/** 聊天的「大脑」：提示词组装、流式请求、重生成 / 续写 / 重试。回合收尾见 turnPipeline.ts，纯逻辑在 generationHelpers.ts。 */
export const useChatGeneration = ({ speak, resolveVoice }: UseChatGenerationOptions) => {
  const {
    activeSession, activeCharacter, activePersona, activeWorldbook, activeSessionCast,
    personas, sessions, characters, summaries, apiConfig, mediaConfig,
    appendMessage, markPlotGoalsDone, updateMessageContent, dropMessageSwipe, deleteMessage,
    updateApiConfig, registerStoryCharacters, registerWorldbookPlaces, updateWorldState,
  } = useAppStore();

  const [isStreaming, setIsStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<{ title: string; hint: string; sessionId: string } | null>(null);
  const [thinkingChars, setThinkingChars] = useState(0);
  /** 首字已等待秒数：本地模型预填充慢时给用户一个「还在跑」的反馈 */
  const [waitSeconds, setWaitSeconds] = useState(0);
  /** 用户手动停止后保留的提示（按存档隔离）：气泡下方给「已停止生成 + 继续写 / 重新生成」 */
  const [stoppedNotice, setStoppedNotice] = useState<{ sessionId: string; msgId: string } | null>(null);
  const waitTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (waitTimerRef.current !== null) window.clearInterval(waitTimerRef.current);
  }, []);

  const [castNotice, setCastNotice] = useState<string | null>(null);
  const [placeNotice, setPlaceNotice] = useState<string | null>(null);
  const [plotNoticeState, setPlotNotice] = useState<{ sessionId: string; text: string } | null>(null);
  /** 下一条回复由谁说（按存档隔离）：AUTO_REPLY = AI 自行判断；'' = 主角；否则为面具/配角 id */
  const [replyAsBySession, setReplyAsBySession] = useState<Record<string, string>>({});
  const replyAsId = replyAsBySession[activeSession.id] ?? AUTO_REPLY;
  const setReplyAsId = (id: string) =>
    setReplyAsBySession((prev) => ({ ...prev, [activeSession.id]: id }));
  /** 下一条发言仅对在场角色可见（按存档记，默认关闭 = 全场公开） */
  const [privateBySession, setPrivateBySession] = useState<Record<string, boolean>>({});
  const privateMode = privateBySession[activeSession.id] ?? false;
  const setPrivateMode = (on: boolean) =>
    setPrivateBySession((prev) => ({ ...prev, [activeSession.id]: on }));
  /** 上一次请求的结束原因，length 说明被 max_tokens 截断，可以「继续」 */
  const [finishReasons, setFinishReasons] = useState<Record<string, string>>({});
  /** 上下文省略条数按存档记，切存档不会串味 */
  const [omittedBySession, setOmittedBySession] = useState<Record<string, number>>({});
  const [lastAttempt, setLastAttempt] = useState<GenerationAttempt | null>(null);
  const [failedSend, setFailedSend] = useState<{ sessionId: string; userMsgId: string; text: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const omittedCount = omittedBySession[activeSession.id] ?? 0;

  useEffect(() => {
    if (!castNotice) return;
    const timer = setTimeout(() => setCastNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [castNotice]);

  useEffect(() => {
    if (!placeNotice) return;
    const timer = setTimeout(() => setPlaceNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [placeNotice]);

  useEffect(() => {
    if (!plotNoticeState) return;
    const timer = setTimeout(() => setPlotNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [plotNoticeState]);

  const worldMemory = useMemo(
    () =>
      worldMemoryText({
        worldbook: activeWorldbook, sessions, summaries,
        currentSessionId: activeSession.id, characters,
      }),
    [activeWorldbook, sessions, summaries, activeSession.id, characters]
  );

  const responderCtx = { activeCharacter, personas, cast: activeSessionCast };
  const mainResponder = buildMainResponder(activeCharacter);
  const autoResponder = buildAutoResponder(responderCtx);
  const responder: Responder = resolveResponderById(replyAsId, responderCtx);

  /** 新消息知情角色：solo 单线隔离或手动「私密」时才写入，否则 undefined（全场公开）。 */
  const visibilityFor = (targetCharacterId?: string): string[] | undefined => {
    if (!privateMode && resolveSceneMode(activeSession) !== 'solo') return undefined;
    return composeVisibleTo({
      presentCharacterIds: activeSession.worldState?.presentCharacterIds,
      targetCharacterId: targetCharacterId ?? activeCharacter.id,
    });
  };

  /** 从已有消息还原发言人，供重新生成 / 续写 / 重试沿用 */
  const responderFromMessage = (msg: ChatMessage): Responder =>
    resolveResponderFromMessage(msg, responderCtx);
  /** 模型在正文里标了发言人名字，把它对回面具 / 配角 / 主角 */
  const resolveResponderByName = (name: string): Responder | null =>
    resolveResponderByNameHelper(name, responderCtx);

  // 指向本地推理服务时自动识别模型名：LM Studio / Ollama 的 model id 常带斜杠，手填容易错
  const resolvedModelKey = useRef('');
  useEffect(() => {
    if (!isLocalBaseUrl(apiConfig.baseUrl)) return;
    const key = `${apiConfig.baseUrl}|${apiConfig.model}`;
    if (resolvedModelKey.current === key) return;
    resolvedModelKey.current = key;
    let cancelled = false;
    resolveLocalModel(apiConfig.baseUrl, apiConfig.apiKey, apiConfig.model)
      .then((picked) => {
        if (!cancelled && picked && picked !== apiConfig.model) updateApiConfig({ model: picked });
      })
      .catch(() => { /* 本地服务未启动时静默忽略 */ });
    return () => { cancelled = true; };
  }, [apiConfig.baseUrl, apiConfig.model, apiConfig.apiKey, updateApiConfig]);

  // 本地服务没连上（还没识别出模型）时，退回演示模式
  const demoMode =
    !apiConfig.apiKey.trim() &&
    (apiConfig.baseUrl.includes('openai.com') ||
      (isLocalBaseUrl(apiConfig.baseUrl) && !apiConfig.model.trim()));

  const evolveWorldState = createWorldEvolver({
    sessionId: activeSession.id, lead: activeCharacter, cast: activeSessionCast,
    ledger: activeSession.worldState, updateWorldState,
  });

  const runGeneration = async (
    historyForPrompt: ChatMessage[],
    targetAssistantMsgId: string,
    addAsSwipe: boolean,
    lastUserText: string,
    opts?: {
      prefix?: string;
      extraUserTurn?: string;
      responder?: Responder;
      restoreOnEmpty?: string;
      /** 分角接力：只针对本条气泡的单角色约束（以 system 追加到提示词末尾） */
      relayInstruction?: string;
      /** 接力中间气泡：世界账本演化留到本轮最后一位再说 */
      skipWorldEvolve?: boolean;
      /** 落库后的纯文本回调：接力链用它把上一位的气泡接进下一位上下文 */
      onFinalText?: (text: string) => void;
    }
  ) => {
    setIsStreaming(true);
    setErrorMsg(null);
    setThinkingChars(0);
    setStoppedNotice(null);
    // 首字计时：气泡里同步显示「已等 N 秒」，方便用户判断要不要继续等
    const stopWaitTimer = () => {
      if (waitTimerRef.current !== null) {
        window.clearInterval(waitTimerRef.current);
        waitTimerRef.current = null;
      }
      setWaitSeconds(0);
    };
    stopWaitTimer();
    const waitStartedAt = Date.now();
    waitTimerRef.current = window.setInterval(() => {
      setWaitSeconds(Math.floor((Date.now() - waitStartedAt) / 1000));
    }, 1000);
    const controller = new AbortController();
    abortRef.current = controller;
    // 重新生成时先占一个 swipe 位，这次一个 token 都没拿到就在结束时回滚掉
    let gotFirstToken = false;
    // 「继续」是把新内容接在已有正文后面
    const prefix = opts?.prefix ?? '';

    // 记下入参，失败时可以直接重试同一请求
    setLastAttempt({
      sessionId: activeSession.id,
      history: historyForPrompt,
      msgId: targetAssistantMsgId,
      addAsSwipe,
      text: lastUserText,
      prefix: opts?.prefix,
      extraUserTurn: opts?.extraUserTurn,
      responder: opts?.responder ?? mainResponder,
    });

    const requestResponder = opts?.responder ?? mainResponder;
    // auto 模式由模型自行决定发言人，无法提前做战争迷雾隔离
    const targetCharacterId = requestResponder.kind === 'auto' ? undefined : requestResponder.id;
    // 永恒记忆：近期幕志 + 事实索引（稳态封顶），取代旧版滚动摘要重写；按需加载以免挤占首屏主包
    const { buildEverMemorySection } = await import('../../utils/memory/memoryPrompt.ts');
    const everMemory = buildEverMemorySection({ summaries, sessionId: activeSession.id, facts: activeSession.memoryFacts, recentMessages: activeSession.messages.slice(-4), targetCharacterId });

    // 异步准备阶段：上下文省略时先取 RAG 命中，结果仍以 precomputedRagHits 传给 promptBuilder
    const precomputedRagHits = await prefetchRagHits({
      enabled: apiConfig.enableRag !== false,
      sessionId: activeSession.id,
      history: historyForPrompt,
      apiConfig,
      summaries,
      facts: activeSession.memoryFacts,
      targetCharacterId,
      sceneMode: resolveSceneMode(activeSession),
      activePersonaId: activePersona.id,
    });

    const targetCharObj =
      requestResponder.kind === 'main'
        ? activeCharacter
        : requestResponder.kind === 'cast'
          ? activeSessionCast.find((c) => c.id === requestResponder.id)
          : undefined;
    const effectiveApiConfig = resolveCharacterApiConfig(targetCharObj, apiConfig, apiConfig.profiles);

    const { messages, matchedEntries: hits, omittedCount: omitted } = buildPromptMessages({
      character: activeCharacter,
      persona: activePersona,
      worldbook: activeWorldbook,
      history: historyForPrompt,
      apiConfig,
      sceneMode: resolveSceneMode(activeSession),
      cast: activeSessionCast,
      allowNewCast: apiConfig.autoCast !== false,
      allPersonaNames: personas.map((p) => p.name),
      responder: opts?.responder,
      plot: activeSession.plot,
      localMemory: everMemory.text,
      memoryStats: everMemory.stats,
      worldMemory,
      variables: activeSession.variables,
      precomputedRagHits,
      trackAffection: activeSession.trackAffection,
      targetCharacterId,
      worldState: activeSession.worldState,
    });
    setOmittedBySession((prev) =>
      prev[activeSession.id] === omitted ? prev : { ...prev, [activeSession.id]: omitted }
    );
    // 续写需要一个 user 轮次来"推"模型继续，这一条只进 prompt、不入存档
    if (opts?.extraUserTurn) messages.push({ role: 'user', content: opts.extraUserTurn });

    // 导演 2.0 第一段：发言前先让角色悄悄说明动机，只作为本次生成的隐藏上下文
    const innerThought = await requestInnerThought({
      enabled: resolveInnerThoughtEnabled(targetCharObj, apiConfig.innerThought === true),
      demoMode,
      isContinuation: Boolean(opts?.prefix),
      character: targetCharObj,
      history: historyForPrompt,
      worldState: activeSession.worldState,
      apiConfig: effectiveApiConfig,
      signal: controller.signal,
    });
    if (innerThought) {
      // 第二段：把私密动机喂给本次发言，但不写进存档，也不会进入其他角色的上下文
      messages.push({
        role: 'system',
        content: `【${targetCharObj?.name} 此刻的私密内心独白 · 只有你自己知道，不要复述给任何人】${innerThought}`,
      });
    }

    // 分角接力：单角色约束放在最后一条 system，优先于其他排版 / 风格指令生效
    if (opts?.relayInstruction?.trim()) {
      messages.push({ role: 'system', content: opts.relayInstruction.trim() });
    }

    try {
      let finalContent = '';
      if (demoMode) {
        finalContent = await streamDemoReply({
          charName: activeCharacter.name,
          userName: activePersona.name,
          userInput: lastUserText,
          matchedEntries: hits,
          signal: controller.signal,
          onToken: (partial) => {
            if (!gotFirstToken) {
              gotFirstToken = true;
              stopWaitTimer();
            }
            updateMessageContent(
              activeSession.id,
              targetAssistantMsgId,
              prefix + dedupeContinuation(prefix, partial),
              false
            );
          },
        });
      } else {
        // 48ms 节流合并流式分片，避免高吐字率模型触发海量全量 store 重绘导致浏览器卡顿
        const buffer = createStreamFrameBuffer((frame) => {
          updateMessageContent(activeSession.id, targetAssistantMsgId, frame.text, false, frame.speaker);
        });
        try {
          finalContent = await runStreamWithEmptyRetry(
            async () => {
              let attemptReasoning = 0;
              const text = await streamChatCompletion({
                apiConfig: effectiveApiConfig, messages, signal: controller.signal,
                onToken: (partial) => {
                  if (!gotFirstToken) { gotFirstToken = true; stopWaitTimer(); }
                  setThinkingChars(0);
                  const shown = stripSpeakerMarker(partial, false);
                  const shownBody = stripStreamingVariableTags(stripPlotProgress(shown.clean));
                  const picked = shown.name ? resolveResponderByName(shown.name) : null;
                  const piece = dedupeContinuation(prefix, shownBody);
                  buffer.push({
                    text: prefix + piece,
                    speaker: picked && picked.kind !== 'main' ? { speakerId: picked.id, speakerName: picked.name } : undefined,
                  });
                },
                onReasoning: (full) => { attemptReasoning = full.length; setThinkingChars(full.length); },
                onFinishReason: (reason) => { setFinishReasons((prev) => ({ ...prev, [targetAssistantMsgId]: reason })); },
              });
              return { text, reasoningChars: attemptReasoning };
            },
            { signal: controller.signal }
          );
        } finally {
          buffer.flush();
        }
      }

      if (finalContent) {
        setFailedSend(null);
        const responderOpt = opts?.responder;
        // 回合结算 + 落库 + 登记 / toast / 账本演化 / 事件广播 / 自动朗读，全部走管线
        const deps: TurnPostHookDeps = {
          sessionId: activeSession.id,
          apiConfig,
          demoMode,
          isContinuation: Boolean(opts?.prefix),
          mediaConfig,
          signal: controller.signal,
          history: historyForPrompt,
          effectiveApiConfig,
          targetCharacter: targetCharObj,
          activeCharacter,
          sessionCast: activeSessionCast,
          skipWorldEvolve: opts?.skipWorldEvolve,
          evolveWorldState,
          speak,
          resolveVoice,
          registerStoryCharacters,
          registerWorldbookPlaces,
          markPlotGoalsDone,
          setCastNotice,
          setPlaceNotice,
          setPlotNotice,
        };
        const settlement = await settleTurn({
          messageId: targetAssistantMsgId,
          raw: finalContent,
          prefix,
          baseVariables: resolveVariablesBeforeMessage(
            activeSession.messages, targetAssistantMsgId, activeSession.variables
          ),
          autoCandidates: responderOpt?.kind === 'auto' ? responderOpt.candidates : undefined,
          excludeNames: [activePersona.name],
          resolveSpeaker: resolveResponderByName,
          innerThought: innerThought || undefined,
          responder: responderOpt,
          speakerCharacter: targetCharObj,
          deps,
          updateMessageContent,
          onFinalText: opts?.onFinalText,
        });
        // 好感 / 变量变动提示：轻触觉回执
        if (settlement.variablesChanged) haptic('success');
      }
      return true;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        // 用户主动中断，不用报错；已经写出内容时记下提示位，气泡下方给出「继续写 / 重新生成」
        if (gotFirstToken) setStoppedNotice({ sessionId: activeSession.id, msgId: targetAssistantMsgId });
      } else {
        setErrorMsg({ ...formatApiError(err, effectiveApiConfig), sessionId: activeSession.id });
      }
      return false;
    } finally {
      if (!gotFirstToken) {
        // 一个 token 都没拿到：重生成回滚空 swipe；新消息删掉「...」占位气泡。
        // 续写（prefix 非空）失败时绝不能删，否则会把已经写好的正文一起丢掉。
        if (addAsSwipe) {
          dropMessageSwipe(activeSession.id, targetAssistantMsgId);
        } else if (opts?.restoreOnEmpty !== undefined) {
          updateMessageContent(activeSession.id, targetAssistantMsgId, opts.restoreOnEmpty, false);
        } else if (!prefix) {
          deleteMessage(activeSession.id, targetAssistantMsgId, { silent: true });
        }
      }
      setIsStreaming(false);
      stopWaitTimer();
      abortRef.current = null;
    }
  };

  /**
   * 分角接力发言：聚光灯调度选出本轮 1~2 位焦点角色，再逐位串行生成独立短气泡。
   * 每位气泡各自挂 speakerId / speakerName / 该角色的接口档位与知情范围；任一位失败就停下接力链。
   */
  const sendRelay = async (historyWithUser: ChatMessage[], trimmed: string): Promise<boolean> =>
    runSpotlightRelay({
      sessionId: activeSession.id,
      lead: activeCharacter,
      cast: activeSessionCast,
      ctx: responderCtx,
      history: historyWithUser,
      trimmed,
      location: activeSession.worldState?.location,
      presentCharacterIds: activeSession.worldState?.presentCharacterIds,
      stances: activeSession.worldState?.stances,
      plot: activeSession.plot,
      replyAsId,
      apiConfig,
      runGeneration,
      appendMessage,
      fallbackResponder: responder,
      fallbackVisibilityFor: visibilityFor,
    });

  /** 发送一条用户发言并请求回复；directive = 作为旁白指令发送 */
  const send = async (text: string, directive = false) => {
    const trimmed = text.trim();
    if (!trimmed || isStreaming) return false;
    // 发送消息 / 投骰结果：发送瞬间轻触觉回执（骰子结果用中等力度）
    haptic(trimmed.includes('🎲') ? 'medium' : 'light');

    if (!apiConfig.model.trim() && !demoMode) {
      setErrorMsg({
        title: '还没选模型',
        hint: '先启动 LM Studio 的 Local Server，再打开「设置 → 模型与引擎 → 接口与模型」点「拉取模型列表」选一个。',
        sessionId: activeSession.id,
      });
      return false;
    }

    const responderTargetId = responder.kind === 'auto' ? activeCharacter.id : responder.id;
    const visibleTo = visibilityFor(responderTargetId);
    const userMsg = appendMessage(activeSession.id, {
      role: 'user',
      kind: directive ? 'directive' : undefined,
      content: trimmed,
      personaId: activePersona.id,
      personaName: activePersona.name,
      ...(visibleTo ? { visibleToCharacterIds: visibleTo } : {}),
    });
    setFailedSend({ sessionId: activeSession.id, userMsgId: userMsg.id, text: trimmed });
    const history = [...activeSession.messages, userMsg];

    // 分角接力：只在「开启开关 + multi 多人同场 + 不在演示模式」下生效；
    // 旁白 / 导演指令是玩家自己的镜头，不拆成角色气泡。
    const relayEnabled =
      activeSession.relayMode === true &&
      resolveSceneMode(activeSession) === 'multi' &&
      !demoMode &&
      !directive;
    if (relayEnabled) return sendRelay(history, trimmed);

    const placeholderAssistant = appendMessage(activeSession.id, {
      role: 'assistant',
      content: '...',
      ...(demoMode ? { isDemo: true } : {}),
      ...(visibleTo ? { visibleToCharacterIds: visibleTo } : {}),
      // auto 模式下发言人由模型标记决定，占位阶段不能预设成「AI 判断」
      speakerId: responder.kind === 'main' || responder.kind === 'auto' ? undefined : responder.id,
      speakerName: responder.kind === 'main' || responder.kind === 'auto' ? undefined : responder.name,
    });
    await runGeneration(history, placeholderAssistant.id, false, trimmed, { responder });
    return true;
  };

  /** 剧场自主演戏（Theater Auto-Play）：不插入假用户气泡，由 AI 角色接力推进一轮 */
  const stepTheaterTurn = async (directorGoal?: string, preferredSpeakerId?: string): Promise<boolean> => {
    if (isStreaming) return false;
    if (!apiConfig.model.trim() && !demoMode) {
      setErrorMsg({
        title: '还没选模型',
        hint: '先启动本地服务或配置云端 API，再开启自主演戏。',
        sessionId: activeSession.id,
      });
      return false;
    }

    const lastAssistant = [...activeSession.messages].reverse().find((m) => m.role === 'assistant');
    const lastSpeaker = lastAssistant?.speakerName || activeCharacter.name;
    const { targetResponder, theaterPrompt } = resolveTheaterTurnPlan({
      lastSpeakerName: lastSpeaker,
      directorGoal,
      preferredSpeakerId,
      isMultiScene: resolveSceneMode(activeSession) === 'multi',
      ctx: responderCtx,
    });

    const theaterResponderTargetId = targetResponder.kind === 'auto' ? activeCharacter.id : targetResponder.id;
    const theaterVisibleTo = visibilityFor(theaterResponderTargetId);
    const placeholderAssistant = appendMessage(activeSession.id, {
      role: 'assistant',
      content: '...',
      ...(demoMode ? { isDemo: true } : {}),
      ...(theaterVisibleTo ? { visibleToCharacterIds: theaterVisibleTo } : {}),
      speakerId: targetResponder.kind === 'main' || targetResponder.kind === 'auto' ? undefined : targetResponder.id,
      speakerName: targetResponder.kind === 'main' || targetResponder.kind === 'auto' ? undefined : targetResponder.name,
    });
    return runGeneration(activeSession.messages, placeholderAssistant.id, false, '（剧场自主演戏）', {
      responder: targetResponder,
      extraUserTurn: theaterPrompt,
    });
  };

  const regenerate = async (msgId: string) => {
    if (isStreaming) return;
    const idx = activeSession.messages.findIndex((m) => m.id === msgId);
    if (idx === -1) return;

    const historyBefore = activeSession.messages.slice(0, idx);
    const lastUser = [...historyBefore].reverse().find((m) => m.role === 'user');
    const maxSwipes = apiConfig.maxSwipes ?? 1;
    const currentSwipes = activeSession.messages[idx].swipes?.length || 1;
    const addAsSwipe = maxSwipes === 0 || currentSwipes < maxSwipes;
    const prevContent = activeSession.messages[idx].content;

    // 默认 1 条直接覆盖；开启多候选且未达上限时追加 swipe
    updateMessageContent(activeSession.id, msgId, '...', addAsSwipe);
    await runGeneration(historyBefore, msgId, addAsSwipe, lastUser?.content || '继续剧情', {
      restoreOnEmpty: addAsSwipe ? undefined : prevContent,
      responder:
        replyAsId === AUTO_REPLY
          ? resolveResponderById(AUTO_REPLY, responderCtx)
          : responderFromMessage(activeSession.messages[idx]),
    });
  };

  const stop = () => { abortRef.current?.abort(); };

  /** 被 max_tokens 截断后接着往下写，不用整段重新生成 */
  const continueWriting = async (msgId: string) => {
    if (isStreaming) return;
    const idx = activeSession.messages.findIndex((m) => m.id === msgId);
    if (idx === -1) return;
    const prefix = activeSession.messages[idx].content;
    // 不要把被截断的 assistant 消息完整放进 history——模型看到会复述它。
    // 只保留它之前的对话，把断点尾部作为一条 user 提示告诉模型从哪里接。
    const history = activeSession.messages.slice(0, idx);
    const breakPoint = prefix.slice(-180);
    await runGeneration(history, msgId, false, '（继续）', {
      prefix,
      responder: replyAsId === AUTO_REPLY ? autoResponder : responderFromMessage(activeSession.messages[idx]),
      extraUserTurn:
        `（上一条回复在这里被截断了，下面是它的结尾，请从这句话之后接着写：\n` +
        `……${breakPoint}\n` +
        `直接续写接下来的内容，绝对不要重复上面这些话，也不要重新开场或换个说法重述。）`,
    });
  };

  /** 出错后原样重试一次 */
  const retry = async () => {
    if (!lastAttempt || isStreaming) return;
    // 换过存档就不重试了，避免把请求打到别的剧情里
    if (lastAttempt.sessionId !== activeSession.id) return;
    const attempt = lastAttempt;
    // 老版本遗留的 attempt 没有 responder，退回主角
    const resp = attempt.responder ?? mainResponder;
    setErrorMsg(null);
    if (attempt.addAsSwipe) {
      updateMessageContent(activeSession.id, attempt.msgId, '...', true);
      await runGeneration(attempt.history, attempt.msgId, true, attempt.text, {
        prefix: attempt.prefix,
        extraUserTurn: attempt.extraUserTurn,
        responder: resp,
      });
      return;
    }
    if (attempt.prefix !== undefined) {
      // 续写失败：直接在同一气泡上重试
      await runGeneration(attempt.history, attempt.msgId, false, attempt.text, {
        prefix: attempt.prefix,
        extraUserTurn: attempt.extraUserTurn,
        responder: resp,
      });
      return;
    }
    const retryVisibleTo = visibilityFor(resp.kind === 'auto' ? activeCharacter.id : resp.id);
    const placeholder = appendMessage(activeSession.id, {
      role: 'assistant',
      content: '...',
      ...(retryVisibleTo ? { visibleToCharacterIds: retryVisibleTo } : {}),
      speakerId: resp.kind === 'main' || resp.kind === 'auto' ? undefined : resp.id,
      speakerName: resp.kind === 'main' || resp.kind === 'auto' ? undefined : resp.name,
    });
    await runGeneration(attempt.history, placeholder.id, false, attempt.text, {
      extraUserTurn: attempt.extraUserTurn,
      responder: resp,
    });
  };

  /** 取出上次失败待发的用户文本供编辑，并把临时用户气泡撤掉 */
  const popFailedSendForEdit = (): string | null => {
    if (!failedSend || failedSend.sessionId !== activeSession.id) return null;
    const { sessionId, userMsgId, text } = failedSend;
    deleteMessage(sessionId, userMsgId);
    setFailedSend(null);
    setErrorMsg(null);
    return text;
  };

  return {
    isStreaming, thinkingChars, waitSeconds, errorMsg,
    stoppedNotice: stoppedNotice?.sessionId === activeSession.id ? stoppedNotice : null,
    dismissError: () => setErrorMsg(null),
    finishReasons, omittedCount, demoMode,
    missingModel: !apiConfig.model.trim() && !demoMode,
    castNotice, dismissCastNotice: () => setCastNotice(null),
    placeNotice, dismissPlaceNotice: () => setPlaceNotice(null),
    plotNotice: plotNoticeState?.sessionId === activeSession.id ? plotNoticeState.text : null,
    dismissPlotNotice: () => setPlotNotice(null),
    canRetry: lastAttempt?.sessionId === activeSession.id,
    canEditResend: failedSend?.sessionId === activeSession.id,
    replyAsId, setReplyAsId, responder,
    /** 下一条发言是否仅对在场角色可见 */
    privateMode, setPrivateMode,
    send, stepTheaterTurn, regenerate, continueWriting, retry,
    popFailedSendForEdit, stop,
  };
};
