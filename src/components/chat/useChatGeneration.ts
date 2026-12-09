import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import {
  buildPromptMessages,
  resolveSceneMode,
  type Responder,
} from '../../utils/promptBuilder';
import {
  formatApiError,
  isLocalBaseUrl,
  resolveLocalModel,
  streamChatCompletion,
  streamDemoReply,
} from '../../utils/llmClient';
import { parseNpcMarkers, parsePlaceMarkers, stripNpcMarkers } from '../../utils/npcCast';
import { parsePlotProgress, stripPlotProgress } from '../../utils/plotPlan';
import { extractVariableUpdates, stripStreamingVariableTags } from '../../utils/macroEngine';
import { retrieveHybridHistory } from '../../utils/hybridMemory';
import {
  latestSummaryOf,
  localMemoryText,
  worldMemoryText,
} from '../../utils/sessionMemory';
import { dedupeContinuation } from '../../utils/continuation';
import {
  inferSpeakerFromBody,
  parseSpeakerMarker,
  stripSpeakerMarker,
} from '../../utils/speakerMarker';
import type { ChatMessage, Character } from '../../types';
import type { SpeechProfile } from '../../hooks/useSpeech';
import { AUTO_REPLY, type GenerationAttempt } from './types';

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
  } = useAppStore();

  const [isStreaming, setIsStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<{
    title: string;
    hint: string;
    sessionId: string;
  } | null>(null);
  const [thinkingChars, setThinkingChars] = useState(0);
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
  const omittedCount = omittedBySession[activeSession.id] ?? 0;

  // 长期记忆：本存档摘要 + 同世界观下其他存档的摘要，生成时随提示词一起带上
  const localMemory = useMemo(
    () => localMemoryText(latestSummaryOf(summaries, activeSession.id)),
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

  const mainResponder: Responder = {
    kind: 'main',
    id: activeCharacter.id,
    name: activeCharacter.name,
  };
  const autoResponder: Responder = {
    kind: 'auto',
    id: AUTO_REPLY,
    name: 'AI 判断',
    candidates: [
      activeCharacter.name,
      ...personas.map((p) => p.name),
      ...activeSessionCast.map((c) => c.name),
    ],
  };
  const responder: Responder = (() => {
    if (replyAsId === AUTO_REPLY) return autoResponder;
    if (!replyAsId) return mainResponder;
    const p = personas.find((x) => x.id === replyAsId);
    if (p) return { kind: 'persona', id: p.id, name: p.name, description: p.description };
    const c = activeSessionCast.find((x) => x.id === replyAsId);
    if (c) {
      return {
        kind: 'cast',
        id: c.id,
        name: c.name,
        description: [c.tagline, c.personality, c.speakingStyle].filter(Boolean).join('；'),
      };
    }
    return mainResponder;
  })();

  /** 从已有消息还原发言人，供「重新生成 / 继续写 / 重试」沿用 */
  const responderFromMessage = (msg: ChatMessage): Responder => {
    if (!msg.speakerName) return mainResponder;
    const p = personas.find((x) => x.id === msg.speakerId);
    if (p) return { kind: 'persona', id: p.id, name: p.name, description: p.description };
    const c = activeSessionCast.find((x) => x.id === msg.speakerId);
    if (c) {
      return {
        kind: 'cast',
        id: c.id,
        name: c.name,
        description: [c.tagline, c.personality, c.speakingStyle].filter(Boolean).join('；'),
      };
    }
    return { kind: 'persona', id: msg.speakerId ?? msg.speakerName, name: msg.speakerName };
  };

  /** 模型在正文里标了发言人名字，把它对回面具/配角/主角 */
  const resolveResponderByName = (name: string): Responder | null => {
    const clean = name.trim();
    if (!clean) return null;
    const lower = clean.toLowerCase();
    if (lower === activeCharacter.name.toLowerCase()) return mainResponder;
    const p = personas.find((x) => x.name.toLowerCase() === lower);
    if (p) return { kind: 'persona', id: p.id, name: p.name, description: p.description };
    const c = activeSessionCast.find((x) => x.name.toLowerCase() === lower);
    if (c) {
      return {
        kind: 'cast',
        id: c.id,
        name: c.name,
        description: [c.tagline, c.personality, c.speakingStyle].filter(Boolean).join('；'),
      };
    }
    return null;
  };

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
    const baseVars =
      [...activeSession.messages]
        .reverse()
        .find((m) => m.id !== msgId && m.variables)?.variables ?? activeSession.variables;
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

  const runGeneration = async (
    historyForPrompt: ChatMessage[],
    targetAssistantMsgId: string,
    addAsSwipe: boolean,
    lastUserText: string,
    opts?: { prefix?: string; extraUserTurn?: string; responder?: Responder }
  ) => {
    setIsStreaming(true);
    setErrorMsg(null);
    setThinkingChars(0);
    const controller = new AbortController();
    abortRef.current = controller;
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
    const precomputedRagHits =
      apiConfig.enableRag !== false && approxOmitted > 0
        ? await retrieveHybridHistory({
            sessionId: activeSession.id,
            allMessages: historyForPrompt,
            omittedCount: approxOmitted,
            queryMessages: historyForPrompt.slice(-3).map((m) => ({
              role: m.role,
              content: m.content,
            })),
            apiConfig,
          })
        : undefined;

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
    });
    setOmittedBySession((prev) =>
      prev[activeSession.id] === omitted ? prev : { ...prev, [activeSession.id]: omitted }
    );
    // 续写需要一个 user 轮次来"推"模型继续，这一条只进 prompt、不入存档
    if (opts?.extraUserTurn) {
      messages.push({ role: 'user', content: opts.extraUserTurn });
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
            gotFirstToken = true;
            updateMessageContent(
              activeSession.id,
              targetAssistantMsgId,
              prefix + dedupeContinuation(prefix, partial),
              false
            );
          },
        });
      } else {
        finalContent = await streamChatCompletion({
          apiConfig,
          messages,
          signal: controller.signal,
          onToken: (partial) => {
            gotFirstToken = true;
            setThinkingChars(0);
            // 自动判断模式下首行是【发言人：X】，流式期间藏住，不要闪进气泡
            const shown = stripSpeakerMarker(partial, false);
            // 进度标记与 <UpdateVariable> 是给程序看的，流式期间也别在气泡里闪出来
            const shownBody = stripStreamingVariableTags(stripPlotProgress(shown.clean));
            const picked = shown.name ? resolveResponderByName(shown.name) : null;
            // 续写时边生成边剥掉对 prefix 的复述，避免正文里出现重复段落
            const piece = dedupeContinuation(prefix, shownBody);
            updateMessageContent(
              activeSession.id,
              targetAssistantMsgId,
              prefix + piece,
              false,
              picked && picked.kind !== 'main'
                ? { speakerId: picked.id, speakerName: picked.name }
                : undefined
            );
          },
          onReasoning: (full) => {
            setThinkingChars(full.length);
          },
          onFinishReason: (reason) => {
            setFinishReasons((prev) => ({ ...prev, [targetAssistantMsgId]: reason }));
          },
        });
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
        setErrorMsg({ ...formatApiError(err, apiConfig), sessionId: activeSession.id });
      }
      return false;
    } finally {
      if (!gotFirstToken) {
        // 一个 token 都没拿到：重生成回滚空 swipe；新消息删掉「...」占位气泡。
        // 续写（prefix 非空）失败时绝不能删，否则会把已经写好的正文一起丢掉。
        if (addAsSwipe) {
          dropMessageSwipe(activeSession.id, targetAssistantMsgId);
        } else if (!prefix) {
          deleteMessage(activeSession.id, targetAssistantMsgId, { silent: true });
        }
      }
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  /** 发送一条用户发言并请求回复；directive = 作为旁白指令发送 */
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

    const userMsg = appendMessage(activeSession.id, {
      role: 'user',
      kind: directive ? 'directive' : undefined,
      content: trimmed,
      personaId: activePersona.id,
      personaName: activePersona.name,
    });

    const placeholderAssistant = appendMessage(activeSession.id, {
      role: 'assistant',
      content: '...',
      ...(demoMode ? { isDemo: true } : {}),
      // auto 模式下发言人由模型标记决定，占位阶段不能预设成「AI 判断」
      speakerId:
        responder.kind === 'main' || responder.kind === 'auto' ? undefined : responder.id,
      speakerName:
        responder.kind === 'main' || responder.kind === 'auto' ? undefined : responder.name,
    });

    setFailedSend({ sessionId: activeSession.id, userMsgId: userMsg.id, text: trimmed });
    const history = [...activeSession.messages, userMsg];
    await runGeneration(history, placeholderAssistant.id, false, trimmed, { responder });
    return true;
  };

  /** 剧场自主演戏（Theater Auto-Play）：不插入假用户气泡，由 AI 角色接力推进一轮 */
  const stepTheaterTurn = async (directorGoal?: string): Promise<boolean> => {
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
    const goalHint = directorGoal?.trim()
      ? `\n【导演本场目标/冲突提示】${directorGoal.trim()}`
      : '';

    const theaterPrompt =
      `（剧场自主演戏轮次：上一轮发言或行动的是「${lastSpeaker}」。` +
      `请顺着当前情境自然接续下一轮戏份；若有其他在场角色在场，优先让另一位角色接话或推动冲突与互动，不要重复上一轮的话。）${goalHint}`;

    const useAuto = activeSessionCast.length > 0 || resolveSceneMode(activeSession) === 'multi';
    const targetResponder = useAuto ? autoResponder : mainResponder;

    const placeholderAssistant = appendMessage(activeSession.id, {
      role: 'assistant',
      content: '...',
      ...(demoMode ? { isDemo: true } : {}),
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

    // 先占一个新的 swipe 位
    updateMessageContent(activeSession.id, msgId, '...', true);
    await runGeneration(historyBefore, msgId, true, lastUser?.content || '继续剧情', {
      responder:
        replyAsId === AUTO_REPLY
          ? autoResponder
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
    const placeholder = appendMessage(activeSession.id, {
      role: 'assistant',
      content: '...',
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
