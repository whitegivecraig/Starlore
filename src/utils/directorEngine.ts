import type {
  ApiConfig,
  ApiProfile,
  Character,
  ChatMessage,
  WorldLedger,
} from '../types/index.ts';

/**
 * 异构多模型导演 2.0 · 纯逻辑层
 *
 * - 分角色绑档：每个角色可单独绑定一个接口配置档，缺省回退全局当前档位。
 * - 私密内心独白：发言前先让该角色输出 1–2 句只有自己知道的动机与局势判断。
 * - 挂机剧场节奏：按计划总轮数把整场戏切成日常 → 伏笔 → 冲突 → 高潮。
 *
 * 全部函数不读写存档、不依赖浏览器 API、不修改入参，便于单测与同步包复用。
 */

/** 角色可作为「绑档 / 内心独白」输入的最小结构；Character 天然满足 */
export type DirectorCharacter = Pick<Character, 'name'> &
  Partial<
    Pick<
      Character,
      'tagline' | 'personality' | 'scenario' | 'speakingStyle' | 'relationships' | 'apiProfileId'
    >
  >;

/** 只要知道角色绑了哪一档即可解析配置；最小结构便于测试与调用方复用 */
export type DirectorCharacterBinding = Partial<Pick<Character, 'apiProfileId'>>;

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 收敛档位列表：丢弃缺 id / 缺 config 的脏数据；不修改入参 */
function collectProfiles(config: ApiConfig, profiles?: ApiProfile[] | null): ApiProfile[] {
  const source = Array.isArray(profiles) ? profiles : config.profiles;
  if (!Array.isArray(source)) return [];
  return source.filter(
    (p): p is ApiProfile =>
      !!p && typeof p.id === 'string' && !!p.id.trim() && !!p.config && typeof p.config === 'object'
  );
}

/**
 * 解析角色实际生效的接口配置：
 * 1. 角色绑定的档位存在 → 以该档完整配置为准（缺字段用全局配置补齐），并返回完整 ApiConfig；
 * 2. 未绑定 / 档位已删除 / 档位脏数据 → 原样返回全局配置。
 */
export function resolveCharacterApiConfig(
  character: DirectorCharacterBinding | null | undefined,
  globalApiConfig: ApiConfig,
  profiles?: ApiProfile[] | null
): ApiConfig {
  const list = collectProfiles(globalApiConfig, profiles);
  const profileId = cleanString(character?.apiProfileId);
  const target = profileId ? list.find((p) => p.id.trim() === profileId) : undefined;
  if (!target) return globalApiConfig;
  return {
    ...globalApiConfig,
    ...target.config,
    profiles: list,
    activeProfileId: target.id,
  };
}

/**
 * 解析「此刻要不要给这个角色生成内心独白」：
 * 角色卡显式设置优先（true / false 都是强制），缺省或脏数据跟随全局开关。
 * 长剧情里可以只让关键角色开启，其余角色省掉一整次请求。
 */
export function resolveInnerThoughtEnabled(
  character: Partial<Pick<Character, 'innerThought'>> | null | undefined,
  globalEnabled: boolean
): boolean {
  const local = character?.innerThought;
  if (local === true) return true;
  if (local === false) return false;
  return globalEnabled === true;
}

/** 内心独白最多保留的字数（超出按码点裁剪） */
export const MAX_INNER_THOUGHT_CHARS = 200;
/** 组装提示词时最多回看的最近消息条数 */
const INNER_THOUGHT_RECENT_MESSAGES = 6;
/** 单条消息在提示词里的最大字符数，防止旧长文挤占预算 */
const INNER_THOUGHT_MESSAGE_CHARS = 160;
/** 单段角色设定在提示词里的最大字符数 */
const INNER_THOUGHT_FIELD_CHARS = 200;

function compactText(value: unknown, limit: number): string {
  const flat = cleanString(value).replace(/\s+/g, ' ');
  if (!flat) return '';
  const chars = Array.from(flat);
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : flat;
}

/** 把一条消息压成「发言人：内容」；导演指令单独标记，避免被误当成角色台词 */
function describeMessage(message: ChatMessage, fallbackSpeaker: string): string {
  const content = compactText(message.content, INNER_THOUGHT_MESSAGE_CHARS);
  if (!content) return '';
  if (message.kind === 'directive') return `【导演指令】${content}`;
  const speaker =
    message.role === 'user'
      ? cleanString(message.personaName) || '玩家'
      : cleanString(message.speakerName) || fallbackSpeaker;
  return `${speaker}：${content}`;
}

function buildCharacterBrief(character: DirectorCharacter): string[] {
  const fields: Array<[string, string]> = [
    ['一句话设定', compactText(character.tagline, INNER_THOUGHT_FIELD_CHARS)],
    ['性格', compactText(character.personality, INNER_THOUGHT_FIELD_CHARS)],
    ['说话风格', compactText(character.speakingStyle, INNER_THOUGHT_FIELD_CHARS)],
    ['人际关系', compactText(character.relationships, INNER_THOUGHT_FIELD_CHARS)],
    ['所处情境', compactText(character.scenario, INNER_THOUGHT_FIELD_CHARS)],
  ];
  return fields.filter(([, value]) => value).map(([label, value]) => `- ${label}：${value}`);
}

/** 结构化世界状态压成一句局势摘要；没有可用字段时返回空串 */
function buildWorldBrief(worldState?: WorldLedger | null): string {
  if (!worldState) return '';
  const parts: string[] = [];
  const timeLabel = cleanString(worldState.timeLabel);
  const location = cleanString(worldState.location);
  const weather = cleanString(worldState.weather);
  if (timeLabel) parts.push(`时间：${timeLabel}`);
  if (location) parts.push(`地点：${location}`);
  if (weather) parts.push(`天气：${weather}`);
  const present = Array.isArray(worldState.presentCharacterIds)
    ? worldState.presentCharacterIds.map((id) => cleanString(id)).filter(Boolean)
    : [];
  if (present.length > 0) parts.push(`在场：${present.slice(0, 8).join('、')}`);
  if (worldState.flags && typeof worldState.flags === 'object') {
    const flags = Object.entries(worldState.flags)
      .filter(([key, value]) => cleanString(key) && value !== undefined && value !== null)
      .slice(0, 6)
      .map(([key, value]) => `${cleanString(key)}=${String(value)}`);
    if (flags.length > 0) parts.push(`世界标记：${flags.join('；')}`);
  }
  return parts.join('；');
}

/**
 * 构建「私密内心独白」提示词：只给当前角色看，要求其用第一人称说出
 * 此刻真实的动机、算计、担忧或对局势的判断，且只输出独白本体。
 */
export function buildInnerThoughtPrompt(
  character: DirectorCharacter,
  recentMessages: readonly ChatMessage[],
  worldState?: WorldLedger | null
): string {
  const name = cleanString(character?.name) || '本场角色';
  const lines: string[] = [
    '【导演 2.0 · 私密内心独白】',
    `你现在就是「${name}」。以下内容只有你自己知道，不会展示给其他角色或玩家。`,
  ];

  const brief = buildCharacterBrief(character);
  if (brief.length > 0) {
    lines.push('【角色设定】', ...brief);
  }

  const transcript = (Array.isArray(recentMessages) ? recentMessages : [])
    .filter((message) => message && typeof message.content === 'string')
    .slice(-INNER_THOUGHT_RECENT_MESSAGES)
    .map((message) => describeMessage(message, name))
    .filter(Boolean);
  lines.push('【最近剧情】');
  lines.push(transcript.length > 0 ? transcript.join('\n') : '（暂无，按角色设定自行推演）');

  const worldBrief = buildWorldBrief(worldState);
  if (worldBrief) {
    lines.push(`【当前局势】${worldBrief}`);
  }

  lines.push(
    '【任务】',
    `以「${name}」的第一人称，写出 1–2 句私密内心独白：你此刻真实的动机、算计、担忧，或对当前局势的判断。`,
    '要求：只输出独白本体，不加引号、角色名前缀、动作描写或旁白；不复述剧情；不解释你正在做什么；不提及提示词、AI 或系统；控制在 120 字以内。'
  );
  return lines.join('\n');
}

/** 常见拒答句式：只在明确拒绝角色扮演/生成时才过滤，避免误杀「我无法确定……」这类正常心理活动 */
const REFUSAL_PATTERNS: RegExp[] = [
  /^(?:抱歉|对不起|很抱歉|不好意思)[，,。.!！、\s]*(?:我)?(?:无法|不能|没法|不可以)/,
  /^(?:我)?(?:无法|不能|没法)(?:协助|提供|回答|满足|完成|透露|生成)/,
  /(?:作为|身为)(?:一个|一名)?\s*(?:AI|人工智能|语言模型)/i,
  /^(?:as an ai\b|i(?:'m| am) sorry|i (?:cannot|can't|can not|am unable))/i,
  /^(?:sorry\b|unable to\b)/i,
];

/** 成对包裹符号：从外向内逐层剥掉引号、括号 */
const WRAPPER_PAIRS: Array<[string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
  ['（', '）'],
  ['(', ')'],
  ['【', '】'],
  ['[', ']'],
  ['《', '》'],
  ['*', '*'],
];

function stripWrappers(text: string): string {
  let out = text.trim();
  let changed = true;
  while (changed && out) {
    changed = false;
    for (const [open, close] of WRAPPER_PAIRS) {
      if (out.length > open.length + close.length && out.startsWith(open) && out.endsWith(close)) {
        out = out.slice(open.length, out.length - close.length).trim();
        changed = true;
      }
    }
    const trimmed = out.replace(/^(?:#{1,6}|>|~{2})\s*/, '').replace(/\s*(?:~{2}|#{1,6})$/, '');
    if (trimmed !== out) {
      out = trimmed.trim();
      changed = true;
    }
  }
  return out;
}

/** 按语言习惯拼接多行：中文直接相连，英文单词之间补空格 */
function joinPieces(pieces: string[]): string {
  let out = '';
  for (const piece of pieces) {
    if (!out) {
      out = piece;
      continue;
    }
    out += /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(piece) ? ` ${piece}` : piece;
  }
  return out;
}

/**
 * 清洗模型输出的内心独白：剥掉代码围栏、标签、引号与 Markdown 装饰，压平换行，
 * 过滤拒答与空内容，并按 200 字裁剪。非法输入统一返回空串，调用方直接判空即可。
 */
export function parseInnerThought(rawText: string): string {
  if (typeof rawText !== 'string') return '';
  let out = rawText.replace(/\r\n?/g, '\n').replace(/[\uFEFF\u200B]/g, '').trim();
  if (!out) return '';

  out = out.replace(/^```[^\n]*\n?/, '').replace(/\n?```\s*$/, '').trim();
  out = out.replace(/^.*?(?:内心独白|内心活动|心理活动|心声|独白)\s*[:：]\s*/i, '').trim();
  out = out
    .split('\n')
    .map((line) => line.replace(/^\s*>\s?/, '').trim())
    .filter(Boolean)
    .join('\n');
  out = stripWrappers(joinPieces(out.split('\n')));
  out = out.replace(/[*_~`]+/g, '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  if (!/[\p{L}\p{N}]/u.test(out)) return '';
  if (REFUSAL_PATTERNS.some((pattern) => pattern.test(out))) return '';

  const chars = Array.from(out);
  if (chars.length > MAX_INNER_THOUGHT_CHARS) {
    out = chars.slice(0, MAX_INNER_THOUGHT_CHARS).join('').replace(/[\s，,、；;：:]+$/, '');
  }
  return out.trim();
}

/** 挂机剧场节奏阶段：日常 → 伏笔 → 冲突 → 高潮 */
export type TheaterBeat = 'daily' | 'foreshadow' | 'conflict' | 'climax';

export interface TheaterBeatState {
  phase: TheaterBeat;
  /** 给导演模型的本轮节奏提示词 */
  prompt: string;
}

/** 未指定计划总轮数时的默认长度 */
export const DEFAULT_PLANNED_TURNS = 20;

export const THEATER_BEAT_LABELS: Record<TheaterBeat, string> = {
  daily: '日常',
  foreshadow: '伏笔',
  conflict: '冲突',
  climax: '高潮',
};

const THEATER_BEAT_GUIDANCE: Record<TheaterBeat, string> = {
  daily: '放慢节奏，写日常互动与生活细节，让人物关系自然升温；可以埋小线索，但不急着推进冲突。',
  foreshadow: '把前文细节做成伏笔：制造细微的不安或期待，让角色察觉异样，气氛逐步收紧。',
  conflict: '让矛盾公开化：角色立场正面碰撞，给出明确阻力与代价，把剧情推向不可逆的方向。',
  climax: '集中引爆本场冲突：写出情绪高点与关键抉择，回收主要伏笔，让这一轮产生决定性后果。',
};

function normalizePlannedTurns(totalPlannedTurns?: number): number {
  if (totalPlannedTurns === undefined || totalPlannedTurns === null) return DEFAULT_PLANNED_TURNS;
  const total = Math.floor(Number(totalPlannedTurns));
  return Number.isFinite(total) && total > 0 ? total : DEFAULT_PLANNED_TURNS;
}

/**
 * 解析当前轮次的节奏阶段。按「本轮结束后的进度」切分：
 * ≤40% 日常，≤65% 伏笔，≤85% 冲突，其余高潮；超出计划轮数后保持高潮。
 */
export function resolveTheaterBeat(
  turnIndex: number,
  totalPlannedTurns?: number
): TheaterBeatState {
  const total = normalizePlannedTurns(totalPlannedTurns);
  const hasPlan =
    typeof totalPlannedTurns === 'number' &&
    Number.isFinite(totalPlannedTurns) &&
    totalPlannedTurns > 0;
  const index = Number.isFinite(turnIndex) ? Math.max(0, Math.floor(turnIndex)) : 0;
  const progress = Math.min(1, (index + 1) / total);
  const phase: TheaterBeat =
    progress <= 0.4
      ? 'daily'
      : progress <= 0.65
        ? 'foreshadow'
        : progress <= 0.85
          ? 'conflict'
          : 'climax';
  const range = hasPlan ? `第 ${index + 1} / ${total} 轮` : `第 ${index + 1} 轮`;
  return {
    phase,
    prompt: `【挂机剧场 · ${range} · 阶段：${THEATER_BEAT_LABELS[phase]}】${THEATER_BEAT_GUIDANCE[phase]}`,
  };
}

/* ───────────────────────── 聚光灯调度 · 沉默轮次统计 ───────────────────────── */

/** 连续沉默多少轮后，聚光灯要主动照顾这位边缘配角 */
export const SPOTLIGHT_SILENT_THRESHOLD = 3;
/** 每轮最多让几位角色开口：多人同场时不逼着所有人凑台词 */
export const MAX_SPOTLIGHT_SPEAKERS = 2;
/** 默认回看多少条消息统计沉默轮次（保证长对话下也是常数开销） */
const SILENT_TURN_SCAN_LIMIT = 60;

export interface CastSilentTurnsOptions {
  /**
   * 角色 id → 显示名。给出后才能判断「这一轮正文里是否提到过他」；
   * 也可以直接传 `{ id, name }[]`（WorldCastRef 天然满足）。
   */
  castNames?: Readonly<Record<string, string>> | readonly { id: string; name: string }[];
  /** 最多回看多少条消息，默认 60 */
  maxScan?: number;
}

function buildNameMap(
  castNames?: Readonly<Record<string, string>> | readonly { id: string; name: string }[]
): Map<string, string> {
  const map = new Map<string, string>();
  if (!castNames) return map;
  if (Array.isArray(castNames)) {
    for (const ref of castNames as readonly { id?: unknown; name?: unknown }[]) {
      const id = typeof ref?.id === 'string' ? ref.id.trim() : '';
      const name = typeof ref?.name === 'string' ? ref.name.trim() : '';
      if (id && name) map.set(id, name);
    }
    return map;
  }
  for (const [rawId, rawName] of Object.entries(castNames as Record<string, unknown>)) {
    const id = rawId.trim();
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (id && name) map.set(id, name);
  }
  return map;
}

/**
 * 统计每个在场角色「连续多少轮没有真正参与」：
 * 从最近一条消息往回数，直到遇到他作为 speakerId 发言、或正文里提到他的名字为止。
 *
 * - 系统提示不算一轮戏；旁白 / 导演指令 / 玩家消息都算一轮，提到名字同样算「被看见」；
 * - 没给名字时退化为只看 speakerId（不会把「被提及」误算成参与）；
 * - 所有角色都没开口时，返回的计数不超过扫描窗口，避免长对话里出现无意义的巨大数字。
 */
export function computeCastSilentTurns(
  messages: readonly ChatMessage[],
  presentCharacterIds: readonly string[],
  options: CastSilentTurnsOptions = {}
): Record<string, number> {
  const ids: string[] = [];
  for (const rawId of Array.isArray(presentCharacterIds) ? presentCharacterIds : []) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (id && !ids.includes(id)) ids.push(id);
  }
  const silentTurns: Record<string, number> = {};
  for (const id of ids) silentTurns[id] = 0;
  if (ids.length === 0) return silentTurns;

  const names = buildNameMap(options.castNames);
  const list = Array.isArray(messages) ? messages : [];
  const rawScan = Math.floor(Number(options.maxScan));
  const maxScan = Number.isFinite(rawScan) && rawScan > 0 ? rawScan : SILENT_TURN_SCAN_LIMIT;

  const pending = new Set(ids);
  let scanned = 0;
  for (let i = list.length - 1; i >= 0 && scanned < maxScan && pending.size > 0; i -= 1) {
    const message = list[i];
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'system') continue;
    scanned += 1;
    const content = typeof message.content === 'string' ? message.content : '';
    for (const id of Array.from(pending)) {
      const name = names.get(id) ?? '';
      const spoke =
        message.speakerId === id || (name !== '' && cleanString(message.speakerName) === name);
      const mentioned = name !== '' && content.includes(name);
      if (spoke || mentioned) pending.delete(id);
      else silentTurns[id] += 1;
    }
  }
  return silentTurns;
}

/** 聚光灯候选：在场 NPC 的当前状态（silentTurns 由 computeCastSilentTurns 提供） */
export interface SpotlightCastMember {
  id: string;
  name: string;
  /** 连续多少轮没有发言 / 未被提及 */
  silentTurns: number;
  /** 世界账本里的「一次性当前意图」，用于让接话的人知道该角色此刻想要什么 */
  stance?: string;
}

export interface SpotlightInput {
  /** 玩家本轮行动 / 台词 */
  playerAction: string;
  /** 当前地点，只作为调度提示 */
  location?: string;
  cast: readonly SpotlightCastMember[];
  /** 本轮最多选几位（默认 2，硬上限 2） */
  maxSpeakers?: number;
  /** 玩家手动指定由谁说：优先于规则挑人 */
  preferredSpeakerIds?: readonly string[];
}

export type SpotlightSource = 'rule' | 'sidecar';

export interface SpotlightSelection {
  /** 本轮真正需要开口的角色 id（1~2 位，可能为空 = 本轮不需要 NPC 强行开口） */
  speakerIds: string[];
  names: string[];
  /** 给界面 / 调试看的一句话依据 */
  reason: string;
  /** 这次是规则挑的还是旁路小模型挑的 */
  source: SpotlightSource;
  /** 被 @点名 / 对话直接指向的角色 */
  addressedIds: string[];
  /** 沉默太久、被聚光灯补位的角色 */
  neglectedIds: string[];
}

interface NormalizedSpotlightCast extends SpotlightCastMember {
  silentTurns: number;
}

function normalizeSpotlightCast(cast: readonly SpotlightCastMember[]): NormalizedSpotlightCast[] {
  const out: NormalizedSpotlightCast[] = [];
  const seen = new Set<string>();
  for (const member of Array.isArray(cast) ? cast : []) {
    if (!member || typeof member !== 'object') continue;
    const id = cleanString(member.id);
    const name = cleanString(member.name);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const silent = Math.floor(Number(member.silentTurns));
    out.push({
      id,
      name,
      silentTurns: Number.isFinite(silent) && silent > 0 ? silent : 0,
      ...(cleanString(member.stance) ? { stance: cleanString(member.stance) } : {}),
    });
  }
  return out;
}

function normalizeMaxSpeakers(value?: number): number {
  const raw = Math.floor(Number(value));
  if (!Number.isFinite(raw) || raw <= 0) return MAX_SPOTLIGHT_SPEAKERS;
  return Math.min(MAX_SPOTLIGHT_SPEAKERS, Math.max(1, raw));
}

/** 名字是否出现在玩家本轮行动里（含 @点名 / 直接对话） */
function isAddressed(action: string, name: string): boolean {
  if (!action || !name) return false;
  return action.includes(name);
}

function assembleSelection(params: {
  cast: NormalizedSpotlightCast[];
  ids: string[];
  source: SpotlightSource;
  reason: string;
  addressedIds: string[];
  neglectedIds: string[];
}): SpotlightSelection {
  const picked = params.ids
    .map((id) => params.cast.find((c) => c.id === id))
    .filter((c): c is NormalizedSpotlightCast => !!c);
  return {
    speakerIds: picked.map((c) => c.id),
    names: picked.map((c) => c.name),
    reason: params.reason,
    source: params.source,
    addressedIds: params.addressedIds,
    neglectedIds: params.neglectedIds,
  };
}

/**
 * 确定性规则挑人（没有旁路小模型时的兜底，也是旁路输出非法时的保险）：
 * 1. 玩家手动指定 / @点名 / 对话直接指向的角色先上，最多 2 位；
 * 2. 空位优先给 silentTurns >= 3 的边缘配角，沉默越久越先被照顾；
 * 3. 仍无人需要开口时，只让最久没说话的那一位接一句；全场刚说过话就不硬凑。
 */
export function pickSpotlightSpeakersByRule(input: SpotlightInput): SpotlightSelection {
  const cast = normalizeSpotlightCast(input.cast);
  if (cast.length === 0) {
    return assembleSelection({
      cast,
      ids: [],
      source: 'rule',
      reason: '没有在场 NPC，本轮由主角自然接戏',
      addressedIds: [],
      neglectedIds: [],
    });
  }

  const max = normalizeMaxSpeakers(input.maxSpeakers);
  const action = cleanString(input.playerAction);
  const preferred = (Array.isArray(input.preferredSpeakerIds) ? input.preferredSpeakerIds : [])
    .map((id) => cleanString(id))
    .filter((id) => cast.some((c) => c.id === id));

  // 显式指定的人选拥有最高优先级，且不再补位（用户已经决定了让谁说）
  if (preferred.length > 0) {
    const ids = preferred.slice(0, max);
    const names = ids.map((id) => cast.find((c) => c.id === id)?.name).filter(Boolean);
    return assembleSelection({
      cast,
      ids,
      source: 'rule',
      reason: `按你指定的人选：${names.join('、')}`,
      addressedIds: [],
      neglectedIds: [],
    });
  }

  const addressed = cast
    .filter((c) => isAddressed(action, c.name))
    .sort((a, b) => action.indexOf(a.name) - action.indexOf(b.name))
    .map((c) => c.id);

  const neglected = cast
    .filter((c) => !addressed.includes(c.id) && c.silentTurns >= SPOTLIGHT_SILENT_THRESHOLD)
    .sort((a, b) => b.silentTurns - a.silentTurns || cast.indexOf(a) - cast.indexOf(b))
    .map((c) => c.id);

  const ids: string[] = [];
  for (const id of [...addressed, ...neglected]) {
    if (ids.length >= max) break;
    if (!ids.includes(id)) ids.push(id);
  }

  if (ids.length === 0) {
    const quietest = [...cast].sort(
      (a, b) => b.silentTurns - a.silentTurns || cast.indexOf(a) - cast.indexOf(b)
    )[0];
    if (!quietest || quietest.silentTurns <= 0) {
      return assembleSelection({
        cast,
        ids: [],
        source: 'rule',
        reason: '在场角色刚刚都开过口，本轮不强行安排 NPC 台词',
        addressedIds: [],
        neglectedIds: [],
      });
    }
    return assembleSelection({
      cast,
      ids: [quietest.id],
      source: 'rule',
      reason: `只让最久没开口的「${quietest.name}」接一句`,
      addressedIds: [],
      neglectedIds: [],
    });
  }

  const parts: string[] = [];
  if (addressed.length > 0) {
    const names = addressed
      .slice(0, max)
      .map((id) => cast.find((c) => c.id === id)?.name)
      .filter(Boolean);
    parts.push(`玩家点名 / 直接对话：${names.join('、')}`);
  }
  const pickedNeglected = neglected.filter((id) => ids.includes(id));
  if (pickedNeglected.length > 0) {
    const detail = pickedNeglected
      .map((id) => {
        const member = cast.find((c) => c.id === id);
        return member ? `${member.name}（连续 ${member.silentTurns} 轮没开口）` : '';
      })
      .filter(Boolean);
    parts.push(`聚光灯补位：${detail.join('、')}`);
  }
  return assembleSelection({
    cast,
    ids,
    source: 'rule',
    reason: parts.join('；'),
    addressedIds: addressed,
    neglectedIds: neglected,
  });
}

/**
 * 组装「聚光灯调度」提示词：只让旁路小模型回答「这一轮该谁开口」，
 * 输出 JSON，方便解析；不续写任何台词。
 */
export function buildSpotlightDispatchPrompt(input: SpotlightInput): string {
  const cast = normalizeSpotlightCast(input.cast);
  const max = normalizeMaxSpeakers(input.maxSpeakers);
  const action = compactText(input.playerAction, 200) || '（玩家没有写具体行动）';
  const lines: string[] = [
    '【聚光灯调度】',
    '你是一场多人剧情里的场记，只决定「这一轮该由在场哪 1~2 位角色开口」，不写台词、不续写剧情。',
    `【玩家本轮行动】${action}`,
  ];
  const location = cleanString(input.location);
  if (location) lines.push(`【当前地点】${compactText(location, 40)}`);
  lines.push('【在场 NPC】');
  for (const member of cast) {
    const st = member.stance ? `｜当前意图：${member.stance}` : '';
    lines.push(`- ${member.name}（连续 ${member.silentTurns} 轮没开口${st}）`);
  }
  lines.push(
    '【挑人规则】',
    `1. 玩家 @点名 或对话直接指向谁，谁先上；总人数不超过 ${max} 位。`,
    '2. 剩下的位置优先给「连续 3 轮以上没开口」的边缘配角，别让固定几个人霸占整场。',
    '3. 刚刚才说过话、且玩家也没点到的人不要再安排，避免每位 NPC 都硬凑一句。',
    '4. 只从【在场 NPC】里挑，用角色名回答；真的不需要 NPC 回应时给空数组。',
    '【输出格式】只输出一个 JSON 对象，不要解释、不要 Markdown 代码块：',
    '{"speakers":["角色名"],"reason":"一句话说明为什么是他们"}'
  );
  return lines.join('\n');
}

/** 从模型输出里抠出第一个完整的 JSON 对象（容忍前后解释文字与 ```json 围栏） */
function extractSpotlightJson(raw: string): Record<string, unknown> | null {
  const text = raw.replace(/```json/gi, '```').replace(/\r\n?/g, '\n');
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed: unknown = JSON.parse(text.slice(start, i + 1));
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * 解析旁路小模型的挑人结果：名字或 id 都接受，未登记的候选直接丢弃，
 * 去重后最多 2 位；解析不出合法人选时返回 null，由调用方回退到规则。
 */
export function parseSpotlightSelection(
  rawText: string,
  cast: readonly SpotlightCastMember[],
  maxSpeakers?: number
): { speakerIds: string[]; names: string[]; reason: string } | null {
  if (typeof rawText !== 'string') return null;
  const obj = extractSpotlightJson(rawText);
  if (!obj) return null;
  const normalized = normalizeSpotlightCast(cast);
  const max = normalizeMaxSpeakers(maxSpeakers);
  const rawList = Array.isArray(obj.speakers)
    ? obj.speakers
    : Array.isArray(obj.speakerIds)
      ? obj.speakerIds
      : typeof obj.speakers === 'string'
        ? [obj.speakers]
        : [];

  const ids: string[] = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const target = item.trim().toLowerCase();
    if (!target) continue;
    const hit = normalized.find(
      (c) => c.id.toLowerCase() === target || c.name.toLowerCase() === target
    );
    if (!hit || ids.includes(hit.id)) continue;
    ids.push(hit.id);
    if (ids.length >= max) break;
  }
  if (ids.length === 0) return null;
  return {
    speakerIds: ids,
    names: ids.map((id) => normalized.find((c) => c.id === id)?.name ?? id),
    reason: compactText(obj.reason, 80),
  };
}

/**
 * 聚光灯调度入口：有旁路请求时先问小模型，失败 / 输出非法 / 空选都回退到规则挑人。
 * 只读输入，不写存档；`request` 由调用方注入，纯逻辑层不直接依赖网络模块。
 */
export async function dispatchSpotlightSpeakers(params: {
  input: SpotlightInput;
  /** 旁路小模型调用；不传则纯规则挑人 */
  request?: (prompt: string) => Promise<string>;
}): Promise<SpotlightSelection> {
  const rulePick = pickSpotlightSpeakersByRule(params.input);
  if (!params.request) return rulePick;

  try {
    const raw = await params.request(buildSpotlightDispatchPrompt(params.input));
    const parsed = parseSpotlightSelection(raw, params.input.cast, params.input.maxSpeakers);
    if (!parsed) return rulePick;
    const cast = normalizeSpotlightCast(params.input.cast);
    const neglected = cast
      .filter(
        (c) => parsed.speakerIds.includes(c.id) && c.silentTurns >= SPOTLIGHT_SILENT_THRESHOLD
      )
      .map((c) => c.id);
    return assembleSelection({
      cast,
      ids: parsed.speakerIds,
      source: 'sidecar',
      reason: parsed.reason || rulePick.reason,
      addressedIds: rulePick.addressedIds,
      neglectedIds: neglected,
    });
  } catch {
    return rulePick;
  }
}
