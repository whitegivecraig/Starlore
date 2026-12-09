import type {
  ApiConfig,
  Character,
  ChatMessage,
  OpenAIMessage,
  PlotPlan,
  UserPersona,
  Worldbook,
} from '../types';
import { normalizePlotPlan } from './plotPlan.ts';
import { buildAffectionPrompt } from './affection.ts';
import { replaceMacros, type VariableMap } from './macroEngine.ts';
import { normalizePromptBlocks, type BuiltinPromptKey } from './promptPreset.ts';
import { retrieveRelevantHistory, type RagSnippet } from './ragMemory.ts';
import { matchWorldbook, matchWorldbookEntries } from './worldbookMatch.ts';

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
  /** 本场景出现过的说话人名字（含当前面具） */
  speakerNames: string[];
  sceneMode: SceneMode;
  /** 因为超出上下文窗口被丢弃的更早消息条数 */
  omittedCount: number;
  /** 最终发送给模型的总字符数估算（便于调试与防爆监控） */
  estimatedChars: number;
}

const DEFAULT_MAX_PROMPT_CHARS = 24_000;
const WORLDBOOK_CHAR_BUDGET = 3600;
const MAX_ACTIVE_CAST = 5;

function pickActiveCast(
  cast: Character[],
  recentMessages: ChatMessage[],
  responder: Responder
): Character[] {
  if (cast.length <= MAX_ACTIVE_CAST) return cast;
  const recentText = recentMessages
    .slice(-12)
    .map((m) => `${m.speakerName || ''}\n${m.content}`)
    .join('\n');
  const scored = cast.map((c, idx) => {
    let score = idx; // 越晚登场的配角基础分越高
    if (responder.kind === 'cast' && responder.id === c.id) score += 10_000;
    else if (c.name && recentText.includes(c.name)) score += 1_000;
    return { c, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, MAX_ACTIVE_CAST).map((x) => x.c);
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

  const validMessages = history.filter(
    (m) => m.role === 'user' || m.role === 'assistant'
  );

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
    // 剧情推进指令是旁白，不是某个面具的发言，不参与「在场人物」判断
    if (m.kind === 'directive') continue;
    if (!m.personaId) continue;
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

  // multi：全量保留；solo：只留当前面具（无 personaId 的老数据视为当前面具）
  // 剧情指令属于「导演」视角，任何模式下都不隔离
  const belongsToPersona = (m: ChatMessage) =>
    m.kind === 'directive' || !m.personaId || m.personaId === persona.id;
  const turns = mode === 'multi' ? restMessages : restMessages.filter(belongsToPersona);
  const isolatedCount = restMessages.length - turns.length;

  // 多个说话人时给 user 发言加「名字：」前缀，避免模型把不同人物混成一个人
  const multiSpeaker = mode === 'multi' && speakerOrder.length > 1;

  const historyMessages: OpenAIMessage[] = [];
  if (openingMsg) {
    // 优先用带占位符的原文重新渲染，保证称呼与「当时在场的人」一致
    const rawOpening = openingMsg.rawContent ?? character.firstMessage;
    const openingName = resolveOpeningName(history, userName, mode);
    historyMessages.push({
      role: 'assistant',
      content: rawOpening
        ? replacePlaceholders(rawOpening, charName, openingName)
        : openingMsg.content,
    });
  }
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
    if (m.role === 'assistant' && m.speakerName) {
      // AI 扮演面具/配角时留下的发言，要标出是谁说的，否则下次会被当成主角的话。
      // 用方括号标记而不是裸的「名字：」——后者会被模型当成回复模板，在下一轮正文开头
      // 也写一遍「阿澈：」，造成「阿澈：阿澈愣住了……」这种冗余前缀。
      historyMessages.push({ role: 'assistant', content: `[${m.speakerName}发言] ${m.content}` });
      continue;
    }
    const speaker = m.personaId ? speakerNameById.get(m.personaId) : undefined;
    const content =
      m.role === 'user' && multiSpeaker && speaker ? `${speaker}：${m.content}` : m.content;
    historyMessages.push({ role: m.role as 'user' | 'assistant', content });
  }

  // 世界书触发：正则 / 逻辑门 / 扫描深度 / 时序(sticky/cooldown/delay) / 顺序 / 概率 / 递归 / @D 深度插入
  const wbBudget =
    apiConfig.worldbookBudget === 0
      ? Number.POSITIVE_INFINITY
      : Math.max(600, apiConfig.worldbookBudget ?? WORLDBOOK_CHAR_BUDGET);
  let wbUsed = 0;

  let worldLoreSection = '';
  let worldEntriesSection = '';
  const atDepthEntries: NonNullable<typeof worldbook>['entries'] = [];
  if (worldbook) {
    if (worldbook.globalLore.trim()) {
      let loreText = rp(worldbook.globalLore.trim());
      if (Number.isFinite(wbBudget)) {
        // 总纲最多占用世界书预算的 60%（至少 800 字），留出空间给按需触发条目
        const loreCap = Math.max(800, Math.floor(wbBudget * 0.6));
        if (loreText.length > loreCap) {
          loreText = `${loreText.slice(0, loreCap)}…（世界观总纲已按世界书预算截断）`;
        }
      }
      worldLoreSection = `【世界观总纲：${worldbook.name}】\n${loreText}`;
      wbUsed += worldLoreSection.length;
    }
    const texts = historyMessages.map((m) => m.content.toLowerCase());
    const activeEntries = matchWorldbook(worldbook, {
      fullText: texts.join('\n'),
      recent: texts,
      seed: validMessages[validMessages.length - 1]?.id ?? '',
    }).entries;

    // 所有命中条目（含 @D 深度条目）统一受 worldbookBudget 约束，按 order 顺序优先保留
    const budgetedEntries: NonNullable<typeof worldbook>['entries'] = [];
    for (const e of activeEntries) {
      const contentLen = rp(e.content.trim()).length + e.title.length + 12;
      const hasAny = budgetedEntries.length > 0 || worldLoreSection.length > 0;
      if (hasAny && Number.isFinite(wbBudget) && wbUsed + contentLen > wbBudget) {
        continue;
      }
      budgetedEntries.push(e);
      wbUsed += contentLen;
    }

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

  // @D 精准深度锚点插入：按 depth 从小到大（即插入位置从后往前）插进对话历史，互不偏移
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

  // 作者注释：贴着最近几轮插进去，比放在系统消息里更能压住文风漂移
  const authorNote = character.authorNote?.trim();
  if (authorNote) {
    const noteDepth = 4;
    const at = Math.max(0, historyMessages.length - noteDepth);
    historyMessages.splice(at, 0, {
      role: 'system',
      content: `【作者注释｜写作要求，不是剧情内容，不要复述】\n${rp(authorNote)}`,
    });
  }

  const windowSize = Math.max(2, apiConfig.contextWindow || 20);
  const countOmitted = Math.max(0, historyMessages.length - windowSize);
  let omittedHistory = countOmitted > 0 ? historyMessages.slice(0, countOmitted) : [];
  let trimmedHistory = historyMessages.slice(-windowSize);

  const sections: Record<BuiltinPromptKey, string[]> = {
    system_directive: [],
    char_system_prompt: [],
    language_guard: [],
    memory: [],
    plot: [],
    char_profile: [],
    world_lore: worldLoreSection ? [worldLoreSection] : [],
    world_entries: worldEntriesSection ? [worldEntriesSection] : [],
    cast: [],
    persona: [],
    scene_rules: [],
    chat_history: [],
  };

  if (apiConfig.systemDirective.trim()) {
    sections.system_directive.push(rp(apiConfig.systemDirective.trim()));
  }

  // 角色卡自带的系统提示（SillyTavern 的 system_prompt）：语气与视角的硬约束
  if (character.systemPrompt?.trim()) {
    sections.char_system_prompt.push(`【角色卡附加指令】\n${rp(character.systemPrompt.trim())}`);
  }

  // 独立于用户可编辑的 systemDirective：老存档也能拿到中文输出约束
  sections.language_guard.push(
    `【输出语言】全程用中文叙述与对话。不要把孤立的英文单词、字母碎片或未翻译的外文混进中文句子` +
      `（例如不要写「Tell 出来」「笑 pocket 一下」这类中英夹杂）；外来词与专有名词要自然融入中文表达。`
  );

  // 长期记忆 + 纯前端 RAG 历史片段检索
  const memoryParts = [params.localMemory?.trim(), params.worldMemory?.trim()].filter(Boolean);
  if (memoryParts.length > 0) {
    sections.memory.push(
      `【长期记忆｜以下是已确立的事实，不是当前对话】\n${memoryParts.join('\n\n')}` +
        `\n（按这些事实接续剧情：不要推翻、不要重复演一遍；也不要把其他存档的人物直接搬进本场。）`
    );
  }
  if (apiConfig.enableRag !== false && omittedHistory.length > 0) {
    const ragHits =
      params.precomputedRagHits ??
      retrieveRelevantHistory(omittedHistory, trimmedHistory, apiConfig.ragTopK ?? 3);
    if (ragHits.length > 0) {
      sections.memory.push(
        `【相关历史记忆检索（RAG）】\n` +
          ragHits
            .map((h) => `- [${h.role === 'user' ? userName : charName}] ${h.content}`)
            .join('\n')
      );
    }
  }

  // 玩家规定的剧情走向 / 玩法：只注入已启用的，且放在角色档案之前，
  // 让模型先知道「这个故事要往哪走」，再按角色口吻演出来
  const plot = params.plot?.enabled ? normalizePlotPlan(params.plot) : null;
  if (
    plot &&
    (plot.premise.trim() || plot.rules.trim() || plot.goals.length > 0)
  ) {
    const plotLines = [`【玩家规定的剧情框架】`];
    if (plot.premise.trim()) {
      plotLines.push(`大致剧情：${rp(plot.premise.trim())}`);
    }
    const rules = plot.rules
      .split('\n')
      .map((line) => line.replace(/^\s*[-•\d.、]+\s*/, '').trim())
      .filter(Boolean);
    if (rules.length > 0) {
      plotLines.push(`玩法规则（逐条遵守）：\n${rules.map((r) => `- ${rp(r)}`).join('\n')}`);
    }
    if (plot.goals.length > 0) {
      const goalLines = plot.goals.map(
        (g, i) => `${i + 1}. [${g.done ? '已达成' : '待推进'}] ${rp(g.text)}`
      );
      plotLines.push(`阶段目标（按序号推进）：\n${goalLines.join('\n')}`);
    }
    const attitude =
      plot.strictness === 'strict'
        ? `严格程度：严格。按上面的走向与玩法推进，不要另起炉灶、不要跳到后续阶段，也不要改写已确立的设定。`
        : plot.strictness === 'loose'
          ? `严格程度：宽松。上面只是氛围与参考方向，优先自然对话，不必刻意赶进度。`
          : `严格程度：顺势引导。主动朝还没达成的目标推进，但尊重 ${userName} 的临时行动；` +
            `${userName} 明确改变方向时以 ${userName} 为准。`;
    plotLines.push(
      attitude,
      `1. ${userName} 的行动、台词与决定由 ${userName} 本人给出，你不要替他/她说出口或安排结果。`,
      `2. 不要把大纲一次讲完：每段只推进当下这一小步，留出 ${userName} 回应的空间。`,
      `3. 已达成的目标不要再当悬念反复铺垫；未达成的目标要自然融进场景，不要像念清单一样说出来。`,
      `4. 正文里不要出现「剧情框架」「玩法规则」「阶段目标」这些字眼，也不要解释你正在遵守它们。`
    );
    if (plot.goals.length > 0) {
      plotLines.push(
        `5. 当一个目标在正文中确实达成时，在整段回复的最后另起一行输出【剧情进度：序号】` +
          `（多个用逗号分隔，例如【剧情进度：1,2】）；序号对应上面的阶段目标。` +
          `只标记真正发生的事，正文里不要提到这个标记。`
      );
    }
    sections.plot.push(plotLines.join('\n'));
  }

  sections.char_profile.push(
    `【角色档案：${charName}】\n` +
      (character.tagline ? `定位：${rp(character.tagline)}\n` : '') +
      (character.personality ? `性格设定：${rp(character.personality)}\n` : '') +
      (character.speakingStyle ? `说话风格：${rp(character.speakingStyle)}\n` : '') +
      (character.relationships ? `关系现状：${rp(character.relationships)}\n` : '') +
      (character.scenario ? `当前场景：${rp(character.scenario)}\n` : '') +
      (character.exampleDialogue
        ? `对话示例：\n${rp(character.exampleDialogue)}`
        : '')
  );

  // 用户可以直接用旁白指令推进剧情（跳时间、换场景、安排事件）
  if (turns.some((m) => m.kind === 'directive')) {
    sections.plot.push(
      `【剧情推进规则】\n` +
        `用户可能以【剧情推进指令】给出旁白式要求（例如跳过时间、切换场景、安排某件事发生）。` +
        `这类指令优先于延续当前对话：请据此让世界向前走，直接描写时间流逝、场景变化和人物的后续行动；` +
        `不要把指令当作某个角色的台词，也不要让人物复述或评价它。`
    );
  }

  // 世界是活的：允许并鼓励模型自己调度配角，而不是永远只有「主角 + 我」
  if (allowNewCast) {
    const allPersonaNames = Array.from(
      new Set((params.allPersonaNames ?? [persona.name]).map((n) => n.trim()).filter(Boolean))
    );
    // 已存在的人 = 主角 + 全部面具 + 本场已登场配角。这些名字绝不能作为「新登场」登记。
    const existingNames = Array.from(
      new Set([charName, ...allPersonaNames, ...cast.map((c) => c.name.trim()).filter(Boolean)])
    );
    sections.cast.push(
      `【人物调度规则】\n` +
        `1. 这是一个会自己运转的世界。除了主角 ${charName}，剧情中可以自然出现其他有名有姓的人物` +
        `（店员、同事、对手、路人、反派等），他们由你一并扮演，各自说话、行动、退场。\n` +
        `2. 不要为了维持「只有两个人对话」而回避新人物；也不要凭空堆砌无关路人，只在剧情需要时引入。\n` +
        `3. 新人物首次登场时，先用一两句交代身份与外貌，再让他/她开口说话；之后保持其性格与口吻前后一致。\n` +
        `4. 当且仅当有新的有名有姓的人物首次登场时，在整段回复的最后另起一行输出登记标记，` +
        `正文里不要解释、也不要提到这个标记：\n` +
        `【新登场：姓名|身份定位|性格关键词|说话口吻】\n` +
        `5. 以下都是已经存在的人物，绝不可以用他们的名字输出「新登场」标记：` +
        `${existingNames.join('、')}。哪怕剧情里提到或要去寻找这些人，也不要把他们当作新人物登记。\n` +
        `6. 新登场人物的名字必须是全新的、不和上面任何一个名字相同；如果剧情需要一个新的牌桌对手或帮手，` +
        `就给他另起一个名字（例如「疤脸机械师」「小修理匠」），不要把已有角色的名字安到他身上。\n` +
        `7. 已经登场过的同名人物不要再输出标记；每段回复最多登记 2 人。\n` +
        `8. 地点、场所、势力地盘不是人物，绝不能写进【新登场】——它们用下面的【地点登记规则】处理。`
    );
    // 地点与重要设定登记独立成段，避免被长长的人物规则淹没
    sections.cast.push(
      `【地点与世界设定登记规则】\n` +
        `1. 剧情里首次出现有具体名字的地点（如“钢铁坟场”“星尘酒馆”），或地点出现重大状态变化时，在整段回复最后另起一行输出：\n` +
        `【新地点：名称|这里是什么地方|氛围或线索】\n` +
        `2. 剧情里首次出现重要物品/信物、势力/组织、或双方达成的关键契约/规则时，同样可在末尾输出：\n` +
        `【新设定：名称|类型(物品/势力/规则)|简明描述|关联线索】\n` +
        `例：【新设定：黑曜石通行证|物品|地下城三区的身份凭证|背面刻着编号 07】。\n` +
        `正文里不要解释、也不要提到标记本身；每段回复最多登记 2 个地点或设定。`
    );
  }

  const activeCast = pickActiveCast(cast, validMessages, responder);
  if (activeCast.length > 0) {
    sections.cast.push(
      `【已登场的配角（由你一并扮演，保持设定一致）】\n` +
        activeCast
          .map((c) => {
            const bits = [
              c.tagline ? `定位：${rp(c.tagline)}` : '',
              c.personality ? `性格：${rp(c.personality)}` : '',
              c.speakingStyle ? `口吻：${rp(c.speakingStyle)}` : '',
              c.relationships ? `关系：${rp(c.relationships)}` : '',
            ].filter(Boolean);
            return `- ${c.name}${bits.length ? `｜${bits.join('｜')}` : ''}`;
          })
          .join('\n') +
        `\n（这些人物可以在场景中自由进出，但不要改写他们已确立的设定；他们的话由你以第三人称旁白的方式带出。）`
    );
  }

  sections.persona.push(
    `【当前对话对象（{{user}}）信息】\n` +
      `名称：${userName}\n` +
      (persona.description ? `设定：${rp(persona.description)}\n` : '') +
      (persona.aiNotes?.trim() ? `AI 剧情补充：${rp(persona.aiNotes.trim())}\n` : '') +
      `（注意：请严格以当前「${userName}」的身份、年龄、性格与背景来调整你的态度、称呼和互动方式。）`
  );

  if (multiSpeaker || activeCast.length > 0 || responder.kind !== 'main') {
    const others = speakerNames.filter((n) => n !== userName);
    const lines = [`- ${userName}（当前正在和你对话的人）`, `- ${charName}（你扮演的主角）`];
    for (const n of others) lines.push(`- ${n}（同一场景中的另一位人物）`);
    for (const c of activeCast) lines.push(`- ${c.name}（剧情中登场的配角，由你扮演）`);
    if (
      responder.kind !== 'main' &&
      responder.kind !== 'auto' &&
      !lines.some((line) => line.startsWith(`- ${responder.name}`))
    ) {
      lines.push(`- ${responder.name}（本条回复要扮演的人）`);
    }

    sections.scene_rules.push(
      `【在场人物】\n` +
        lines.join('\n') +
        `\n（说明：这是一个多人在场的场景。历史记录里 user 发言开头的「名字：」、` +
        `assistant 发言开头的「[名字发言]」都是发言人标识，` +
        `请据此判断每句话是谁说的、说给谁听的，用对应的称呼回应；` +
        `不要混淆不同人物，也不要让一个人物替另一个人物发言或行动。` +
        `你自己的回复正文里不要写这些发言人标识，按【发言人选择规则】或【本条回复的发言人】的要求输出。` +
        (responder.kind === 'main'
          ? `你的回复以 ${charName} 的言行与旁白为主体，需要时再带出其他人物。）`
          : responder.kind === 'auto'
            ? `本条回复的发言人由你根据上一条发言自行判断，并在正文首行按【发言人选择规则】标注。）`
            : `本条回复由 ${responder.name} 发出，请以 ${responder.name} 的身份说话。）`)
    );
  }

  // 指定发言人：面具/配角也能被 AI 扮演，避免永远只有主角接话
  if (responder.kind === 'persona' || responder.kind === 'cast') {
    sections.scene_rules.push(
      `【本条回复的发言人：${responder.name}】\n` +
        (responder.description ? `人物设定：${rp(responder.description)}\n` : '') +
        `这一条回复请只写 ${responder.name} 的台词、动作与心理，` +
        `不要代替 ${charName} 或其他人物说话或行动，也不要替 ${userName} 决定要说什么。` +
        `请直接给出 ${responder.name} 对当前情境的自然回应，` +
        `正文里不要解释"现在由我扮演 ${responder.name}"。`
    );
  }

  // 自动判断发言人：在正文首行输出标记，程序据此把气泡标成对应的人
  if (responder.kind === 'auto') {
    const names = Array.from(new Set(responder.candidates ?? [charName, userName]));
    sections.scene_rules.push(
      `【发言人选择规则】\n` +
        `这一条由你自己判断该谁回应：如果用户点名、称呼或明显在问某个人，就由那个人回应；` +
        `如果用户只是在旁白或没有明确对象，默认由主角 ${charName} 回应。` +
        `可选发言人：${names.join('、')}。\n` +
        `请在整段回复的**第一行**单独输出一行标记（只写名字，不要解释）：\n` +
        `【发言人：姓名】\n` +
        `从第二行开始写正文。只扮演你选中的那一个人，不要代替其他人说话或行动；` +
        `正文里不要提到这个标记，也不要解释你为什么选了这个人。`
    );
  }

  // 好感度与情绪追踪（默认开启，可由存档单独关闭）
  if (params.trackAffection !== false) {
    const affText = buildAffectionPrompt({
      charName,
      castNames: activeCast.map((c) => c.name),
      characters: [params.character, ...activeCast],
      variables: mutableVars,
    });
    if (affText) {
      sections.scene_rules.push(rp(affText));
    }
  }

  if (isolatedCount > 0) {
    sections.scene_rules.push(
      `【上下文说明】\n` +
        `本场景此前还有其他人物的发言，出于身份隔离已不提供给你。` +
        `你只需当作刚刚才遇到「${userName}」，自然接住对方的第一句话即可，不要追问缺失的情节。`
    );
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

  // 双重上下文预算保护：条数窗口之外再叠加字符预算（防止单条长文/多世界书撑爆余额与注意力）
  const maxPromptChars =
    apiConfig.maxPromptChars === 0
      ? Number.POSITIVE_INFINITY
      : Math.max(6000, apiConfig.maxPromptChars ?? DEFAULT_MAX_PROMPT_CHARS);

  const nonHistoryChars =
    Object.entries(sections)
      .filter(([k]) => k !== 'chat_history')
      .reduce((sum, [, arr]) => sum + arr.join('\n\n').length, 0) +
    customPresetChars +
    atDepthCustomBlocks.reduce((sum, b) => sum + b.content.length, 0);

  if (Number.isFinite(maxPromptChars) && trimmedHistory.length > 2) {
    const historyBudget = Math.max(3600, maxPromptChars - nonHistoryChars);
    let keptChars = 0;
    let cutIdx = trimmedHistory.length;
    for (let i = trimmedHistory.length - 1; i >= 0; i -= 1) {
      const len = trimmedHistory[i].content.length;
      if (trimmedHistory.length - i > 2 && keptChars + len > historyBudget) {
        break;
      }
      keptChars += len;
      cutIdx = i;
    }
    if (cutIdx > 0) {
      omittedHistory = [...omittedHistory, ...trimmedHistory.slice(0, cutIdx)];
      trimmedHistory = trimmedHistory.slice(cutIdx);
    }
  }
  const omittedCount = omittedHistory.length;

  // 将 @D 自定义预设块按 depth 从小到大（从后往前）插进最终保留的对话历史中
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

  return {
    messages,
    matchedEntries,
    isolatedCount,
    speakerNames,
    sceneMode: mode,
    omittedCount,
    estimatedChars,
  };
}
