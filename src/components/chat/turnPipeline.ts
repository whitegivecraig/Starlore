/**
 * 回合管线（纯逻辑，不依赖 React）
 *
 * 把「流式正文 → 结构化结算 → 后置副作用」从 useChatGeneration 里抽出来：
 * - finalizeTurnReply：按固定顺序收尾正文，零副作用、可单测；
 * - TurnPostHook / runTurnPostHooks：把登记、账本演化、朗读、事件广播、toast 拆成
 *   按序执行且互不拖累的独立步骤；
 * - buildTurnPostHooks：用注入的依赖组装默认后置钩子，调用方仍可追加自定义钩子。
 */

import type { Character, ChatMessage, ApiConfig, MediaConfig } from '../../types/index.ts';
import type { Responder } from '../../utils/promptBuilder.ts';
import {
  parseNpcMarkers,
  parsePlaceMarkers,
  stripNpcMarkers,
  type ParsedNpc,
  type ParsedPlace,
} from '../../utils/npcCast.ts';
import { parsePlotProgress, stripPlotProgress } from '../../utils/plotPlan.ts';
import { extractVariableUpdates, type VariableMap } from '../../utils/macroEngine.ts';
import { VARIABLE_DIRECTIVE_IDS, defaultReplyDirectiveRegistry, type ReplyDirectiveRegistry } from '../../utils/macroRegistry.ts';
import { dedupeContinuation } from '../../utils/continuation.ts';
import { inferSpeakerFromBody, parseSpeakerMarker } from '../../utils/speakerMarker.ts';
import { TURN_END_EVENT, type TurnEndDetail } from '../../utils/workbenchEvents.ts';
import type { SpeechProfile } from '../../hooks/useSpeech.ts';

/** finalizeTurnReply 的入参：全部是纯数据或注入的解析函数 */
export interface TurnFinalizeInput {
  /** 模型这一轮的原始输出（可能含发言人 / 变量 / 登记 / 进度标记） */
  raw: string;
  /** 续写时已有的正文前缀，用于剥掉模型对 prefix 的复述 */
  prefix?: string;
  /** 变量基线：来自本条消息之前的最近一次快照 */
  baseVariables?: VariableMap;
  /** auto 模式下允许推断的候选人名 */
  autoCandidates?: string[];
  /** 推断时排除的名字（通常是在场的玩家身份） */
  excludeNames?: string[];
  /** 把标记里的名字对回角色卡 / 面具 / 主角；不传则不做解析 */
  resolveSpeaker?: (name: string) => Responder | null;
  /** 可选回复指令注册表（缺省使用应用级 defaultReplyDirectiveRegistry） */
  directiveRegistry?: ReplyDirectiveRegistry;
}

/** 回合结算结果：落库 extra、登记、toast、事件广播都从这里取数 */
export interface TurnSettlement {
  /** 清洗后的最终正文（已去标记、去标签、去重复续写） */
  cleanText: string;
  /** 模型显式写出的发言人名字（没有则为 null） */
  markedSpeakerName: string | null;
  /** 对回角色卡 / 面具 / 主角的结果；没标出也无法推断时为 null */
  responder: Responder | null;
  /** 新登场 NPC（含完整字段，供登记用） */
  npcs: ParsedNpc[];
  /** 新地点 / 新设定 */
  places: ParsedPlace[];
  /** 已解析出的阶段目标序号（1 起算） */
  plotDone: number[];
  /** 本回合变量快照；没有变量变化时为 null */
  variables: VariableMap | null;
  variablesChanged: boolean;
  /** 正文是否相对原始输出发生了变化（决定是否要回写消息） */
  textChanged: boolean;
  /** 自定义已注册回复指令的解析结果（仅命中时存在） */
  directives?: Record<string, unknown[]>;
}

/**
 * 回合文本收尾：按固定顺序执行
 * 1) 发言人标记解析 / 剥离；2) 宏变量提取；3) NPC / 地点标记解析与正文清洗；
 * 4) 阶段目标达成解析与剥离；5) 正文推断发言人回退；最后做续写去重。
 */
export function finalizeTurnReply(input: TurnFinalizeInput): TurnSettlement {
  const prefix = input.prefix ?? '';
  const resolveSpeaker = input.resolveSpeaker ?? (() => null);

  // 1) 发言人标记（【发言人：X】/【X发言】）先取出并剥掉
  const speaker = parseSpeakerMarker(input.raw);

  // 2) 宏变量提取：先剥掉程序标签，避免标签碎片被后面的标记解析吞进字段
  const varParsed = extractVariableUpdates(speaker.clean, input.baseVariables);
  let body = varParsed.cleanedText;

  // 3) NPC / 地点标记解析与正文清洗
  const npcs = parseNpcMarkers(body);
  const places = parsePlaceMarkers(body);
  body = stripNpcMarkers(body, true);

  // 4) 阶段目标达成解析与剥离
  const plotDone = parsePlotProgress(body);
  body = stripPlotProgress(body);

  // 4b) 已注册的其余内联回复指令（如 <MyTag>...</MyTag>）：单一数据源统一提取并剥离
  const directiveRegistry = input.directiveRegistry ?? defaultReplyDirectiveRegistry;
  const directiveParsed = directiveRegistry.extract(body, { excludeIds: VARIABLE_DIRECTIVE_IDS });
  if (directiveParsed.changed) {
    body = directiveParsed.cleanedText.replace(/\n{3,}/g, '\n\n').trimEnd();
  }
  const hasDirectives = Object.keys(directiveParsed.results).length > 0;

  // 5) 没有显式标记时，从清洗后的正文推断发言人（仅 auto 模式）
  let responder = speaker.name ? resolveSpeaker(speaker.name) : null;
  if (!responder && input.autoCandidates?.length) {
    const inferred = inferSpeakerFromBody(body, input.autoCandidates, {
      exclude: input.excludeNames ?? [],
    });
    if (inferred) responder = resolveSpeaker(inferred);
  }

  // 续写去重：模型常把已有 prefix 复述一遍，落库前剥掉重复部分
  const generated = dedupeContinuation(prefix, body);
  const cleanText = prefix ? prefix + generated : generated;

  return {
    cleanText,
    markedSpeakerName: speaker.name,
    responder,
    npcs,
    places,
    plotDone,
    variables: varParsed.changed ? varParsed.variables : null,
    variablesChanged: varParsed.changed,
    textChanged: cleanText !== input.raw,
    ...(hasDirectives ? { directives: directiveParsed.results } : {}),
  };
}

/** 把结算结果整理成 updateMessageContent 的 extra（保持既有字段语义） */
export function buildMessageExtra(
  settlement: TurnSettlement,
  innerThought?: string
): Partial<ChatMessage> {
  const extra: Partial<ChatMessage> = {
    ...(settlement.responder && settlement.responder.kind !== 'main'
      ? { speakerId: settlement.responder.id, speakerName: settlement.responder.name }
      : {}),
    ...(settlement.npcs.length > 0
      ? { castNames: settlement.npcs.map((n) => n.name) }
      : {}),
    ...(settlement.variablesChanged && settlement.variables
      ? { variables: settlement.variables }
      : {}),
    ...(innerThought ? { innerThought } : {}),
  };
  return extra;
}

/** 后置钩子共享上下文：由主链路在回复落盘后填充 */
export interface TurnPostContext {
  sessionId: string;
  messageId: string;
  /** 落库后的纯文本 */
  text: string;
  settlement: TurnSettlement;
  /** 本次请求的发言人选项（auto / main / persona / cast） */
  responder?: Responder;
  /** 角色卡代发时对应的角色对象；面具 / 旁白为 null */
  speakerCharacter?: Character | null;
}

/** 轻量可扩展的回合后置钩子：返回 promise 时按序等待 */
export type TurnPostHook = (ctx: TurnPostContext) => void | Promise<void>;

export interface TurnPostHookResult {
  index: number;
  ok: boolean;
  error?: unknown;
}

/**
 * 按序执行后置钩子，单项异常隔离：非关键副作用失败不会中断后续钩子，
 * 更不会拖垮已经落库的主回复。
 */
export async function runTurnPostHooks(
  hooks: readonly TurnPostHook[],
  ctx: TurnPostContext
): Promise<TurnPostHookResult[]> {
  const results: TurnPostHookResult[] = [];
  for (let i = 0; i < hooks.length; i += 1) {
    try {
      await hooks[i](ctx);
      results.push({ index: i, ok: true });
    } catch (err) {
      results.push({ index: i, ok: false, error: err });
    }
  }
  return results;
}

/** 可注册的后置钩子：id 唯一（重复注册覆盖），priority 小者先执行，同优先级按注册顺序 */
export interface RegisteredTurnPostHook {
  id: string;
  priority?: number;
  hook: TurnPostHook;
}

export interface TurnPostHookRegistry {
  /** 注册（同 id 覆盖旧项）；返回对应的取消注册函数 */
  register(entry: RegisteredTurnPostHook): () => void;
  unregister(id: string): boolean;
  /** 按 priority 升序（稳定）排好的钩子函数；异常隔离由 runTurnPostHooks 负责 */
  hooks(): TurnPostHook[];
  ids(): string[];
  clear(): void;
}

export function createTurnPostHookRegistry(): TurnPostHookRegistry {
  const entries = new Map<string, RegisteredTurnPostHook>();
  const sorted = () =>
    [...entries.values()]
      .map((entry, order) => ({ entry, order }))
      .sort((a, b) => (a.entry.priority ?? 0) - (b.entry.priority ?? 0) || a.order - b.order)
      .map((x) => x.entry);
  return {
    register(entry) {
      entries.set(entry.id, entry);
      return () => {
        if (entries.get(entry.id) === entry) entries.delete(entry.id);
      };
    },
    unregister: (id) => entries.delete(id),
    hooks: () => sorted().map((e) => e.hook),
    ids: () => sorted().map((e) => e.id),
    clear: () => entries.clear(),
  };
}

/** 应用级默认注册表：新玩法在模块加载时 register 即可接入每个回合的收尾 */
export const turnPostHookRegistry: TurnPostHookRegistry = createTurnPostHookRegistry();

/** 世界账本增量演化的触发判定（纯谓词，便于测试与复用） */
export function shouldEvolveWorldState(opts: {
  demoMode: boolean;
  autoWorldState: boolean;
  skipWorldEvolve?: boolean;
}): boolean {
  return !opts.demoMode && opts.autoWorldState && !opts.skipWorldEvolve;
}

/** 自动朗读的触发判定（纯谓词）：续写只念新内容，用户中断后不补念 */
export function shouldAutoSpeak(opts: {
  text: string;
  autoRead: boolean;
  isContinuation: boolean;
  aborted: boolean;
}): boolean {
  return Boolean(opts.text) && opts.autoRead && !opts.isContinuation && !opts.aborted;
}

/** TURN_END 事件载荷拼装（纯函数，广播动作留给调用方） */
export function buildTurnEndDetail(input: {
  sessionId: string;
  messageId: string;
  content: string;
  speakerName: string;
  speakerId?: string;
}): TurnEndDetail {
  return {
    sessionId: input.sessionId,
    messageId: input.messageId,
    speakerName: input.speakerName,
    // 只有「角色卡代发」才带稳定 id，旁白 / 面具 / 自动回复不进着色表
    speakerId: input.speakerId,
    content: input.content,
  };
}

/** 各类 toast 通知文案拼装 */
export function formatCastNotice(names: readonly string[]): string {
  return names.join('、');
}

export function formatPlaceNotice(names: readonly string[]): string {
  return names.join('、');
}

export function formatPlotNotice(texts: readonly string[]): string {
  return `剧情进度：${texts.map((text) => `「${text}」`).join('、')} 已达成`;
}

/** buildTurnPostHooks 需要的主链路依赖（全部为注入，保持本文件可单测） */
export interface TurnPostHookDeps {
  sessionId: string;
  apiConfig: ApiConfig;
  demoMode: boolean;
  /** 续写轮不重复朗读整段 */
  isContinuation: boolean;
  mediaConfig: MediaConfig;
  signal: AbortSignal;
  history: ChatMessage[];
  effectiveApiConfig: ApiConfig;
  targetCharacter?: Character;
  activeCharacter: Character;
  sessionCast: Character[];
  skipWorldEvolve?: boolean;
  evolveWorldState: (params: {
    history: ChatMessage[];
    latestText: string;
    signal: AbortSignal;
    config: ApiConfig;
  }) => Promise<void>;
  speak: (params: {
    id: string;
    text: string;
    profile?: SpeechProfile | null;
  }) => void | Promise<void>;
  resolveVoice?: (character: Character) => Promise<SpeechProfile | null>;
  registerStoryCharacters: (
    sessionId: string,
    npcs: ParsedNpc[],
    context?: string
  ) => Character[];
  registerWorldbookPlaces: (
    sessionId: string,
    places: ParsedPlace[],
    context?: string
  ) => ParsedPlace[];
  markPlotGoalsDone: (sessionId: string, indices: number[]) => string[];
  setCastNotice: (text: string | null) => void;
  setPlaceNotice: (text: string | null) => void;
  setPlotNotice: (notice: { sessionId: string; text: string } | null) => void;
}

/**
 * 组装默认后置钩子：新人物登记 → 新地点登记 → 阶段目标 → 世界账本演化 →
 * TURN_END 广播 → 自动朗读；其后依次是已注册（registry，按 priority）与 extraHooks。
 */
export function buildTurnPostHooks(
  deps: TurnPostHookDeps,
  extraHooks: readonly TurnPostHook[] = [],
  registry: TurnPostHookRegistry = turnPostHookRegistry
): TurnPostHook[] {
  const hooks: TurnPostHook[] = [
    // 新登场 NPC：登记进角色列表并挂到本存档在场人物
    ({ settlement }) => {
      if (settlement.npcs.length === 0 || deps.apiConfig.autoCast === false) return;
      const created = deps.registerStoryCharacters(
        deps.sessionId,
        settlement.npcs,
        settlement.cleanText
      );
      if (created.length > 0) {
        deps.setCastNotice(formatCastNotice(created.map((c) => c.name)));
      }
    },
    // 新地点 / 新设定：登记成世界书条目
    ({ settlement }) => {
      if (settlement.places.length === 0 || deps.apiConfig.autoCast === false) return;
      const added = deps.registerWorldbookPlaces(
        deps.sessionId,
        settlement.places,
        settlement.cleanText
      );
      if (added.length > 0) {
        deps.setPlaceNotice(formatPlaceNotice(added.map((p) => p.name)));
      }
    },
    // 阶段目标达成：勾选并提示
    ({ settlement }) => {
      if (settlement.plotDone.length === 0) return;
      const achieved = deps.markPlotGoalsDone(deps.sessionId, settlement.plotDone);
      if (achieved.length > 0) {
        deps.setPlotNotice({
          sessionId: deps.sessionId,
          text: formatPlotNotice(achieved),
        });
      }
    },
    // 世界账本自动演化：异步跑，失败 / 超时静默跳过，不阻塞后面的广播与朗读
    ({ settlement }) => {
      if (
        !shouldEvolveWorldState({
          demoMode: deps.demoMode,
          autoWorldState: deps.apiConfig.autoWorldState !== false,
          skipWorldEvolve: deps.skipWorldEvolve,
        })
      ) {
        return;
      }
      void deps
        .evolveWorldState({
          history: deps.history,
          latestText: settlement.cleanText,
          signal: deps.signal,
          config: deps.effectiveApiConfig,
        })
        .catch(() => {
          // 演化失败只是账本没更新，正文已经落库，交给用户手动改即可
        });
    },
    // 一轮回复真正落库后广播，供沙盒卡片 window.Starlore.onTurnEnd 回调
    ({ sessionId, messageId, text, responder }) => {
      if (typeof window === 'undefined') return;
      const detail = buildTurnEndDetail({
        sessionId,
        messageId,
        content: text,
        speakerName:
          responder?.name ?? deps.targetCharacter?.name ?? deps.activeCharacter.name,
        speakerId: responder?.kind === 'cast' ? responder.id : undefined,
      });
      window.dispatchEvent(new CustomEvent<TurnEndDetail>(TURN_END_EVENT, { detail }));
    },
    // 自动朗读：续写时不再从头念一遍，只念新生成的整条回复
    async ({ messageId, text, responder }) => {
      if (
        !shouldAutoSpeak({
          text,
          autoRead: deps.mediaConfig.voice.autoRead,
          isContinuation: deps.isContinuation,
          aborted: deps.signal.aborted,
        })
      ) {
        return;
      }
      const speaker: Character | null =
        responder?.kind === 'cast'
          ? (deps.sessionCast.find((c) => c.id === responder.id) ?? null)
          : responder?.kind === 'persona'
            ? null // 面具没有角色卡，用全局声音
            : deps.activeCharacter;
      const profile =
        speaker && deps.resolveVoice ? await deps.resolveVoice(speaker).catch(() => null) : null;
      void deps.speak({ id: messageId, text, profile });
    },
  ];
  return [...hooks, ...registry.hooks(), ...extraHooks];
}

/** settleTurn 入参：在 finalize 之外补上「回写消息 + 触发后置钩子」所需的上下文 */
export interface SettleTurnParams {
  messageId: string;
  raw: string;
  prefix?: string;
  baseVariables?: VariableMap;
  autoCandidates?: string[];
  excludeNames?: string[];
  resolveSpeaker?: (name: string) => Responder | null;
  /** 第一段生成的私密独白，随本条消息一起落库 */
  innerThought?: string;
  /** 本次请求的发言人选项（事件广播 / 朗读用） */
  responder?: Responder;
  /** 角色卡代发时对应的角色对象 */
  speakerCharacter?: Character | null;
  deps: TurnPostHookDeps;
  updateMessageContent: (
    sessionId: string,
    messageId: string,
    content: string,
    addAsSwipe?: boolean,
    extra?: Partial<ChatMessage>
  ) => void;
  /** 追加在默认与已注册钩子之后的一次性钩子 */
  extraHooks?: readonly TurnPostHook[];
  /** 钩子注册表；缺省使用应用级 turnPostHookRegistry */
  registry?: TurnPostHookRegistry;
  /** 落库后的纯文本回调：接力链用它把上一位的气泡接进下一位的上下文 */
  onFinalText?: (text: string) => void;
}

/**
 * 回合收尾总入口：纯函数结算 → 回写消息（含独白）→ 交回接力链 → 依序跑后置钩子。
 * 主链路只传数据与依赖，不再关心标记顺序、toast、账本演化与事件广播的细节。
 */
export async function settleTurn(params: SettleTurnParams): Promise<TurnSettlement> {
  const { deps } = params;
  const settlement = finalizeTurnReply({
    raw: params.raw,
    prefix: params.prefix ?? '',
    baseVariables: params.baseVariables,
    autoCandidates: params.autoCandidates,
    excludeNames: params.excludeNames,
    resolveSpeaker: params.resolveSpeaker,
  });
  const extra = buildMessageExtra(settlement, params.innerThought);
  if (settlement.textChanged || Object.keys(extra).length > 0) {
    params.updateMessageContent(
      deps.sessionId,
      params.messageId,
      settlement.cleanText,
      false,
      extra
    );
  }
  params.onFinalText?.(settlement.cleanText);
  const ctx: TurnPostContext = {
    sessionId: deps.sessionId,
    messageId: params.messageId,
    text: settlement.cleanText,
    settlement,
    responder: params.responder,
    speakerCharacter: params.speakerCharacter,
  };
  await runTurnPostHooks(buildTurnPostHooks(deps, params.extraHooks, params.registry), ctx);
  return settlement;
}
