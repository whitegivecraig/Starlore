import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../../store/useAppStore.ts';
import {
  buildPromptMessages,
  resolveSceneMode,
  type Responder,
} from '../../utils/promptBuilder.ts';
import {
  formatApiError,
  isLocalBaseUrl,
  resolveLocalModel,
  streamChatCompletion,
  streamDemoReply,
} from '../../utils/llmClient.ts';
import { parseNpcMarkers, parsePlaceMarkers, stripNpcMarkers } from '../../utils/npcCast.ts';
import { parsePlotProgress, stripPlotProgress } from '../../utils/plotPlan.ts';
import { extractVariableUpdates, stripStreamingVariableTags } from '../../utils/macroEngine.ts';
import {
  latestSummaryOf,
  localMemoryText,
  worldMemoryText,
} from '../../utils/sessionMemory.ts';
import { dedupeContinuation } from '../../utils/continuation.ts';
import {
  buildInnerThoughtPrompt,
  parseInnerThought,
  resolveCharacterApiConfig,
  resolveInnerThoughtEnabled,
  dispatchSpotlightSpeakers,
} from '../../utils/directorEngine.ts';
import { composeVisibleTo } from '../../utils/worldState.ts';
import {
  buildWorldStatePatchPrompt,
  hasWorldStatePatch,
  parseWorldStatePatch,
  type WorldCastRef,
} from '../../utils/worldEvolve.ts';
import { requestTaskChatCompletion, isSidecarTaskEnabled } from '../../utils/sidecarClient.ts';
import { resolveVariablesBeforeMessage } from '../../store/domains/sessionActions.ts';
import {
  inferSpeakerFromBody,
  parseSpeakerMarker,
  stripSpeakerMarker,
} from '../../utils/speakerMarker.ts';
import type { ChatMessage, Character } from '../../types/index.ts';
import type { RagSnippet } from '../../utils/ragMemory.ts';
import {
  buildAutoResponder,
  buildMainResponder,
  buildRelaySpeechInstruction,
  buildSpotlightCastMembers,
  resolveResponderById,
  resolveResponderByName as resolveResponderByNameHelper,
  resolveResponderFromMessage,
  resolveTheaterTurnPlan,
} from './generationHelpers.ts';
import type { SpeechProfile } from '../../hooks/useSpeech.ts';
import { TURN_END_EVENT, type TurnEndDetail } from '../../utils/workbenchEvents.ts';
import { AUTO_REPLY, type GenerationAttempt } from './types.ts';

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

/**
 * 聊天的「大脑」：提示词组装、流式请求、发言人标记解析、新人物/新地点登记、
 * 重生成 / 续写 / 重试。界面只管把状态画出来。
 */
export const useChatGeneration = ({ speak, resolveVoice }: UseChatGenerationOptions) => {
  const {
    activeSession,
    activeCharacter,
    activePersona,
    activeWorldbook,
    activeSessionCast,
    personas,
    sessions,
    characters,
    summaries,
    apiConfig,
    mediaConfig,
    appendMessage,
    markPlotGoalsDone,
    updateMessageContent,
    dropMessageSwipe,
    deleteMessage,
    updateApiConfig,
    registerStoryCharacters,
    registerWorldbookPlaces,
    updateWorldState,
  } = useAppStore();

  const [isStreaming, setIsStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<{
    title: string;
    hint: string;
    sessionId: string;
  } | null>(null);
  const [thinkingChars, setThinkingChars] = useState(0);
  /** 首字已等待的秒数：本地模型预填充慢时给用户一个「还在跑」的反馈 */
  const [waitSeconds, setWaitSeconds] = useState(0);
  const waitTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (waitTimerRef.current !== null) window.clearInterval(waitTimerRef.current);
    },
    []
  );
  const [castNotice, setCastNotice] = useState<string | null>(null);
  const [placeNotice, setPlaceNotice] = useState<string | null>(null);
  /** 玩家规定的阶段目标被模型标记达成时的提示 */
  const [plotNoticeState, setPlotNotice] = useState<{
    sessionId: string;
    text: string;
  } | null>(null);
  /** 下一条回复由谁说（按存档隔离）：AUTO_REPLY = AI 自行判断（默认）；'' = 主角；否则为面具/配角 id */
  const [replyAsBySession, setReplyAsBySession] = useState<Record<string, string>>({});
  const replyAsId = replyAsBySession[activeSession.id] ?? AUTO_REPLY;
  const setReplyAsId = (id: string) => {
    setReplyAsBySession((prev) => ({ ...prev, [activeSession.id]: id }));
  };
  /** 下一条发言仅对在场角色可见（按存档记，默认关闭 = 全场公开） */
  const [privateBySession, setPrivateBySession] = useState<Record<string, boolean>>({});
  const privateMode = privateBySession[activeSession.id] ?? false;
  const setPrivateMode = (on: boolean) => {
    setPrivateBySession((prev) => ({ ...prev, [activeSession.id]: on }));
  };
  /** 上一次请求的结束原因，length 说明被 max_tokens 截断，可以「继续」 */
  const [finishReasons, setFinishReasons] = useState<Record<string, string>>({});
  /** 上下文省略条数按存档记，切存档不会串味 */
  const [omittedBySession, setOmittedBySession] = useState<Record<string, number>>({});
  const [lastAttempt, setLastAttempt] = useState<GenerationAttempt | null>(null);
  const [failedSend, setFailedSend] = useState<{
    sessionId: string;
    userMsgId: string;
    text: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const evolveAbortRef = useRef<AbortController | null>(null);
  const omittedCount = omittedBySession[activeSession.id] ?? 0;

  useEffect(
    () => () => {
      evolveAbortRef.current?.abort();
      evolveAbortRef.current = null;
    },
    []
  );

  // 长期记忆：本存档摘要 + 同世界观下其他存档的摘要，生成时随提示词一起带上
  const localMemory = useMemo(
    () => localMemoryText(latestSummaryOf(summaries, activeSession.id), summaries),
    [summaries, activeSession.id]
  );
  const worldMemory = useMemo(
    () =>
      worldMemoryText({
        worldbook: activeWorldbook,
        sessions,
        summaries,
        currentSessionId: activeSession.id,
        characters,
      }),
    [activeWorldbook, sessions, summaries, activeSession.id, characters]
  );

  const responderCtx = {
    activeCharacter,
    personas,
    cast: activeSessionCast,
  };
  const mainResponder = buildMainResponder(activeCharacter);
  const autoResponder = buildAutoResponder(responderCtx);
  const responder: Responder = resolveResponderById(replyAsId, responderCtx);

  /**
   * 新消息的知情角色：solo 单线隔离或手动勾选「私密」时才写入，
   * 其余情况返回 undefined（全场公开，零打扰）。
   */
  const visibilityFor = (targetCharacterId?: string): string[] | undefined => {
    if (!privateMode && resolveSceneMode(activeSession) !== 'solo') return undefined;
    return composeVisibleTo({
      presentCharacterIds: activeSession.worldState?.presentCharacterIds,
      targetCharacterId: targetCharacterId ?? activeCharacter.id,
    });
  };

  /** 从已有消息还原发言人，供「重新生成 / 继续写 / 重试」沿用 */
  const responderFromMessage = (msg: ChatMessage): Responder =>
    resolveResponderFromMessage(msg, responderCtx);

  /** 模型在正文里标了发言人名字，把它对回面具/配角/主角 */
  const resolveResponderByName = (name: string): Responder | null =>
    resolveResponderByNameHelper(name, responderCtx);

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
        if (!cancelled && picked && picked !== apiConfig.model) {
          updateApiConfig({ model: picked });
        }
      })
      .catch(() => {
        // 本地服务未启动时静默忽略，等用户点「拉取模型列表」
      });
    return () => {
      cancelled = true;
    };
  }, [apiConfig.baseUrl, apiConfig.model, apiConfig.apiKey, updateApiConfig]);

  // 本地服务没连上（还没识别出模型）时，退回演示模式，别让用户一上手就撞报错
  const demoMode =
    !apiConfig.apiKey.trim() &&
    (apiConfig.baseUrl.includes('openai.com') ||
      (isLocalBaseUrl(apiConfig.baseUrl) && !apiConfig.model.trim()));

  // 生成结束后：剥离「新登场」标记 → 登记新人物 → 挂进本存档的在场人物
  // autoCandidates 非空 = AI 自动判断模式：模型漏写【发言人：X】时兜底从正文推断
  const syncNewCast = (
    raw: string,
    msgId: string,
    prefix = '',
    autoCandidates?: string[]
  ) => {
    // 正文首行可能是【发言人：X】（AI 自动判断模式），先取出来剥掉
    const speaker = parseSpeakerMarker(raw);
    let picked = speaker.name ? resolveResponderByName(speaker.name) : null;
    // 模型没写标记时，从正文首段推断发言人（仅 auto 模式）
    if (!picked && autoCandidates?.length) {
      const inferred = inferSpeakerFromBody(speaker.clean, autoCandidates, {
        // 正在和我对话的人通常不是被描写/发言的对象；主角名保留（推断出它=默认，无副作用）
        exclude: [activePersona.name],
      });
      if (inferred) picked = resolveResponderByName(inferred);
    }
    // 剧情进度标记先剥掉，别让【剧情进度：1】窜进正文或新人物解析
    const plotDone = parsePlotProgress(speaker.clean);
    const plotBody = stripPlotProgress(speaker.clean);
    const marked = parseNpcMarkers(plotBody);
    const newPlaces = parsePlaceMarkers(plotBody);
    // 续写时模型常把已写过的 prefix 复述一遍，落库前剥掉重复部分
    const generated = dedupeContinuation(prefix, stripNpcMarkers(plotBody, true));
    // 提取 MVU 变量更新（<UpdateVariable> / {{setvar::...}} 等）并生成本回合变量快照
    // 重抽时必须排除这条消息自己的旧快照，否则同一段增减会在旧值上反复叠加
    const baseVars = resolveVariablesBeforeMessage(
      activeSession.messages,
      msgId,
      activeSession.variables
    );
    const varParsed = extractVariableUpdates(prefix + generated, baseVars);
    const clean = varParsed.cleanedText;
    const extra: Partial<ChatMessage> = {
      ...(picked && picked.kind !== 'main'
        ? { speakerId: picked.id, speakerName: picked.name }
        : {}),
      ...(marked.length > 0 ? { castNames: marked.map((n) => n.name) } : {}),
      ...(varParsed.changed ? { variables: varParsed.variables } : {}),
    };
    if (clean !== raw || Object.keys(extra).length > 0) {
      updateMessageContent(activeSession.id, msgId, clean, false, extra);
    }
    if (marked.length > 0 && apiConfig.autoCast !== false) {
      const created = registerStoryCharacters(activeSession.id, marked, clean);
      if (created.length > 0) {
        setCastNotice(created.map((c) => c.name).join('、'));
      }
    }
    // 地点标记 → 世界书条目
    if (newPlaces.length > 0 && apiConfig.autoCast !== false) {
      const added = registerWorldbookPlaces(activeSession.id, newPlaces, clean);
      if (added.length > 0) {
        setPlaceNotice(added.map((p) => p.name).join('、'));
      }
    }
    if (plotDone.length > 0) {
      const achieved = markPlotGoalsDone(activeSession.id, plotDone);
      if (achieved.length > 0) {
        setPlotNotice({
          sessionId: activeSession.id,
          text: `剧情进度：${achieved.map((text) => `「${text}」`).join('、')} 已达成`,
        });
      }
    }
    return clean;
  };

  /**
   * 生成后处理：让模型（或旁路小模型）只输出这一轮的世界状态增量，
   * 自动更新地点 / 时间 / 天气 / 在场人物 / 关键物品，省掉手动改账本。
   * 失败、超时或被中止都静默跳过，绝不影响正文落库。
   */
  const evolveWorldState = async (params: {
    history: ChatMessage[];
    latestText: string;
    signal: AbortSignal;
    config: typeof apiConfig;
  }) => {
    if (params.signal.aborted) return;
    const cast: WorldCastRef[] = [
      { id: activeCharacter.id, name: activeCharacter.name },
      ...activeSessionCast.map((c) => ({ id: c.id, name: c.name })),
    ];
    const prompt = buildWorldStatePatchPrompt({
      ledger: activeSession.worldState,
      recentMessages: [
        ...params.history.slice(-6).map((m) => ({
          role: m.role,
          content: m.content,
          speakerName: m.speakerName,
          personaName: m.personaName,
          kind: m.kind,
        })),
        { role: 'assistant', content: params.latestText },
      ],
      cast,
    });
    const raw = await requestTaskChatCompletion({
      apiConfig: params.config,
      task: 'worldEvolve',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
      maxTokens: 220,
      signal: params.signal,
    });
    const patch = parseWorldStatePatch(raw, cast);
    if (!hasWorldStatePatch(patch)) return;
    // 自动演化允许角色离场：在场列表整体替换，其余字段仍走幂等合并
    updateWorldState(activeSession.id, patch, { replacePresent: true });
  };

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
      /** 分角接力：只针对本条气泡的单角色约束（以 system 消息追加到提示词末尾） */
      relayInstruction?: string;
      /** 分角接力中间气泡：世界账本演化留到本轮最后一位再说 */
      skipWorldEvolve?: boolean;
      /** 落库后的纯文本回调：接力链用它把上一位的气泡接进下一位的上下文 */
      onFinalText?: (text: string) => void;
    }
  ) => {
    setIsStreaming(true);
    setErrorMsg(null);
    setThinkingChars(0);
    // 首字计时：等待上限现在可调，气泡里同步显示「已等 N 秒」，方便用户判断要不要继续等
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
    evolveAbortRef.current?.abort();
    evolveAbortRef.current = null;
    // 重新生成时先占一个 swipe 位，如果这次一个 token 都没拿到，结束时把它回滚掉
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

    const windowSize = Math.max(4, apiConfig.contextWindow || 16);
    const approxOmitted = Math.max(0, historyForPrompt.length - windowSize);
    let precomputedRagHits: RagSnippet[] | undefined;
    if (apiConfig.enableRag !== false && approxOmitted > 0) {
      try {
        // 异步准备阶段：原生 SQLite（FTS5）未命中或处于 Web 端时，BM25 重计算
        // 一律经 retrieveRelevantHistoryAsync 在独立 Web Worker 中完成，不阻塞主线程；
        // 结果仍以 precomputedRagHits 传给 promptBuilder，保持提示词结构不变。
        const { retrieveHybridHistory } = await import('../../utils/hybridMemory.ts');
        precomputedRagHits = await retrieveHybridHistory({
          sessionId: activeSession.id,
          allMessages: historyForPrompt,
          omittedCount: approxOmitted,
          queryMessages: historyForPrompt.slice(-3).map((m) => ({
            role: m.role,
            content: m.content,
          })),
          apiConfig,
          // 已折叠归档的长期摘要一并进索引，长对话也能被检索召回
          summaries,
        });
      } catch {
        precomputedRagHits = undefined;
      }
    }

    const requestResponder = opts?.responder ?? mainResponder;
    // auto 模式由模型自行决定发言人，无法提前做战争迷雾隔离
    const targetCharacterId =
      requestResponder.kind === 'auto' ? undefined : requestResponder.id;
    const targetCharObj =
      requestResponder.kind === 'main'
        ? activeCharacter
        : requestResponder.kind === 'cast'
          ? activeSessionCast.find((c) => c.id === requestResponder.id)
          : undefined;
    const effectiveApiConfig = resolveCharacterApiConfig(
      targetCharObj,
      apiConfig,
      apiConfig.profiles
    );

    const {
      messages,
      matchedEntries: hits,
      omittedCount: omitted,
    } = buildPromptMessages({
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
      localMemory,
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
    if (opts?.extraUserTurn) {
      messages.push({ role: 'user', content: opts.extraUserTurn });
    }

    // 导演 2.0 第一段：发言前先让角色悄悄说明动机，只作为本次生成的隐藏上下文，不落库到别处。
    // 优先走旁路小模型，且失败即跳过：独白只是锦上添花，绝不能变成主模型多等一轮的账单。
    let innerThought = '';
    if (
      resolveInnerThoughtEnabled(targetCharObj, apiConfig.innerThought === true) &&
      !demoMode &&
      !opts?.prefix &&
      targetCharObj &&
      !controller.signal.aborted
    ) {
      try {
        const raw = await requestTaskChatCompletion({
          apiConfig: effectiveApiConfig,
          task: 'innerThought',
          messages: [
            {
              role: 'user',
              content: buildInnerThoughtPrompt(
                targetCharObj,
                historyForPrompt,
                activeSession.worldState
              ),
            },
          ],
          signal: controller.signal,
          maxTokens: 160,
          temperature: Math.min(1.1, Math.max(0.5, (effectiveApiConfig.temperature ?? 0.75) + 0.1)),
          allowFallback: false,
        });
        innerThought = parseInnerThought(raw);
      } catch {
        innerThought = '';
      }
      if (innerThought) {
        // 第二段：把私密动机喂给本次发言，但不写进存档，也不会进入其他角色的上下文
        messages.push({
          role: 'system',
          content: `【${targetCharObj.name} 此刻的私密内心独白 · 只有你自己知道，不要复述给任何人】${innerThought}`,
        });
      }
    }

    // 分角接力：单角色约束放在最后一条 system，优先于其他排版/风格指令生效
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
        // 48ms 节流合并流式分片：避免高吐字率模型每秒触发 100+ 次全量 store 重绘导致浏览器卡顿
        let pendingFrame: {
          text: string;
          speaker?: { speakerId: string; speakerName: string };
        } | null = null;
        let flushTimer: number | null = null;
        const flushStreamFrame = () => {
          if (flushTimer !== null) {
            window.clearTimeout(flushTimer);
            flushTimer = null;
          }
          if (!pendingFrame) return;
          const frame = pendingFrame;
          pendingFrame = null;
          updateMessageContent(
            activeSession.id,
            targetAssistantMsgId,
            frame.text,
            false,
            frame.speaker
          );
        };

        try {
          finalContent = await streamChatCompletion({
            apiConfig: effectiveApiConfig,
            messages,
            signal: controller.signal,
            onToken: (partial) => {
              if (!gotFirstToken) {
                gotFirstToken = true;
                stopWaitTimer();
              }
              setThinkingChars(0);
              // 自动判断模式下首行是【发言人：X】，流式期间藏住，不要闪进气泡
              const shown = stripSpeakerMarker(partial, false);
              // 进度标记与 <UpdateVariable> 是给程序看的，流式期间也别在气泡里闪出来
              const shownBody = stripStreamingVariableTags(stripPlotProgress(shown.clean));
              const picked = shown.name ? resolveResponderByName(shown.name) : null;
              // 续写时边生成边剥掉对 prefix 的复述，避免正文里出现重复段落
              const piece = dedupeContinuation(prefix, shownBody);
              pendingFrame = {
                text: prefix + piece,
                speaker:
                  picked && picked.kind !== 'main'
                    ? { speakerId: picked.id, speakerName: picked.name }
                    : undefined,
              };
              if (flushTimer === null) {
                flushTimer = window.setTimeout(flushStreamFrame, 48);
              }
            },
            onReasoning: (full) => {
              setThinkingChars(full.length);
            },
            onFinishReason: (reason) => {
              setFinishReasons((prev) => ({ ...prev, [targetAssistantMsgId]: reason }));
            },
          });
        } finally {
          flushStreamFrame();
        }
      }

      if (finalContent) {
        setFailedSend(null);
        // auto 模式才做正文推断兜底；手动指定发言人时尊重用户选择
        const autoCandidates =
          opts?.responder?.kind === 'auto' ? opts.responder.candidates : undefined;
        const cleanText = syncNewCast(
          finalContent,
          targetAssistantMsgId,
          prefix,
          autoCandidates
        );
        // 第一段生成的私密独白挂到这条回复上，气泡里可折叠查看；失败时保持不写入
        if (innerThought) {
          updateMessageContent(activeSession.id, targetAssistantMsgId, cleanText, false, {
            innerThought,
          });
        }
        // 分角接力：把落库后的纯文本交回接力链，供下一位角色读到本轮已发生的事
        opts?.onFinalText?.(cleanText);
        // 世界账本自动演化：拿这一轮正文做增量补丁，异步跑，不阻塞语音与 TURN_END 广播
        if (!demoMode && apiConfig.autoWorldState !== false && !opts?.skipWorldEvolve) {
          void evolveWorldState({
            history: historyForPrompt,
            latestText: cleanText,
            signal: controller.signal,
            config: effectiveApiConfig,
          }).catch(() => {
            // 演化失败只是账本没更新，正文已经落库，交给用户手动改即可
          });
        }
        // 一轮回复真正落库后广播，供沙盒卡片 window.Starlore.onTurnEnd 回调
        if (typeof window !== 'undefined') {
          const turn: TurnEndDetail = {
            sessionId: activeSession.id,
            messageId: targetAssistantMsgId,
            speakerName: opts?.responder?.name ?? targetCharObj?.name ?? activeCharacter.name,
            // 只有「角色卡代发」才带稳定 id，旁白/面具/自动回复不进着色表
            speakerId: opts?.responder?.kind === 'cast' ? opts.responder.id : undefined,
            content: cleanText,
          };
          window.dispatchEvent(new CustomEvent<TurnEndDetail>(TURN_END_EVENT, { detail: turn }));
        }
        // 自动朗读：续写时不再从头念一遍，只念新生成的整条回复
        if (cleanText && mediaConfig.voice.autoRead && !opts?.prefix && !controller.signal.aborted) {
          const responderOpt = opts?.responder;
          const speaker: Character | null =
            responderOpt?.kind === 'cast'
              ? (activeSessionCast.find((c) => c.id === responderOpt.id) ?? null)
              : responderOpt?.kind === 'persona'
                ? null // 面具没有角色卡，用全局声音
                : activeCharacter;
          const profile =
            speaker && resolveVoice ? await resolveVoice(speaker).catch(() => null) : null;
          void speak({ id: targetAssistantMsgId, text: cleanText, profile });
        }
      }
      return true;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        // 用户主动中断，不用报错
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

  /** 发送一条用户发言并请求回复；directive = 作为旁白指令发送 */
  /**
   * 分角接力发言：先由聚光灯调度选出本轮 1~2 位焦点角色，再逐位串行生成独立短气泡。
   * 每位气泡各自挂 speakerId / speakerName / 该角色的接口档位与知情范围；
   * 任一位失败就停下接力链，已生成的气泡全部保留。
   */
  const sendRelay = async (
    historyWithUser: ChatMessage[],
    trimmed: string
  ): Promise<boolean> => {
    const castMembers = buildSpotlightCastMembers({
      lead: activeCharacter,
      cast: activeSessionCast,
      messages: historyWithUser,
      presentCharacterIds: activeSession.worldState?.presentCharacterIds,
      stances: activeSession.worldState?.stances,
    });
    const sceneCastIds = castMembers.map((m) => m.id);
    const preferredSpeakerIds =
      replyAsId !== AUTO_REPLY && castMembers.some((m) => m.id === replyAsId) ? [replyAsId] : [];

    const sidecarReady = isSidecarTaskEnabled(apiConfig, 'spotlight');
    // 挑人只是锦上添花：3 秒没回来就直接用规则，不让玩家干等（不支持 timeout 的环境也不报错）
    const spotlightSignal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(3000)
        : undefined;
    const selection = await dispatchSpotlightSpeakers({
      input: {
        playerAction: trimmed,
        location: activeSession.worldState?.location,
        cast: castMembers,
        maxSpeakers: 2,
        preferredSpeakerIds,
      },
      // 旁路小模型只负责挑人；没配置就纯规则，绝不占用主模型额度
      request: sidecarReady
        ? (prompt) =>
            requestTaskChatCompletion({
              apiConfig,
              task: 'spotlight',
              messages: [{ role: 'user', content: prompt }],
              temperature: 0.2,
              maxTokens: 120,
              allowFallback: false,
              signal: spotlightSignal,
            })
        : undefined,
    });

    const speakers = selection.speakerIds
      .map((id) => castMembers.find((m) => m.id === id))
      .filter((m): m is (typeof castMembers)[number] => !!m);

    // 本轮没有角色需要开口：回到单条回复，交给模型自然接戏
    if (speakers.length === 0) {
      const visibleTo = visibilityFor(responder.kind === 'auto' ? activeCharacter.id : responder.id);
      const placeholderAssistant = appendMessage(activeSession.id, {
        role: 'assistant',
        content: '...',
        ...(visibleTo ? { visibleToCharacterIds: visibleTo } : {}),
        speakerId:
          responder.kind === 'main' || responder.kind === 'auto' ? undefined : responder.id,
        speakerName:
          responder.kind === 'main' || responder.kind === 'auto' ? undefined : responder.name,
      });
      await runGeneration(historyWithUser, placeholderAssistant.id, false, trimmed, { responder });
      return true;
    }

    const trpgPreset = activeSession.plot?.enabled
      ? (activeSession.plot.trpgPreset ?? 'none')
      : 'none';
    // 分角接力下每条气泡都只对「此刻在场的人 + 本发言人」可见：离场 / 尚未登场的人不知道这件事
    const relayVisibilityFor = (speakerId: string): string[] | undefined =>
      composeVisibleTo({ presentCharacterIds: sceneCastIds, targetCharacterId: speakerId });

    let history = historyWithUser;
    for (let i = 0; i < speakers.length; i += 1) {
      const member = speakers[i];
      const memberResponder = resolveResponderById(member.id, responderCtx);
      const speakerVisibleTo = relayVisibilityFor(member.id);
      const placeholderAssistant = appendMessage(activeSession.id, {
        role: 'assistant',
        content: '...',
        ...(speakerVisibleTo ? { visibleToCharacterIds: speakerVisibleTo } : {}),
        speakerId: memberResponder.kind === 'main' ? undefined : member.id,
        speakerName: member.name,
      });

      let generatedText = '';
      const ok = await runGeneration(history, placeholderAssistant.id, false, trimmed, {
        responder: memberResponder,
        relayInstruction: buildRelaySpeechInstruction({
          speakerName: member.name,
          silentTurns: member.silentTurns,
          stance: member.stance,
          trpgPreset,
          remainingSpeakers: speakers.length - i - 1,
        }),
        // 世界账本的增量演化留到本轮最后一位角色，避免中间气泡把「还没演的」也记进去
        skipWorldEvolve: i < speakers.length - 1,
        onFinalText: (text) => {
          generatedText = text;
        },
      });
      if (!ok) return false;
      if (generatedText.trim()) {
        history = [
          ...history,
          {
            id: placeholderAssistant.id,
            role: 'assistant',
            content: generatedText,
            timestamp: Date.now(),
            speakerId: memberResponder.kind === 'main' ? undefined : member.id,
            speakerName: member.name,
            // 带上本气泡的知情范围：下一位接话的角色按同一套迷雾规则看到它
            ...(speakerVisibleTo ? { visibleToCharacterIds: speakerVisibleTo } : {}),
          },
        ];
      }
    }
    return true;
  };

  const send = async (text: string, directive = false) => {
    const trimmed = text.trim();
    if (!trimmed || isStreaming) return false;

    if (!apiConfig.model.trim() && !demoMode) {
      setErrorMsg({
        title: '还没选模型',
        hint: '先启动 LM Studio 的 Local Server，再打开「设置 → 模型」点「拉取模型列表」选一个。',
        sessionId: activeSession.id,
      });
      return false;
    }

    const responderTargetId =
      responder.kind === 'auto' ? activeCharacter.id : responder.id;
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

    // 分角接力：只在「开启开关 + multi 多人同场 + 不在演示模式」下生效，
    // 旁白 / 导演指令是玩家自己的镜头，不拆成角色气泡。
    const relayEnabled =
      activeSession.relayMode === true &&
      resolveSceneMode(activeSession) === 'multi' &&
      !demoMode &&
      !directive;
    if (relayEnabled) {
      return sendRelay(history, trimmed);
    }

    const placeholderAssistant = appendMessage(activeSession.id, {
      role: 'assistant',
      content: '...',
      ...(demoMode ? { isDemo: true } : {}),
      ...(visibleTo ? { visibleToCharacterIds: visibleTo } : {}),
      // auto 模式下发言人由模型标记决定，占位阶段不能预设成「AI 判断」
      speakerId:
        responder.kind === 'main' || responder.kind === 'auto' ? undefined : responder.id,
      speakerName:
        responder.kind === 'main' || responder.kind === 'auto' ? undefined : responder.name,
    });

    await runGeneration(history, placeholderAssistant.id, false, trimmed, { responder });
    return true;
  };

  /** 剧场自主演戏（Theater Auto-Play）：不插入假用户气泡，由 AI 角色接力推进一轮 */
  const stepTheaterTurn = async (
    directorGoal?: string,
    preferredSpeakerId?: string
  ): Promise<boolean> => {
    if (isStreaming) return false;
    if (!apiConfig.model.trim() && !demoMode) {
      setErrorMsg({
        title: '还没选模型',
        hint: '先启动本地服务或配置云端 API，再开启自主演戏。',
        sessionId: activeSession.id,
      });
      return false;
    }

    const lastAssistant = [...activeSession.messages]
      .reverse()
      .find((m) => m.role === 'assistant');
    const lastSpeaker = lastAssistant?.speakerName || activeCharacter.name;
    const { targetResponder, theaterPrompt } = resolveTheaterTurnPlan({
      lastSpeakerName: lastSpeaker,
      directorGoal,
      preferredSpeakerId,
      isMultiScene: resolveSceneMode(activeSession) === 'multi',
      ctx: responderCtx,
    });

    const theaterResponderTargetId =
      targetResponder.kind === 'auto' ? activeCharacter.id : targetResponder.id;
    const theaterVisibleTo = visibilityFor(theaterResponderTargetId);
    const placeholderAssistant = appendMessage(activeSession.id, {
      role: 'assistant',
      content: '...',
      ...(demoMode ? { isDemo: true } : {}),
      ...(theaterVisibleTo ? { visibleToCharacterIds: theaterVisibleTo } : {}),
      speakerId:
        targetResponder.kind === 'main' || targetResponder.kind === 'auto'
          ? undefined
          : targetResponder.id,
      speakerName:
        targetResponder.kind === 'main' || targetResponder.kind === 'auto'
          ? undefined
          : targetResponder.name,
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

  const stop = () => {
    abortRef.current?.abort();
  };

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
      responder:
        replyAsId === AUTO_REPLY
          ? autoResponder
          : responderFromMessage(activeSession.messages[idx]),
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
    const retryVisibleTo = visibilityFor(
      resp.kind === 'auto' ? activeCharacter.id : resp.id
    );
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

  const popFailedSendForEdit = (): string | null => {
    if (!failedSend || failedSend.sessionId !== activeSession.id) return null;
    const { sessionId, userMsgId, text } = failedSend;
    deleteMessage(sessionId, userMsgId);
    setFailedSend(null);
    setErrorMsg(null);
    return text;
  };

  return {
    // 状态
    isStreaming,
    thinkingChars,
    waitSeconds,
    errorMsg,
    dismissError: () => setErrorMsg(null),
    finishReasons,
    omittedCount,
    demoMode,
    /** 演示模式之外又没填模型：点发送时直接给提示，不动输入框 */
    missingModel: !apiConfig.model.trim() && !demoMode,
    castNotice,
    dismissCastNotice: () => setCastNotice(null),
    placeNotice,
    dismissPlaceNotice: () => setPlaceNotice(null),
    plotNotice:
      plotNoticeState?.sessionId === activeSession.id ? plotNoticeState.text : null,
    dismissPlotNotice: () => setPlotNotice(null),
    canRetry: lastAttempt?.sessionId === activeSession.id,
    canEditResend: failedSend?.sessionId === activeSession.id,
    // 发言人
    replyAsId,
    setReplyAsId,
    responder,
    /** 下一条发言是否仅对在场角色可见 */
    privateMode,
    setPrivateMode,
    // 动作
    send,
    stepTheaterTurn,
    regenerate,
    continueWriting,
    retry,
    popFailedSendForEdit,
    stop,
  };
};
