import type { ApiConfig, ChatMessage, ChatSession, Character, OpenAIMessage } from '../types/index.ts';
import { requestTaskChatCompletion } from './sidecarClient.ts';
import { stripNpcMarkers } from './npcCast.ts';
import { stripSpeakerMarker } from './speakerMarker.ts';
import { sentenceSimilarity } from './sessionMemory.ts';

/**
 * 角色卡「连续性微调」
 *
 * 与 characterGenerator（从零生成）不同，这里拿现有的角色卡 + 上次优化之后的新剧情，
 * 只把被剧情印证或改变的部分补进去：当前处境、关系变化、新暴露的口癖/习惯/外貌细节。
 * 姓名、头像、开场白、音色、绑定世界书等结构性字段永远不动。
 */

const FIELD_MAP: Record<string, UpdatableField> = {
  定位: 'tagline',
  身份定位: 'tagline',
  性格: 'personality',
  性格设定: 'personality',
  口吻: 'speakingStyle',
  说话风格: 'speakingStyle',
  说话口吻: 'speakingStyle',
  场景: 'scenario',
  当前场景: 'scenario',
  背景: 'scenario',
  处境: 'scenario',
  外观: 'appearance',
  外貌: 'appearance',
  关系: 'relationships',
  人际关系: 'relationships',
  关系现状: 'relationships',
};

type UpdatableField =
  | 'tagline'
  | 'personality'
  | 'speakingStyle'
  | 'scenario'
  | 'appearance'
  | 'relationships';
const UPDATABLE: UpdatableField[] = [
  'tagline',
  'personality',
  'speakingStyle',
  'scenario',
  'appearance',
  'relationships',
];
/** 一次最多喂多少字的新剧情，避免长剧情把提示词撑爆 */
const DIALOGUE_CHAR_BUDGET = 7000;

const SYSTEM_PROMPT = `你是角色卡维护师。你拿到的是一张已经存在的角色卡，以及这张卡上次更新之后发生的新剧情。
你的任务只有一件事：让角色卡跟上剧情，保持角色连贯。

【必须遵守】
- 不推翻原设：角色的姓名、身份、核心性格、人物关系、世界观都用原卡为准，只允许补充细节和更新当下处境。
- 只根据新剧情里真实发生的事修改；没有依据的字段原样照抄，绝不为求"丰富"而编造。
- 用户手写的设定必须逐条保留（含剧情里还没出现过的暗线、伏笔、隐藏设定、秘密、背景、禁忌），只要新剧情没有明确推翻，哪怕至今没提到、暗线还没出来，也绝对不能因为"暗线还没出来""剧情没出现"或字数限制而删减、弱化、改写或概括；宁可原样保留整段原设。
- 性格/口吻/关系是「稳定特征」，不是剧情记录：不要把某次具体经过（去了哪、做了什么、刚才/曾经发生了某事、一次行动的步骤）写进去，更不要把某类行动写成角色的固定套路（例如"每次下洞前都要先……"），否则角色会在后续对话里机械重复。具体事件由剧情摘要负责。
- 新增内容只写「新稳定下来的特质」，每个字段新增不超过 1~2 句；已有的、重复表达同一意思的旧句可以合并成一句，但不能丢掉信息。
- 不要写"后来""之后"这类旁白；场景字段写的是"此刻的状态与未解决的张力"，不要堆叠过往经过。
- 全程中文。不要输出解释、不要 Markdown 代码块、不要输出未要求的字段。

【各字段怎么写】
定位：一句话身份 · 特质，20 字以内；没有新信息就照抄。
性格：90~200 字。保留原有内核，只补上新剧情印证的性格细节、暴露的软肋或变化；写成自然叙述，不要列清单。
口吻：40~90 字。保留原有语气，只补上新剧情里真实出现过的口癖、称呼和说话节奏，可带 1 句台词例子。
场景：80~160 字。写当前所在时间地点、正在发生的事、尚未解决的张力与人物关系现状；用 {{char}} 指角色、{{user}} 指对方。原场景背景要保留，只更新变化了的部分。
外观：30~100 字。只在剧情明确写到发型、衣着、伤痕、神态等可见细节时更新；没有就照抄，原卡为空且剧情没写就留空。
关系：30~120 字。记录 {{char}} 对 {{user}} 及其他在场人物的当前态度、信任度与未了结的因果（例如「对 {{user}}：从戒备转为试探性合作」）；没有新变化就照抄。

【输出格式】
严格按下面的标题逐行输出，内容从下一行开始，缺一不可，不要输出多余字段：
【定位】
……
【性格】
……
【口吻】
……
【场景】
……
【外观】
……
【关系】
……`;

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 从新剧情里挑出有信息量的最近若干条，压到预算内 */
function formatDialogue(messages: ChatMessage[]): string {
  const picked = messages.slice(-24);
  const lines: string[] = [];
  let used = 0;
  for (const msg of picked.reverse()) {
    const content = oneLine(stripNpcMarkers(stripSpeakerMarker(msg.content, true).clean, true));
    if (!content || content === '...') continue;
    const line = `[${msg.role === 'user' ? '对方' : msg.speakerName || '角色'}（${msg.role === 'user' ? '用户' : '剧情'}）] ${content.slice(0, 400)}`;
    if (used + line.length > DIALOGUE_CHAR_BUDGET) break;
    lines.unshift(line);
    used += line.length;
  }
  return lines.join('\n');
}

/** 兼容模型偶尔包了代码块 / <think> 思考块 / 用 [] 代替 【】 */
function normalizeRaw(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/```$/, '')
    .replace(/^\s*[-*#>]+\s*/gm, '')
    .replace(/\[([^\]\n]{1,8})\]/g, '【$1】');
}

/** 解析模型返回的五个字段 */
export function parseCardRefinement(raw: string): Partial<Character> {
  const patch: Partial<Record<UpdatableField, string>> = {};
  let current: UpdatableField | null = null;
  const buf: string[] = [];
  const flush = () => {
    if (current) {
      const text = buf.join('\n').trim();
      if (text) patch[current] = text;
    }
    buf.length = 0;
  };

  for (const line of normalizeRaw(raw).split(/\r?\n/)) {
    const m = line.match(/^\s*(?:【|\[)\s*([^】\]]{1,8})\s*(?:】|\])\s*[:：]?\s*(.*)$/);
    const field: UpdatableField | undefined = m ? FIELD_MAP[m[1].trim()] : undefined;
    if (field && UPDATABLE.includes(field)) {
      flush();
      current = field;
      if (m?.[2]?.trim()) buf.push(m[2].trim());
    } else if (current) {
      buf.push(line);
    }
  }
  flush();

  const out: Partial<Character> = {};
  for (const key of UPDATABLE) {
    const value = (patch[key] || '').trim();
    if (value) out[key] = value;
  }
  return out;
}

export interface RefineCardParams {
  character: Character;
  apiConfig: ApiConfig;
  /** 上次优化之后的新剧情；手动优化时可以传最近剧情 */
  newMessages?: ChatMessage[];
  session?: ChatSession;
  signal?: AbortSignal;
}

export interface RefineCardResult {
  patch: Partial<Character>;
  /** 实际喂给模型的消息数，给通知文案用 */
  usedDialogue: number;
}

const PLACEHOLDER_ONLY_RE =
  /^(?:无|无变化|没有变化|无新变化|未提及|同上|暂无|照抄|原样照抄|略|none|n\/a|unchanged)[。！!.]*$/i;
const REFUSAL_OR_META_RE =
  /(?:抱歉，?我无法|我无法(?:协助|生成|处理|满足)|作为\s*AI\s*助手|不能(?:生成|提供)此类内容|\bas an ai\b|\bi cannot\b|\bi['’]?m sorry\b)/i;
/** 模型以“暗线/伏笔还没出来”为由改写或删除用户原设时的元话语 */
const UNREVEALED_REASON_RE =
  /(?:暗线|伏笔|秘密|隐藏设定|原设|该设定)(?:尚|还|暂)?(?:未|没有)(?:出来|出现|展开|发生|触发|显现|提及)|(?:剧情|对话)中?(?:尚|还|暂)?(?:未|没有)(?:出现|展开|发生|提及|触发)/;
/** 写入性格/口吻时的一过性剧情事件特征（避免模型把发生过的事写成性格而反复重演） */
const EPISODIC_ACTION_RE =
  /^(?:刚才|刚刚|随后|接着|之后|后来|不久前|昨天|昨夜|今夜|今早|今晚|这回|此前|起初|最初|那(?:几天|五天|几夜|天|次|回)|在.{1,16}(?:中|里|时|后)|曾(?:经)?(?:去|前往|来到|帮|替|与|和)|被.{1,12}(?:抱|关|锁|剥|开价|带走|打伤))|(?:已经|刚刚|刚才|随后|这回|昨夜|今夜).{1,24}(?:了|过)$|(?:前往|去过|来到).{1,12}(?:拿|取|找|救|调查|寻找)|(?:帮|替).{1,10}(?:包扎|处理|拿取|送来)/;

function isClauseInBase(clause: string, base: string): boolean {
  const norm = clauseNorm(clause);
  if (norm.length < 4) return true;
  const baseNorm = clauseNorm(base);
  const baseClauses = splitClauses(base).map(clauseNorm);
  return (
    baseClauses.some((b) => sentenceSimilarity(norm, b) >= 0.6) ||
    bigramCoverage(norm, baseNorm) >= 0.7
  );
}

/**
 * 过滤模型塞进「性格 / 口吻」的新增一次性事件句：
 * 原卡本来就有的句子保留；模型新添的句子若明显是在记流水账/单次行动经过，直接剥离。
 */
export function stripEpisodicAdditions(base: string, next: string): string {
  const clauses = splitClauses(next);
  if (clauses.length === 0) return next;
  const kept: string[] = [];
  for (const clause of clauses) {
    const inBase = base ? isClauseInBase(clause, base) : false;
    if (!inBase && EPISODIC_ACTION_RE.test(clause)) {
      continue;
    }
    kept.push(clause);
  }
  if (kept.length === 0) return base || next;
  return kept.map((c) => (/[。！？；]$/.test(c) ? c : `${c}。`)).join('');
}

function clauseNorm(text: string): string {
  return text.replace(/[\s，。；：、！？,.!?;:'"“”‘’「」『』（）()【】]+/g, '').toLowerCase();
}

function splitClauses(text: string): string[] {
  return (text.match(/[^。！？；\n]+[。！？；]?/g) ?? []).map((s) => s.trim()).filter(Boolean);
}

function bigramCoverage(clause: string, haystack: string): number {
  if (clause.length < 2) return 1;
  let hit = 0;
  const total = clause.length - 1;
  for (let i = 0; i < total; i += 1) if (haystack.includes(clause.slice(i, i + 2))) hit += 1;
  return hit / total;
}

/**
 * 用户原设定保护：模型改写后丢掉的原句（语义上在新文本里找不到）原样补回末尾。
 * 提示词只是请求，这里是兜底——剧情里还没出场的设定不会被洗掉。
 */
export function restoreDroppedClauses(prev: string, next: string): string {
  const nextNorm = clauseNorm(next);
  const nextClauses = splitClauses(next).map(clauseNorm);
  const lost: string[] = [];
  for (const clause of splitClauses(prev)) {
    const norm = clauseNorm(clause);
    if (norm.length < 4) continue;
    if (nextClauses.some((n) => sentenceSimilarity(norm, n) >= 0.6)) continue;
    if (bigramCoverage(norm, nextNorm) >= 0.7) continue;
    lost.push(clause);
  }
  if (lost.length === 0) return next;
  const tail = lost.map((c) => (/[。！？；]$/.test(c) ? c : `${c}。`)).join('');
  return `${next.trim()}${/[。！？；]$/.test(next.trim()) ? '' : '。'}${tail}`;
}

/** 各字段的合理上限：超出说明模型在把剧情经过塞进设定 */
const FIELD_CAP: Partial<Record<UpdatableField, number>> = {
  personality: 450,
  speakingStyle: 220,
  scenario: 260,
  appearance: 180,
  relationships: 260,
};

function normalizeForDiff(text: string): string {
  return text.replace(/[\s，。；：、！？,.!?;:'"“”‘’]+/g, '').toLowerCase();
}

/**
 * 角色卡微调结果清洗与防幻觉守卫：
 * - 拒绝占位词（「无变化」「同上」「暂无」）覆盖原设定
 * - 拦截模型拒绝回复或元话语污染
 * - 忽略仅标点/空白差异的无效变更
 * - 防止长设定被偷懒截断成一句短话
 */
export function sanitizeCardRefinementPatch(
  character: Character,
  parsed: Partial<Character>
): { patch: Partial<Character>; skippedFields: UpdatableField[] } {
  const patch: Partial<Character> = {};
  const skippedFields: UpdatableField[] = [];
  for (const key of UPDATABLE) {
    const value = (parsed[key] || '').trim();
    const prevValue = (character[key] || '').trim();
    if (!value) continue;
    if (PLACEHOLDER_ONLY_RE.test(value) || REFUSAL_OR_META_RE.test(value)) {
      skippedFields.push(key);
      continue;
    }
    // 模型明确拿“暗线还没出来/尚未出现”做借口改写原设时，拒绝覆盖
    if (prevValue && UNREVEALED_REASON_RE.test(value) && !UNREVEALED_REASON_RE.test(prevValue)) {
      skippedFields.push(key);
      continue;
    }
    if (prevValue && normalizeForDiff(value) === normalizeForDiff(prevValue)) {
      continue;
    }
    // 受保护基线：优先用用户原设快照（manualBase）；未建立快照前，只要非剧情自动生成的薄卡，
    // 即使原设长度超过 FIELD_CAP（如长暗线/背景），也必须完整保护，避免首次优化直接洗掉暗线。
    const cap = FIELD_CAP[key];
    const base = (
      character.cardRefine?.manualBase?.[key] ??
      (character.origin !== 'story' || !cap || prevValue.length <= cap ? prevValue : '')
    ).trim();
    const allowed = cap ? Math.max(cap, base.length + 180) : Infinity;
    // 输出被 maxTokens 截断时，末尾字段会断在半句：宁可不改
    if (key !== 'tagline' && !/[。！？…”」』）)*~.!?"]$/.test(value)) {
      skippedFields.push(key);
      continue;
    }
    // 防止角色卡被一路追加成流水账；已经超长的旧卡允许被压缩
    if (value.length > allowed) {
      skippedFields.push(key);
      continue;
    }
    if (prevValue.length >= 40 && prevValue.length <= allowed && value.length < prevValue.length * 0.45) {
      skippedFields.push(key);
      continue;
    }
    let cleaned = key === 'personality' || key === 'speakingStyle' ? stripEpisodicAdditions(base, value) : value;
    cleaned = base && key !== 'tagline' ? restoreDroppedClauses(base, cleaned) : cleaned;
    if (prevValue && normalizeForDiff(cleaned) === normalizeForDiff(prevValue)) {
      continue;
    }
    patch[key] = cleaned;
  }
  return { patch, skippedFields };
}

export async function refineCharacterCard({
  character,
  session,
  apiConfig,
  newMessages,
  signal,
}: RefineCardParams): Promise<RefineCardResult> {
  const known = [
    character.tagline && `定位：${character.tagline}`,
    character.personality && `性格：${character.personality}`,
    character.speakingStyle && `口吻：${character.speakingStyle}`,
    character.scenario && `场景：${character.scenario}`,
    character.appearance && `外观：${character.appearance}`,
    character.relationships && `关系：${character.relationships}`,
  ]
    .filter(Boolean)
    .join('\n');

  const sessionNotes = session
    ? [
        session.plot?.premise?.trim() && `前提：${session.plot.premise.trim().slice(0, 160)}`,
        session.plot?.rules?.trim() && `规则：${session.plot.rules.trim().slice(0, 120)}`,
        session.worldState?.location?.trim() && `当前地点：${session.worldState.location.trim()}`,
      ]
        .filter(Boolean)
        .join('\n')
    : '';

  const dialogue = formatDialogue(newMessages ?? []);
  const usedDialogue = dialogue.split('\n').filter(Boolean).length;
  const userContent = [
    `角色名：${character.name}`,
    known || '（这张卡还没什么设定，请按剧情合理补全）',
    ...(sessionNotes
      ? ['', '【当前剧本背景（仅供参考，勿把剧情事件写死进性格）】', sessionNotes]
      : []),
    '',
    dialogue
      ? `【上次优化之后的新剧情】\n${dialogue}`
      : '（上次优化之后还没有新剧情。请只检查原卡有没有自相矛盾之处，绝大多数内容应原样返回。）',
  ].join('\n');

  const messages: OpenAIMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userContent },
  ];

  const raw = await requestTaskChatCompletion({
    apiConfig,
    task: 'cardRefine',
    messages,
    signal,
    maxTokens: 1200,
    temperature: 0.4,
  });

  const parsed = parseCardRefinement(raw);
  // 模型没按格式输出 / 只给了一句废话时宁可不改，也不要把角色卡洗掉
  const solid = (['personality', 'speakingStyle', 'scenario'] as const).filter(
    (k) => (parsed[k] || '').trim().length >= 8
  );
  if (solid.length < 2) {
    throw new Error('模型没有按角色卡格式返回，本次优化已跳过（原角色卡未改动）');
  }

  const { patch } = sanitizeCardRefinementPatch(character, parsed);
  return { patch, usedDialogue };
}
