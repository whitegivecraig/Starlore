import type {
  ApiConfig,
  Character,
  ChatMessage,
  OpenAIMessage,
  PlotPlan,
  UserPersona,
  Worldbook,
  WorldLedger,
} from '../types/index.ts';
import {
  applyWorldbookGlobalLoreBudget,
  applyWorldbookGlobalLoreTokenBudget,
  DEFAULT_MAX_PROMPT_CHARS,
  estimateTokens,
  pickActiveCast,
  resolvePromptInputTokenBudget,
  resolveWorldbookBudget,
  resolveWorldbookTokenBudget,
  selectBudgetedWorldbookEntries,
  selectBudgetedWorldbookEntriesByTokens,
  trimHistoryByCharBudget,
  trimHistoryByTokenBudget,
} from './contextBudget.ts';
import { replaceMacros, type VariableMap } from './macroEngine.ts';
import { normalizePromptBlocks, type BuiltinPromptKey } from './promptPreset.ts';
import {
  buildCastRulesSections,
  buildPlotSection,
  buildSceneRulesSections,
} from './promptSections.ts';
import { retrieveRelevantHistory, type RagSnippet } from './ragMemory.ts';
import { parseSpeakerMarker } from './speakerMarker.ts';
import type { EverMemoryStats } from './memory/memoryPrompt.ts';
import { extractSectionBody } from './sessionMemory.ts';
import { matchWorldbook, matchWorldbookEntries } from './worldbookMatch.ts';
import {
  filterMessagesForSpeaker,
  formatPendingTasksSection,
  normalizeWorldLedger,
} from './worldState.ts';

export { matchWorldbookEntries };

export function replacePlaceholders(
  text: string,
  charName: string,
  userName: string
): string {
  return replaceMacros(text, { charName, userName });
}

/**
 * 场景模式：
 * - multi：多人同场，场景里所有身份面具的发言都进上下文，按发言人加前缀区分
 * - solo：单线隔离，只保留当前面具的发言，旧发言只显示不参与上下文
 */
export type SceneMode = 'multi' | 'solo';

/** 这一条回复由谁发：主角、用户的某个面具，或剧情里登场的配角 */
export interface Responder {
  kind: 'main' | 'persona' | 'cast' | 'auto';
  id: string;
  name: string;
  description?: string;
  /** auto 模式下允许模型选择的名字 */
  candidates?: string[];
}

export function resolveSceneMode(session?: { sceneMode?: SceneMode }): SceneMode {
  return session?.sceneMode ?? 'multi';
}

/** 开场白里的 {{user}} 该替换成谁：多人同场时优先用第一个开口的人 */
export function resolveOpeningName(
  history: ChatMessage[],
  currentName: string,
  mode: SceneMode
): string {
  if (mode !== 'multi') return currentName;
  const firstUser = history.find((m) => m.role === 'user' && m.personaName);
  return firstUser?.personaName || currentName;
}

export interface BuiltPromptResult {
  messages: OpenAIMessage[];
  matchedEntries: string[];
  /** 被隔离（属于其他面具）而没进上下文的发言条数 */
  isolatedCount: number;
  /** 因战争迷雾（仅其他角色知情）而没进上下文的消息条数 */
  foggedCount: number;
  /** 本场景出现过的说话人名字（含当前面具） */
  speakerNames: string[];
  sceneMode: SceneMode;
  /** 因为超出上下文窗口被丢弃的更早消息条数 */
  omittedCount: number;
  /** 最终发送给模型的总字符数估算（便于调试与防爆监控） */
  estimatedChars: number;
  /** 最终发送给模型的总 Token 数估算 */
  estimatedTokens: number;
  /** 预算模式 */
  budgetMode: 'chars' | 'tokens';
  /** 上下文透视器的数据源：各段占比、命中与被裁条目 */
  breakdown: ContextBreakdown;
}

/** 提示词里某一段实际注入的体量 */
export interface PromptSectionStat {
  key: string;
  label: string;
  chars: number;
  tokens: number;
  /** @D 深度插入：这一段被插进了对话历史中间，而不是按顺序排在系统段 */
  atDepth?: boolean;
}

/** 上下文透视：让创作者看得见「这一轮到底塞了什么、什么被砍了」 */
export interface ContextBreakdown {
  sections: PromptSectionStat[];
  history: {
    chars: number;
    tokens: number;
    kept: number;
    omitted: number;
    /** 被战争迷雾过滤掉的消息条数 */
    fogged: number;
    /** 预算上限：字符模式是字数，Token 模式是 token；Infinity 表示不限 */
    limit: number;
  };
  worldbook: {
    /** 本轮实际占用（字符或 token，与 budgetMode 一致） */
    used: number;
    budget: number;
    matched: number;
    /** 因预算被裁掉的条目标题 */
    droppedTitles: string[];
  };
  rag: {
    /** 设置里是否开着 RAG */
    configured: boolean;
    /** 本轮是否真的跑了检索（只有存在被裁历史时才会跑） */
    enabled: boolean;
    hits: number;
  };
  total: { chars: number; tokens: number };
  memoryStats?: EverMemoryStats;
}

const SECTION_LABELS: Record<BuiltinPromptKey, string> = {
  system_directive: '系统指令',
  char_system_prompt: '角色卡附加指令',
  language_guard: '输出语言约束',
  memory: '长期记忆与 RAG',
  plot: '剧情大纲',
  char_profile: '角色档案',
  world_lore: '世界观总纲',
  world_entries: '生效设定条目',
  cast: '在场配角',
  persona: '我的面具',
  scene_rules: '场景规则',
  chat_history: '对话历史',
};

/** 世界状态文本块的字数上限：精简结构，不挤占世界书预算 */
const WORLD_STATE_MAX_CHARS = 300;
/** 立场行最多列几个角色：多角色同场时也只提醒真正需要被看见的那几位 */
const WORLD_STATE_MAX_STANCES = 5;
/** 离队待办段独立限长：不挤占世界状态 300 字预算，留一点余量给返程引导句 */
const PENDING_TASKS_MAX_CHARS = 320;

/**
 * 待办段落安全截断：只裁中间的任务行，标题与末尾的「返程引导」必须完整保留。
 * 引导句被切掉会让模型忘记「到点主动带角色回来」，比少一条待办更糟。
 */
function clipPendingTasksBlock(block: string): string {
  if (block.length <= PENDING_TASKS_MAX_CHARS) return block;
  const lines = block.split('\n');
  const header = lines[0];
  const guide = lines[lines.length - 1];
  const taskBudget = Math.max(
    40,
    PENDING_TASKS_MAX_CHARS - header.length - 1 - guide.length - 1
  );
  let used = 0;
  const kept: string[] = [];
  for (const line of lines.slice(1, -1)) {
    if (used + line.length + 1 > taskBudget) break;
    kept.push(line);
    used += line.length + 1;
  }
  return [header, ...kept, guide].join('\n');
}

/**
 * 组装「角色当前意图」一行：只为在场 / 焦点角色注入，并按剩余字数预算逐条截断。
 * 返回空串表示这次不注入（没有候选、或一行都放不下）。
 */
function buildStanceLine(params: {
  ledger?: WorldLedger;
  nameOf: (id: string) => string;
  focusCharacterIds: readonly string[];
  budgetChars: number;
}): string {
  const stances = params.ledger?.stances;
  if (!stances || typeof stances !== 'object') return '';
  const focus = params.focusCharacterIds.map((id) => id.trim()).filter(Boolean);
  const focusSet = new Set(focus);
  const entries = Object.entries(stances).filter(([id, stance]) => {
    if (typeof stance !== 'string' || !id.trim() || !stance.trim()) return false;
    // 有在场信息时严格只注入在场 / 焦点角色；旧存档缺 presentCharacterIds 时才退回全表
    return focusSet.size === 0 || focusSet.has(id);
  });
  if (entries.length === 0) return '';

  const prefix = '角色当前意图：';
  let line = prefix;
  let used = 0;
  for (const [id, stance] of entries.slice(0, WORLD_STATE_MAX_STANCES)) {
    const piece = `${used > 0 ? '；' : ''}${params.nameOf(id) || id}=${stance}`;
    if (prefix.length + piece.length > params.budgetChars) break;
    line += piece;
    used += 1;
  }
  return used > 0 ? line : '';
}

/**
 * 把结构化世界账本压成一段精简的系统提示。
 * 只放当前有效字段；超过上限时截断，避免长篇设定挤掉正文预算。
 */
function buildWorldStateSection(
  ledger?: WorldLedger,
  nameOf: (id: string) => string = (id) => id,
  focusCharacterIds: readonly string[] = []
): string {
  if (!ledger) return '';
  const lines: string[] = [];

  const timeLabel = ledger.timeLabel?.trim();
  if (timeLabel) lines.push(`时间：${timeLabel}`);
  const weather = ledger.weather?.trim();
  if (weather) lines.push(`天气：${weather}`);
  const location = ledger.location?.trim();
  if (location) lines.push(`地点：${location}`);

  const present = (ledger.presentCharacterIds ?? []).map((id) => id.trim()).filter(Boolean);
  if (present.length > 0) lines.push(`在场角色：${present.join('、')}`);

  const inventory = Object.entries(ledger.inventory ?? {}).flatMap(([owner, items]) =>
    Array.isArray(items) && items.length > 0 ? [`${owner === 'player' ? '玩家' : nameOf(owner)}(${items.join('、')})`] : []
  );
  if (inventory.length > 0) lines.push(`持有物品：${inventory.join('、')}`.slice(0, 120));

  const flags = Object.entries(ledger.flags ?? {})
    .filter(([k, v]) => k.trim() && (typeof v === 'string' ? v.trim() : true))
    .slice(-8)
    .map(([k, v]) => `${k.trim()}=${String(v).slice(0, 24)}`);
  if (flags.length > 0) { const s = `世界标记：${flags.join('，')}`; lines.push(s.length > 120 ? `${s.slice(0, 119)}…` : s); }

  const header = '【当前世界状态｜结构化事实，叙述需保持一致】';
  const usedChars = header.length + 1 + lines.join('\n').length;
  const stanceLine = buildStanceLine({ ledger, nameOf, focusCharacterIds, budgetChars: WORLD_STATE_MAX_CHARS - usedChars - 1 });
  if (stanceLine) lines.push(stanceLine);

  if (lines.length === 0) return '';
  const text = `${header}\n${lines.join('\n')}`;
  return text.length > WORLD_STATE_MAX_CHARS
    ? `${text.slice(0, WORLD_STATE_MAX_CHARS - 1)}…`
    : text;
}

export function buildPromptMessages(params: {
  character: Character;
  persona: UserPersona;
  worldbook?: Worldbook;
  history: ChatMessage[];
  apiConfig: ApiConfig;
  sceneMode?: SceneMode;
  /** 剧情中已登场的配角（由模型一并扮演） */
  cast?: Character[];
  /** 是否允许剧情自动引入新人物（关闭后回到「只有主角 + 我」的经典模式） */
  allowNewCast?: boolean;
  /** 全部用户面具的名字：这些是已存在的人，绝不能被登记成「新登场」 */
  allPersonaNames?: string[];
  /** 这一条回复交由谁说：不传则默认主角 */
  responder?: Responder;
  /** 玩家给本存档规定的大致剧情与玩法；未启用时忽略 */
  plot?: PlotPlan;
  /** 本存档的长期摘要（由 sessionMemory 组装） */
  localMemory?: string;
  /** 同一世界观下其他存档的共享记忆 */
  worldMemory?: string;
  /** 当前存档的 MVU 变量表（用于 {{getvar::...}} 等宏替换） */
  variables?: VariableMap;
  /** 若外层已异步通过 SQLite FTS5 / Embedding 召回，直接复用，避免主线程重扫 */
  precomputedRagHits?: RagSnippet[];
  /** 是否在提示词中注入好感度与情绪追踪引导（默认开启） */
  trackAffection?: boolean;
  /** 当前这条回复的发言角色 id：设置后按战争迷雾过滤只有其他角色知情的消息 */
  targetCharacterId?: string;
  /** 结构化世界状态：用于系统提示注入与世界书条件触发 */
  worldState?: WorldLedger;
  memoryStats?: EverMemoryStats;
}): BuiltPromptResult {
  const { character, persona, worldbook, history, apiConfig } = params;
  const cast = params.cast ?? [];
  const allowNewCast = params.allowNewCast !== false;
  const mode: SceneMode = params.sceneMode ?? 'multi';
  const responder: Responder = params.responder ?? {
    kind: 'main',
    id: character.id,
    name: character.name,
  };
  const charName = character.name;
  const userName = persona.name;
  const matchedEntries: string[] = [];
  /** 因预算被裁掉的条目标题：透视器要明确告诉用户少了哪几条 */
  const droppedEntryTitles: string[] = [];
  let worldbookMatchedCount = 0;
  /** 实际注入的世界书条目，末尾统计占用时要用 */
  let budgetedEntriesForStats: NonNullable<typeof worldbook>['entries'] = [];

  const worldState = params.worldState ? normalizeWorldLedger(params.worldState) : undefined;

  // 战争迷雾：先按当前发言角色过滤，再做原有的 user / assistant 清洗
  const conversationalMessages = history.filter(
    (m) => m.role === 'user' || m.role === 'assistant'
  );
  const visibleMessages = params.targetCharacterId
    ? filterMessagesForSpeaker(conversationalMessages, params.targetCharacterId)
    : conversationalMessages;
  const foggedCount = conversationalMessages.length - visibleMessages.length;
  const validMessages = visibleMessages;

  const lastMessage = validMessages[validMessages.length - 1]?.content ?? '';
  const lastUserMessage =
    [...validMessages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const lastCharMessage =
    [...validMessages].reverse().find((m) => m.role === 'assistant')?.content ?? '';
  const mutableVars: VariableMap = { ...(params.variables ?? {}) };
  const rp = (s: string) =>
    replaceMacros(s, {
      charName,
      userName,
      variables: mutableVars,
      mutableVars,
      lastMessage,
      lastUserMessage,
      lastCharMessage,
    });

  // 开场白只认「第一条且是角色发言」的情况；若首条是用户发言，
  // 它属于某个面具，绝不能当开场白带进上下文
  const openingMsg =
    validMessages.length > 0 && validMessages[0].role === 'assistant'
      ? validMessages[0]
      : undefined;
  const restMessages = openingMsg ? validMessages.slice(1) : validMessages;

  // 场景中出现过的说话人（含当前面具）
  const speakerOrder: string[] = [];
  const speakerNameById = new Map<string, string>();
  for (const m of validMessages) {
    if (m.kind === 'directive' || !m.personaId) continue;
    if (!speakerNameById.has(m.personaId)) {
      speakerOrder.push(m.personaId);
      speakerNameById.set(m.personaId, m.personaName || '另一位人物');
    }
  }
  if (!speakerNameById.has(persona.id)) {
    speakerOrder.push(persona.id);
    speakerNameById.set(persona.id, userName);
  }
  const speakerNames = speakerOrder.map((id) => speakerNameById.get(id)!);

  const belongsToPersona = (m: ChatMessage) =>
    m.kind === 'directive' || !m.personaId || m.personaId === persona.id;
  const turns = mode === 'multi' ? restMessages : restMessages.filter(belongsToPersona);
  const isolatedCount = restMessages.length - turns.length;
  const multiSpeaker = mode === 'multi' && speakerOrder.length > 1;

  const historyMessages: OpenAIMessage[] = [];
  if (openingMsg) {
    const rawOpening = openingMsg.rawContent ?? character.firstMessage;
    const openingName = resolveOpeningName(validMessages, userName, mode);
    historyMessages.push({
      role: 'assistant',
      content: rawOpening
        ? replacePlaceholders(rawOpening, charName, openingName)
        : openingMsg.content,
    });
  }
  // 仅多 AI 发言人或配角代答时注入 [角色发言] 标记，避免单角色模仿叠加前缀
  const multiAiSpeaker = turns.some((m) => m.role === 'assistant' && !!m.speakerId && m.speakerId !== character.id);
  for (const m of turns) {
    if (m.role === 'user' && m.kind === 'directive') {
      historyMessages.push({
        role: 'user',
        content:
          `【剧情推进指令｜这是旁白，不是任何角色的台词，也不是某人在对话】\n` +
          `${m.content}\n` +
          `（请据此推进时间与场景，直接描写之后的事件与人物反应；不要把指令原文写进正文，` +
          `也不要让人物复述或评价这条指令。）`,
      });
      continue;
    }
    if (m.role === 'assistant') {
      const cleaned = parseSpeakerMarker(m.content).clean;
      historyMessages.push({ role: 'assistant', content: multiAiSpeaker && m.speakerName ? `[${m.speakerName}发言] ${cleaned}` : cleaned });
      continue;
    }
    const speaker = m.personaId ? speakerNameById.get(m.personaId) : undefined;
    const content =
      m.role === 'user' && multiSpeaker && speaker ? `${speaker}：${m.content}` : m.content;
    historyMessages.push({ role: m.role as 'user' | 'assistant', content });
  }

  // 世界书触发与预算控制
  const useTokenBudget = apiConfig.experimentalTokenBudget === true;
  const wbBudget = useTokenBudget
    ? resolveWorldbookTokenBudget(apiConfig.worldbookTokenBudget)
    : resolveWorldbookBudget(apiConfig.worldbookBudget);
  let wbUsed = 0;
  let worldLoreSection = '';
  let worldEntriesSection = '';
  const atDepthEntries: NonNullable<typeof worldbook>['entries'] = [];

  if (worldbook) {
    if (worldbook.globalLore.trim()) {
      if (useTokenBudget) {
        const lore = applyWorldbookGlobalLoreTokenBudget(
          worldbook,
          rp(worldbook.globalLore.trim()),
          wbBudget
        );
        worldLoreSection = lore.section;
        wbUsed += lore.usedTokens;
      } else {
        const lore = applyWorldbookGlobalLoreBudget(
          worldbook,
          rp(worldbook.globalLore.trim()),
          wbBudget
        );
        worldLoreSection = lore.section;
        wbUsed += lore.used;
      }
    }
    const texts = historyMessages.map((m) => m.content.toLowerCase());
    const activeEntries = matchWorldbook(worldbook, {
      fullText: texts.join('\n'),
      recent: texts,
      seed: validMessages[validMessages.length - 1]?.id ?? '',
      worldState,
    }).entries;

    const budgeted = useTokenBudget
      ? selectBudgetedWorldbookEntriesByTokens(
          activeEntries,
          wbBudget,
          wbUsed,
          worldLoreSection.length > 0,
          rp
        )
      : selectBudgetedWorldbookEntries(
          activeEntries,
          wbBudget,
          wbUsed,
          worldLoreSection.length > 0,
          rp
        );
    const budgetedEntries = budgeted.kept;
    budgetedEntriesForStats = budgetedEntries;
    worldbookMatchedCount = activeEntries.length;
    droppedEntryTitles.push(...budgeted.dropped.map((e) => e.title));
    matchedEntries.push(...budgetedEntries.map((e) => e.title));

    const defaultEntries = budgetedEntries.filter((e) => e.position !== 'at_depth');
    for (const e of budgetedEntries) {
      if (e.position === 'at_depth') atDepthEntries.push(e);
    }

    if (defaultEntries.length > 0) {
      const keptLines = defaultEntries.map((e) => `- ${e.title}：${rp(e.content.trim())}`);
      worldEntriesSection = `【当前生效的设定条目】\n` + keptLines.join('\n');
    }
  }

  // @D 精准深度锚点插入
  if (atDepthEntries.length > 0) {
    const baseLen = historyMessages.length;
    const sortedDepth = [...atDepthEntries].sort(
      (a, b) => Math.max(0, a.depth ?? 4) - Math.max(0, b.depth ?? 4)
    );
    for (const entry of sortedDepth) {
      const d = Math.max(0, Math.floor(entry.depth ?? 4));
      const at = Math.max(0, baseLen - d);
      historyMessages.splice(at, 0, {
        role: entry.role ?? 'system',
        content: `【世界书设定 · ${entry.title}】\n${rp(entry.content.trim())}`,
      });
    }
  }

  // 作者注释
  const authorNote = character.authorNote?.trim();
  if (authorNote) {
    const at = Math.max(0, historyMessages.length - 4);
    historyMessages.splice(at, 0, {
      role: 'system',
      content: `【作者注释｜写作要求，不是剧情内容，不要复述】\n${rp(authorNote)}`,
    });
  }

  const windowSize = Math.max(2, apiConfig.contextWindow || 20);
  const countOmitted = Math.max(0, historyMessages.length - windowSize);
  let omittedHistory = countOmitted > 0 ? historyMessages.slice(0, countOmitted) : [];
  let trimmedHistory = historyMessages.slice(-windowSize);

  // 主动唤醒信号：在场角色、账本里的离队待办、本存档记忆里的关系与悬念。
  // 只用于「戏份排序」，不改变原有基础分（无这些信号时结果与旧版一致）。
  const pendingTasks = Array.isArray(worldState?.pendingTasks) ? worldState.pendingTasks : [];
  const pendingTaskCharacterIds = Array.from(
    new Set(
      pendingTasks
        .map((task) => (typeof task.characterId === 'string' ? task.characterId.trim() : ''))
        .filter(Boolean)
    )
  );
  const pendingTaskCharacterNames = Array.from(
    new Set(
      pendingTasks
        .map((task) =>
          typeof task.characterName === 'string' ? task.characterName.trim() : ''
        )
        .filter(Boolean)
    )
  );
  const memoryHintParts = [
    extractSectionBody(params.localMemory ?? '', '未解决悬念'),
    extractSectionBody(params.localMemory ?? '', '关系现状'),
  ]
    .map((part) => part.trim())
    .filter(Boolean);
  const memoryHintText = memoryHintParts.length > 0 ? memoryHintParts.join('\n') : undefined;

  const activeCast = pickActiveCast(cast, validMessages, responder, {
    presentCharacterIds: worldState?.presentCharacterIds,
    pendingTaskCharacterIds,
    pendingTaskCharacterNames,
    memoryHintText,
  });
  const sections: Record<BuiltinPromptKey, string[]> = {
    system_directive: [],
    char_system_prompt: [],
    language_guard: [
      `【输出语言】全程用中文叙述与对话。不要把孤立的英文单词、字母碎片或未翻译的外文混进中文句子` +
        `（例如不要写「Tell 出来」「笑 pocket 一下」这类中英夹杂）；外来词与专有名词要自然融入中文表达。`,
    ],
    memory: [],
    plot: buildPlotSection({
      plot: params.plot,
      userName,
      hasDirective: turns.some((m) => m.kind === 'directive'),
      rp,
    }),
    char_profile: [
      `【角色档案：${charName}】\n` +
        (character.tagline ? `定位：${rp(character.tagline)}\n` : '') +
        (character.personality ? `性格设定：${rp(character.personality)}\n` : '') +
        (character.speakingStyle ? `说话风格：${rp(character.speakingStyle)}\n` : '') +
        (character.relationships ? `关系现状：${rp(character.relationships)}\n` : '') +
        (character.scenario ? `当前场景：${rp(character.scenario)}\n` : '') +
        (character.exampleDialogue
          ? `对话示例：\n${rp(character.exampleDialogue)}`
          : ''),
    ],
    world_lore: worldLoreSection ? [worldLoreSection] : [],
    world_entries: worldEntriesSection ? [worldEntriesSection] : [],
    cast: buildCastRulesSections({
      allowNewCast,
      charName,
      userName,
      allPersonaNames: params.allPersonaNames,
      cast,
      activeCast,
      rp,
    }),
    persona: [
      `【当前对话对象（{{user}}）信息】\n` +
        `名称：${userName}\n` +
        (persona.description ? `设定：${rp(persona.description)}\n` : '') +
        (persona.aiNotes?.trim() ? `AI 剧情补充：${rp(persona.aiNotes.trim())}\n` : '') +
        `（注意：请严格以当前「${userName}」的身份、年龄、性格与背景来调整你的态度、称呼和互动方式。）`,
    ],
    scene_rules: buildSceneRulesSections({
      multiSpeaker,
      speakerNames,
      userName,
      charName,
      character,
      activeCast,
      responder,
      isolatedCount,
      trackAffection: params.trackAffection,
      replyLengthChars: apiConfig.replyLengthChars,
      variables: mutableVars,
      rp,
    }),
    chat_history: [],
  };

  // 结构化世界状态：作为场景事实注入系统提示，独立统计，不占用世界书预算。
  // 立场行只为在场 / 焦点角色注入：在场列表 + 本轮发言目标，避免把已经离场的人塞回注意力中心。
  const stanceNameOf = (id: string): string => {
    if (id === character.id) return character.name;
    return cast.find((c) => c.id === id)?.name ?? id;
  };
  const stanceFocusIds = Array.from(
    new Set(
      [
        ...(worldState?.presentCharacterIds ?? []),
        params.targetCharacterId ?? '',
        responder.id ?? '',
      ]
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter(Boolean)
    )
  );
  const worldStateSection = buildWorldStateSection(worldState, stanceNameOf, stanceFocusIds);
  if (worldStateSection) sections.scene_rules.push(worldStateSection);
  // 离队待办独立成段，紧跟世界状态之后：不挤占 300 字预算与角色立场行。
  const pendingSection = formatPendingTasksSection(worldState, stanceNameOf);
  if (pendingSection) sections.scene_rules.push(clipPendingTasksBlock(pendingSection));

  if (apiConfig.systemDirective.trim()) {
    sections.system_directive.push(rp(apiConfig.systemDirective.trim()));
  }
  if (character.systemPrompt?.trim()) {
    sections.char_system_prompt.push(`【角色卡附加指令】\n${rp(character.systemPrompt.trim())}`);
  }

  let ragHitCount = 0;
  let ragEnabled = false;

  // 本存档记忆是「已经发生的事实」；跨存档共享记忆由 worldMemoryText 自行按往事 / 平行线软化，
  // 这里不再统一扣上「已确立事实、不要推翻」的帽子。
  const localMemory = params.localMemory?.trim();
  const worldMemory = params.worldMemory?.trim();
  if (localMemory) {
    sections.memory.push(
      `【长期记忆｜本存档已发生的事实，不是当前对话】\n${localMemory}` +
        `\n（按这些事实接续剧情：不要推翻、不要重复演一遍。）`
    );
  }
  // 跨存档记忆由 worldMemoryText 内部按「世界观共享记忆 / 往事 / 平行线」各自声明语气，
  // 这里只给一个中性容器头：整段扣上「仅作参考」会把开头的编年史一起降级。
  if (worldMemory) {
    sections.memory.push(`【世界观与跨存档记忆】\n${worldMemory}`);
  }
  if (apiConfig.enableRag !== false && omittedHistory.length > 0) {
    const ragHits =
      params.precomputedRagHits ??
      retrieveRelevantHistory(omittedHistory, trimmedHistory, apiConfig.ragTopK ?? 3);
    ragEnabled = true;
    ragHitCount = ragHits.length;
    if (ragHits.length > 0) {
      sections.memory.push(
        `【相关历史记忆检索（RAG）｜以下均为此前已发生过的早期剧情，仅作前情参考，切勿重复再演一遍】\n` +
          ragHits
            .map((h) => `- [${h.role === 'user' ? userName : charName}] ${h.content}`)
            .join('\n')
      );
    }
  }

  // 预设编排器：提前拆分出 @D 深度自定义块，计入非历史预算后再按深度插进对话历史
  const presetBlocks = normalizePromptBlocks(apiConfig.promptPreset);
  const atDepthCustomBlocks = presetBlocks
    .filter((b) => b.enabled && b.kind === 'custom' && b.position === 'at_depth')
    .map((b) => ({
      role: b.role,
      depth: Math.max(0, Math.floor(b.depth ?? 4)),
      content: rp((b.content ?? '').trim()).trim(),
    }))
    .filter((b) => b.content.length > 0);

  const customPresetChars = presetBlocks
    .filter((b) => b.enabled && b.kind === 'custom' && b.position !== 'at_depth')
    .reduce((sum, b) => sum + rp((b.content ?? '').trim()).trim().length, 0);

  const nonHistoryChars =
    Object.entries(sections)
      .filter(([k]) => k !== 'chat_history')
      .reduce((sum, [, arr]) => sum + arr.join('\n\n').length, 0) +
    customPresetChars +
    atDepthCustomBlocks.reduce((sum, b) => sum + b.content.length, 0);

  const trimmed = useTokenBudget
    ? (() => {
        const nonHistoryTokens =
          Object.entries(sections)
            .filter(([k]) => k !== 'chat_history')
            .reduce((sum, [, arr]) => sum + estimateTokens(arr.join('\n\n')), 0) +
          estimateTokens(
            presetBlocks
              .filter((b) => b.enabled && b.kind === 'custom' && b.position !== 'at_depth')
              .map((b) => rp((b.content ?? '').trim()).trim())
              .join('\n')
          ) +
          atDepthCustomBlocks.reduce((sum, b) => sum + estimateTokens(b.content) + 6, 0);
        return trimHistoryByTokenBudget({
          trimmedHistory,
          omittedHistory,
          maxInputTokens: resolvePromptInputTokenBudget(apiConfig.maxPromptTokens),
          nonHistoryTokens,
        });
      })()
    : trimHistoryByCharBudget({
        trimmedHistory,
        omittedHistory,
        maxPromptChars: apiConfig.maxPromptChars,
        nonHistoryChars,
      });
  trimmedHistory = trimmed.trimmedHistory;
  omittedHistory = trimmed.omittedHistory;
  const omittedCount = omittedHistory.length;

  const finalHistory = [...trimmedHistory];
  if (atDepthCustomBlocks.length > 0) {
    const baseLen = finalHistory.length;
    const sortedCustomDepth = [...atDepthCustomBlocks].sort((a, b) => a.depth - b.depth);
    for (const blk of sortedCustomDepth) {
      const at = Math.max(0, baseLen - blk.depth);
      finalHistory.splice(at, 0, { role: blk.role, content: blk.content });
    }
  }

  // 按预设编排器顺序组装最终 OpenAI messages
  const messages: OpenAIMessage[] = [];
  let sysBuffer: string[] = [];
  const flushSystem = () => {
    if (sysBuffer.length > 0) {
      messages.push({ role: 'system', content: sysBuffer.join('\n\n') });
      sysBuffer = [];
    }
  };

  for (const block of presetBlocks) {
    if (!block.enabled) continue;
    if (block.kind === 'custom' && block.position === 'at_depth') continue;
    if (block.kind === 'builtin' && block.builtinKey === 'chat_history') {
      flushSystem();
      messages.push(...finalHistory);
      continue;
    }

    const chunk =
      block.kind === 'builtin' && block.builtinKey
        ? sections[block.builtinKey].join('\n\n').trim()
        : rp((block.content ?? '').trim()).trim();

    if (!chunk) continue;
    if (block.role === 'system') {
      sysBuffer.push(chunk);
    } else {
      flushSystem();
      messages.push({ role: block.role, content: chunk });
    }
  }
  flushSystem();

  const estimatedChars = messages.reduce((sum, m) => sum + m.content.length, 0);
  const estimatedTokens = messages.reduce(
    (sum, m) => sum + estimateTokens(m.content) + 6,
    0
  );

  // ── 上下文透视：按预设编排顺序逐段统计实际注入体量 ──
  const sectionStats: PromptSectionStat[] = [];
  for (const block of presetBlocks) {
    if (!block.enabled) continue;
    if (block.kind === 'builtin' && block.builtinKey === 'chat_history') continue;
    const isAtDepth = block.kind === 'custom' && block.position === 'at_depth';
    const content =
      block.kind === 'builtin' && block.builtinKey
        ? sections[block.builtinKey].join('\n\n').trim()
        : rp((block.content ?? '').trim()).trim();
    if (!content) continue;
    sectionStats.push({
      key: block.kind === 'builtin' && block.builtinKey ? block.builtinKey : `custom:${block.id}`,
      label:
        block.kind === 'builtin' && block.builtinKey
          ? SECTION_LABELS[block.builtinKey]
          : `自定义块：${block.name}`,
      chars: content.length,
      tokens: estimateTokens(content),
      atDepth: isAtDepth || undefined,
    });
  }

  const historyChars = finalHistory.reduce((sum, m) => sum + m.content.length, 0);
  const historyTokens = finalHistory.reduce((sum, m) => sum + estimateTokens(m.content) + 6, 0);
  const historyLimit = useTokenBudget
    ? resolvePromptInputTokenBudget(apiConfig.maxPromptTokens)
    : apiConfig.maxPromptChars === 0
      ? Number.POSITIVE_INFINITY
      : Math.max(6000, apiConfig.maxPromptChars ?? DEFAULT_MAX_PROMPT_CHARS);

  const worldbookUsed =
    wbUsed +
    (useTokenBudget
      ? budgetedEntriesForStats.reduce(
          (sum, e) => sum + estimateTokens(rp(e.content.trim())) + estimateTokens(e.title) + 6,
          0
        )
      : budgetedEntriesForStats.reduce(
          (sum, e) => sum + rp(e.content.trim()).length + e.title.length + 12,
          0
        ));

  const breakdown: ContextBreakdown = {
    sections: sectionStats,
    history: {
      chars: historyChars,
      tokens: historyTokens,
      kept: finalHistory.length,
      omitted: omittedCount,
      fogged: foggedCount,
      limit: historyLimit,
    },
    worldbook: {
      used: worldbookUsed,
      budget: wbBudget,
      matched: worldbookMatchedCount,
      droppedTitles: droppedEntryTitles,
    },
    rag: {
      configured: apiConfig.enableRag !== false,
      enabled: ragEnabled,
      hits: ragHitCount,
    },
    total: { chars: estimatedChars, tokens: estimatedTokens },
    memoryStats: params.memoryStats,
  };

  return {
    messages,
    matchedEntries,
    isolatedCount,
    foggedCount,
    speakerNames,
    sceneMode: mode,
    omittedCount,
    estimatedChars,
    estimatedTokens,
    budgetMode: useTokenBudget ? 'tokens' : 'chars',
    breakdown,
  };
}
