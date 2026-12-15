import type {
  ApiConfig,
  Character,
  ChatMessage,
  PlotPlan,
  SessionFact,
  SessionSummary,
  TrpgRulePreset,
  UserPersona,
  WorldLedger,
} from '../../types/index.ts';
import type { Responder } from '../../utils/promptBuilder.ts';
import {
  buildInnerThoughtPrompt,
  computeCastSilentTurns,
  dispatchSpotlightSpeakers,
  parseInnerThought,
  SPOTLIGHT_SILENT_THRESHOLD,
  type SpotlightCastMember,
} from '../../utils/directorEngine.ts';
import { isSidecarTaskEnabled, requestTaskChatCompletion } from '../../utils/sidecarClient.ts';
import type { WorldCastRef } from '../../utils/worldEvolve.ts';
import { composeVisibleTo } from '../../utils/worldState.ts';
import type { RagSnippet } from '../../utils/ragMemory.ts';
import { AUTO_REPLY } from './types.ts';

const AUTO_REPLY_ID = '__auto__';

export interface ResponderContext {
  activeCharacter: Character;
  personas: UserPersona[];
  cast: Character[];
}

function toCastResponder(c: Character): Responder {
  return {
    kind: 'cast',
    id: c.id,
    name: c.name,
    description: [c.tagline, c.personality, c.speakingStyle].filter(Boolean).join('；'),
  };
}

export function buildMainResponder(activeCharacter: Character): Responder {
  return {
    kind: 'main',
    id: activeCharacter.id,
    name: activeCharacter.name,
  };
}

export function buildAutoResponder(ctx: ResponderContext): Responder {
  return {
    kind: 'auto',
    id: AUTO_REPLY_ID,
    name: 'AI 判断',
    candidates: [
      ctx.activeCharacter.name,
      ...ctx.personas.map((p) => p.name),
      ...ctx.cast.map((c) => c.name),
    ],
  };
}

export function resolveResponderById(replyAsId: string, ctx: ResponderContext): Responder {
  const main = buildMainResponder(ctx.activeCharacter);
  if (replyAsId === AUTO_REPLY_ID) return buildAutoResponder(ctx);
  if (!replyAsId) return main;
  const p = ctx.personas.find((x) => x.id === replyAsId);
  if (p) return { kind: 'persona', id: p.id, name: p.name, description: p.description };
  const c = ctx.cast.find((x) => x.id === replyAsId);
  if (c) return toCastResponder(c);
  return main;
}

export function resolveResponderFromMessage(msg: ChatMessage, ctx: ResponderContext): Responder {
  const main = buildMainResponder(ctx.activeCharacter);
  if (!msg.speakerName) return main;
  const p = ctx.personas.find((x) => x.id === msg.speakerId);
  if (p) return { kind: 'persona', id: p.id, name: p.name, description: p.description };
  const c = ctx.cast.find((x) => x.id === msg.speakerId);
  if (c) return toCastResponder(c);
  return { kind: 'persona', id: msg.speakerId ?? msg.speakerName, name: msg.speakerName };
}

export function resolveResponderByName(name: string, ctx: ResponderContext): Responder | null {
  const clean = name.trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (lower === ctx.activeCharacter.name.toLowerCase()) {
    return buildMainResponder(ctx.activeCharacter);
  }
  const p = ctx.personas.find((x) => x.name.toLowerCase() === lower);
  if (p) return { kind: 'persona', id: p.id, name: p.name, description: p.description };
  const c = ctx.cast.find((x) => x.name.toLowerCase() === lower);
  if (c) return toCastResponder(c);
  return null;
}

export function resolveTheaterTurnPlan(opts: {
  lastSpeakerName: string;
  directorGoal?: string;
  preferredSpeakerId?: string;
  isMultiScene: boolean;
  ctx: ResponderContext;
}): { targetResponder: Responder; theaterPrompt: string } {
  const { lastSpeakerName, directorGoal, preferredSpeakerId, isMultiScene, ctx } = opts;
  const main = buildMainResponder(ctx.activeCharacter);
  const auto = buildAutoResponder(ctx);

  let targetResponder: Responder;
  if (preferredSpeakerId && preferredSpeakerId !== 'auto') {
    if (preferredSpeakerId === ctx.activeCharacter.id) {
      targetResponder = main;
    } else {
      const castMatch = ctx.cast.find((c) => c.id === preferredSpeakerId);
      targetResponder = castMatch ? toCastResponder(castMatch) : main;
    }
  } else {
    targetResponder = ctx.cast.length > 0 || isMultiScene ? auto : main;
  }

  const goalHint = directorGoal?.trim()
    ? `\n【导演本场目标/冲突提示】${directorGoal.trim()}`
    : '';

  const speakerInstruction =
    targetResponder.kind !== 'auto'
      ? `请由「${targetResponder.name}」接续下一轮戏份，顺着当前情境自然回应或推动冲突，不要重复上一轮的话。`
      : `请顺着当前情境自然接续下一轮戏份；若有其他在场角色在场，优先让另一位角色接话或推动冲突与互动，不要重复上一轮的话。`;

  const theaterPrompt = `（剧场自主演戏轮次：上一轮发言或行动的是「${lastSpeakerName}」。${speakerInstruction}）${goalHint}`;
  return { targetResponder, theaterPrompt };
}

/**
 * 把当前存档里的「在场 NPC」整理成聚光灯候选：带上沉默轮次与世界账本里的一行式立场。
 * - 主角角色卡默认视为在场；在场列表非空时，其余配角按列表过滤（离场的人不再抢戏）；
 * - 沉默轮次按真实消息回算，不依赖存档额外字段。
 */
export function buildSpotlightCastMembers(params: {
  lead: Character;
  cast: Character[];
  messages: ChatMessage[];
  presentCharacterIds?: string[];
  stances?: Record<string, string>;
}): SpotlightCastMember[] {
  const present = (Array.isArray(params.presentCharacterIds) ? params.presentCharacterIds : [])
    .map((id) => id.trim())
    .filter(Boolean);
  const presentSet = new Set(present);
  const pool: Character[] = [];
  const seen = new Set<string>();
  const push = (character: Character | undefined | null) => {
    if (!character || seen.has(character.id)) return;
    seen.add(character.id);
    pool.push(character);
  };
  push(params.lead);
  for (const member of params.cast) {
    // 在场列表非空时只保留真正在场的人；主角角色卡始终保留，避免场景里没人能接话
    if (presentSet.size > 0 && !presentSet.has(member.id)) continue;
    push(member);
  }

  const names: Record<string, string> = {};
  for (const member of pool) names[member.id] = member.name;
  const silentTurns = computeCastSilentTurns(params.messages, pool.map((c) => c.id), {
    castNames: names,
  });

  return pool.map((member) => ({
    id: member.id,
    name: member.name,
    silentTurns: silentTurns[member.id] ?? 0,
    ...(params.stances?.[member.id] ? { stance: params.stances[member.id] } : {}),
  }));
}

/** 分角接力时单条气泡的约束（由生成层拼进 system 消息） */
export interface RelaySpeechInstructionInput {
  speakerName: string;
  /** 连续多少轮没开口：达到聚光灯阈值时额外提醒 */
  silentTurns?: number;
  /** 世界账本里该角色此刻的立场 / 意图 */
  stance?: string;
  /** 开启 TRPG 规则：触发检定时停在待掷骰时刻 */
  trpgPreset?: TrpgRulePreset;
  /** 本轮后面还有几位角色要接话，用于避免把整场戏讲完 */
  remainingSpeakers?: number;
}

/**
 * 组装「分角接力」单角色指令：只扮演该角色一人，2~4 句短气泡，
 * 禁止替玩家或其他 NPC 代言；沉默过久 / 有立场 / 触发检定时追加对应提醒。
 */
export function buildRelaySpeechInstruction(input: RelaySpeechInstructionInput): string {
  const name = input.speakerName.trim() || '本角角色';
  const silentTurns = Number.isFinite(input.silentTurns) ? Math.floor(input.silentTurns ?? 0) : 0;
  const lines: string[] = [
    `【分角接力 · 本条回复只扮演「${name}」一人】`,
    `1. 只写「${name}」自己的台词、动作与视角内的观察，控制在 2~4 句，保持该角色的人设与说话风格。`,
    '2. 严禁替玩家做决定、代写玩家的台词、行动或内心活动。',
    '3. 严禁替其他在场 NPC 发言，也不要代写他们的反应、表情或心理；没轮到的角色只保持沉默。',
    `4. 不要用「${name}：」这类姓名前缀开头，不要写旁白总结，也不要复述上一轮已经说过的内容。`,
  ];
  if (silentTurns >= SPOTLIGHT_SILENT_THRESHOLD) {
    lines.push(
      `5. 【聚光灯】「${name}」已连续 ${silentTurns} 轮没有真正参与，这次先给一个能推动关系或局势的真实回应，不要再把话头让给别人。`
    );
  }
  const stance = input.stance?.trim();
  if (stance) {
    lines.push(`【此刻的立场/意图】${stance}（自然的顺着它演，不要把这句话直接念出来）`);
  }
  const remaining = Math.floor(Number(input.remainingSpeakers));
  if (Number.isFinite(remaining) && remaining > 0) {
    lines.push(`【接力提示】本轮后面还有 ${remaining} 位角色要接话，不要一次把整场戏讲完。`);
  }
  if (input.trpgPreset && input.trpgPreset !== 'none') {
    lines.push(
      '【规则驱动】若本轮触发检定，停在需要掷骰的时刻：按规则输出【检定：技能或属性|DC数字】或【检定：技能|技能数字】，等待玩家投骰，不要替玩家结算结果。'
    );
  }
  return lines.join('\n');
}

/** 流式分片帧：文本 + 可选发言人（角色卡代发时带上稳定 id） */
export interface StreamFrame {
  text: string;
  speaker?: { speakerId: string; speakerName: string };
}

/**
 * 48ms 节流合并流式分片：高吐字率模型每秒会触发 100+ 次全量 store 重绘，
 * 这里把分片攒到下一帧再一次性 flush；中断 / 结束时调用 flush 兜底。
 */
export function createStreamFrameBuffer(
  onFlush: (frame: StreamFrame) => void,
  intervalMs = 48
) {
  let pending: StreamFrame | null = null;
  let timer: number | null = null;
  const flush = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (!pending) return;
    const frame = pending;
    pending = null;
    onFlush(frame);
  };
  return {
    push(frame: StreamFrame) {
      pending = frame;
      if (timer === null) timer = window.setTimeout(flush, intervalMs);
    },
    flush,
  };
}

/** 上下文省略时异步预取 RAG 命中（独立 Worker / FTS5），失败静默退回无召回 */
export async function prefetchRagHits(params: {
  enabled: boolean;
  sessionId: string;
  history: ChatMessage[];
  apiConfig: ApiConfig;
  summaries: SessionSummary[]; facts?: SessionFact[]; targetCharacterId?: string; sceneMode?: 'multi' | 'solo'; activePersonaId?: string;
}): Promise<RagSnippet[] | undefined> {
  const windowSize = Math.max(4, params.apiConfig.contextWindow || 16);
  const approxOmitted = Math.max(0, params.history.length - windowSize);
  if (!params.enabled || approxOmitted <= 0) return undefined;
  try {
    // 动态引入：原生 SQLite（FTS5）未命中或 Web 端时由 BM25 在独立 Worker 重算，不阻塞主线程
    const { retrieveHybridHistory } = await import('../../utils/hybridMemory.ts');
    return await retrieveHybridHistory({
      sessionId: params.sessionId,
      allMessages: params.history,
      omittedCount: approxOmitted,
      queryMessages: params.history.slice(-3).map((m) => ({
        role: m.role,
        content: m.content,
      })),
      apiConfig: params.apiConfig,
      // 已折叠归档的长期摘要一并进索引，长对话也能被检索召回
      summaries: params.summaries, facts: params.facts, targetCharacterId: params.targetCharacterId, sceneMode: params.sceneMode, activePersonaId: params.activePersonaId,
    });
  } catch {
    return undefined;
  }
}

/**
 * 导演 2.0 第一段：发言前让角色悄悄说明动机。优先走旁路小模型，失败即跳过——
 * 独白只是锦上添花，绝不能变成主模型多等一轮的账单。返回解析后的独白文本。
 */
export async function requestInnerThought(params: {
  enabled: boolean;
  demoMode: boolean;
  isContinuation: boolean;
  character: Character | null | undefined;
  history: ChatMessage[];
  worldState?: WorldLedger;
  apiConfig: ApiConfig;
  signal: AbortSignal;
}): Promise<string> {
  if (
    !params.enabled ||
    params.demoMode ||
    params.isContinuation ||
    !params.character ||
    params.signal.aborted
  ) {
    return '';
  }
  try {
    const raw = await requestTaskChatCompletion({
      apiConfig: params.apiConfig,
      task: 'innerThought',
      messages: [
        {
          role: 'user',
          content: buildInnerThoughtPrompt(
            params.character,
            params.history,
            params.worldState
          ),
        },
      ],
      signal: params.signal,
      maxTokens: 160,
      temperature: Math.min(
        1.1,
        Math.max(0.5, (params.apiConfig.temperature ?? 0.75) + 0.1)
      ),
      allowFallback: false,
    });
    return parseInnerThought(raw);
  } catch {
    return '';
  }
}

/** 世界账本增量演化的依赖（由 hook 注入，保持本模块不碰 React） */
export interface WorldEvolverParams {
  history: ChatMessage[];
  latestText: string;
  signal: AbortSignal;
  config: ApiConfig;
}

/**
 * 生成后处理：让模型（或旁路小模型）只输出这一轮的世界状态增量，
 * 自动更新地点 / 时间 / 天气 / 在场人物 / 关键物品。失败、超时或被中止都静默跳过。
 */
export function createWorldEvolver(deps: {
  sessionId: string;
  lead: Character;
  cast: Character[];
  ledger?: WorldLedger;
  updateWorldState: (
    sessionId: string,
    patch: Partial<WorldLedger>,
    opts?: { replacePresent?: boolean }
  ) => void;
}): (params: WorldEvolverParams) => Promise<void> {
  return async ({ history, latestText, signal, config }) => {
    if (signal.aborted) return;
    // 世界演化只在「自动世界状态」开启且真的跑到这里时才需要，动态加载避免进首屏主包
    const { buildWorldStatePatchPrompt, hasWorldStatePatch, parseWorldStatePatch } = await import(
      '../../utils/worldEvolve.ts'
    );
    const cast: WorldCastRef[] = [
      { id: deps.lead.id, name: deps.lead.name },
      ...deps.cast.map((c) => ({ id: c.id, name: c.name })),
    ];
    const prompt = buildWorldStatePatchPrompt({
      ledger: deps.ledger,
      recentMessages: [
        ...history.slice(-6).map((m) => ({
          role: m.role,
          content: m.content,
          speakerName: m.speakerName,
          personaName: m.personaName,
          kind: m.kind,
        })),
        { role: 'assistant', content: latestText },
      ],
      cast,
    });
    const raw = await requestTaskChatCompletion({
      apiConfig: config,
      task: 'worldEvolve',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
      maxTokens: 220,
      signal,
    });
    const patch = parseWorldStatePatch(raw, cast);
    if (!hasWorldStatePatch(patch)) return;
    // 自动演化允许角色离场：在场列表整体替换，其余字段仍走幂等合并
    deps.updateWorldState(deps.sessionId, patch, { replacePresent: true });
  };
}

/** 分角接力里单条气泡的生成回调（由 useChatGeneration 传入） */
export type SpotlightRunGeneration = (
  history: ChatMessage[],
  messageId: string,
  addAsSwipe: boolean,
  lastUserText: string,
  opts?: {
    responder?: Responder;
    relayInstruction?: string;
    skipWorldEvolve?: boolean;
    onFinalText?: (text: string) => void;
  }
) => Promise<boolean>;

/**
 * 分角接力发言：先由聚光灯调度选出本轮 1~2 位焦点角色，再逐位串行生成独立短气泡。
 * 每位气泡各自挂 speakerId / speakerName / 该角色的接口档位与知情范围；
 * 任一位失败就停下接力链，已生成的气泡全部保留。
 */
export async function runSpotlightRelay(params: {
  sessionId: string;
  lead: Character;
  cast: Character[];
  ctx: ResponderContext;
  history: ChatMessage[];
  trimmed: string;
  location?: string;
  presentCharacterIds?: string[];
  stances?: Record<string, string>;
  plot?: PlotPlan;
  replyAsId: string;
  apiConfig: ApiConfig;
  runGeneration: SpotlightRunGeneration;
  appendMessage: (
    sessionId: string,
    msg: Omit<ChatMessage, 'id' | 'timestamp'>
  ) => ChatMessage;
  fallbackResponder: Responder;
  fallbackVisibilityFor: (targetCharacterId: string) => string[] | undefined;
}): Promise<boolean> {
  const { sessionId, history: historyWithUser, trimmed, replyAsId, apiConfig } = params;
  const castMembers = buildSpotlightCastMembers({
    lead: params.lead,
    cast: params.cast,
    messages: historyWithUser,
    presentCharacterIds: params.presentCharacterIds,
    stances: params.stances,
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
      location: params.location,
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
    const responder = params.fallbackResponder;
    const visibleTo = params.fallbackVisibilityFor(
      responder.kind === 'auto' ? params.lead.id : responder.id
    );
    const placeholderAssistant = params.appendMessage(sessionId, {
      role: 'assistant',
      content: '...',
      ...(visibleTo ? { visibleToCharacterIds: visibleTo } : {}),
      speakerId: responder.kind === 'main' || responder.kind === 'auto' ? undefined : responder.id,
      speakerName:
        responder.kind === 'main' || responder.kind === 'auto' ? undefined : responder.name,
    });
    await params.runGeneration(historyWithUser, placeholderAssistant.id, false, trimmed, {
      responder,
    });
    return true;
  }

  const trpgPreset = params.plot?.enabled ? (params.plot.trpgPreset ?? 'none') : 'none';
  // 分角接力下每条气泡都只对「此刻在场的人 + 本发言人」可见：离场 / 尚未登场的人不知道这件事
  const relayVisibilityFor = (speakerId: string): string[] | undefined =>
    composeVisibleTo({ presentCharacterIds: sceneCastIds, targetCharacterId: speakerId });

  let history = historyWithUser;
  for (let i = 0; i < speakers.length; i += 1) {
    const member = speakers[i];
    const memberResponder = resolveResponderById(member.id, params.ctx);
    const speakerVisibleTo = relayVisibilityFor(member.id);
    const placeholderAssistant = params.appendMessage(sessionId, {
      role: 'assistant',
      content: '...',
      ...(speakerVisibleTo ? { visibleToCharacterIds: speakerVisibleTo } : {}),
      speakerId: memberResponder.kind === 'main' ? undefined : member.id,
      speakerName: member.name,
    });

    let generatedText = '';
    const ok = await params.runGeneration(history, placeholderAssistant.id, false, trimmed, {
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
}
