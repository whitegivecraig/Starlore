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
