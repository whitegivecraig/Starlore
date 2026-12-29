import type { ApiConfig, Character, OpenAIMessage } from '../types/index.ts';
import { requestTaskChatCompletion } from './sidecarClient.ts';

/**
 * 剧情人物（NPC）识别与登记
 *
 * 模型被要求在「新人物/新地点首次登场」时，于回复末尾另起一行输出登记标记：
 *   【新登场：姓名|身份定位|性格关键词|说话口吻】
 *   【新地点：名称|场景描述|氛围或线索】
 * 这里负责把标记解析出来、从正文里剥离，并转成角色卡 / 世界书条目。
 */

export interface ParsedNpc {
  name: string;
  tagline: string;
  personality: string;
  speakingStyle: string;
  avatar?: string;
}

/** 剧情里新出现、需要记进世界书的地点或设定（物品/势力/规则等） */
export interface ParsedPlace {
  name: string;
  description: string;
  vibe: string;
  category?: string;
}

/** 地点/设定标记：【新地点：...】或【新设定：名称|类型(物品/势力/规则)|描述|线索】 */
const PLACE_MARKER =
  /[【[]\s*(新地点|新场景|地点|场景|新场所|新设定|新物品|新势力|新规则|新契约|物品|势力|规则)\s*(?:[:：]\s*)?([^】\]\n]+?)\s*[】\]]/g;
const EMPTY_PLACE_MARKER =
  /[【[]\s*(?:新地点|新场景|地点|场景|新场所|新设定|新物品|新势力|新规则|新契约|物品|势力|规则)\s*[】\]]/g;
const EMPTY_PLACE_FOLLOW =
  /[【[]\s*(新地点|新场景|地点|场景|新场所|新设定|新物品|新势力|新规则|新契约|物品|势力|规则)\s*[】\]]\s*([^\n【[]+?)(?=\n|$)/g;

/** 完整标记：允许全角/半角方括号、冒号可省、字段用 | 或 ｜ 分隔 */
const NPC_MARKER =
  /[【[]\s*(?:新登场|新人物|新角色|新增人物|NPC|npc)\s*(?:[:：]\s*)?([^】\]\n]+?)\s*[】\]]/g;

/** 空标记（模型只写了「【新登场】」没给内容） */
const EMPTY_MARKER = /[【[]\s*(?:新登场|新人物|新角色|新增人物|NPC|npc)\s*[】\]]/g;

/** 模型把内容写到标记外面：「【新登场】艾琳|酒保」→ 归一化成标准形式（只在整段生成完成后用） */
const EMPTY_FOLLOW =
  /[【[]\s*(新登场|新人物|新角色|新增人物|NPC|npc)\s*[】\]]\s*([^\n【[]+?)(?=\n|$)/g;

/** 流式输出时还没闭合的标记开头，展示时要临时截掉 */
const OPEN_TOKENS = [
  '【新登场',
  '【新人物',
  '【新角色',
  '【新增人物',
  '【NPC',
  '【新地点',
  '【新场景',
  '【地点',
  '【场景',
  '【新设定',
  '【新物品',
  '【新势力',
  '【新规则',
  '【新契约',
  '[新登场',
  '[新人物',
  '[新角色',
  '[新增人物',
  '[NPC',
  '[新地点',
  '[地点',
  '[新设定',
  '[新物品',
  '[新势力',
  '[新规则',
];

const FIELD_LABELS = [
  '身份定位',
  '性格关键词',
  '说话口吻',
  '说话风格',
  '姓名',
  '名字',
  '身份',
  '定位',
  '性格',
  '口吻',
  '头像',
].sort((a, b) => b.length - a.length);

const AVATAR_POOL = ['🧑', '👩', '👨', '🧙', '🕵️', '🧝', '👵', '👴', '🧑‍🚀', '🧑‍🔧', '👧', '👦'];

function cleanField(s: string): string {
  return s.replace(/^[\s·•\-—、]+/, '').replace(/[\s·•\-—]+$/, '').trim();
}

function stripLabel(s: string): string {
  for (const label of FIELD_LABELS) {
    if (s.startsWith(label)) {
      return s.slice(label.length).replace(/^[:：]\s*/, '').trim();
    }
  }
  return s;
}

function isEmojiLike(s: string): boolean {
  if (!s) return false;
  // 单个 emoji / 组合 emoji，长度按码点算不超过 4
  return Array.from(s).length <= 4 && !/[a-zA-Z0-9\u4e00-\u9fa5]/.test(s);
}

export function pickAvatar(name: string): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)!) % 100000;
  return AVATAR_POOL[hash % AVATAR_POOL.length];
}

function parseBody(body: string): ParsedNpc | null {
  const cleaned = body.replace(/^[\s:：]+/, '').trim();
  if (!cleaned) return null;

  let parts = cleaned
    .split(/[|｜]/)
    .map(cleanField)
    .filter(Boolean);
  // 有些小模型不用竖线，改用逗号/顿号
  if (parts.length <= 1) {
    parts = cleaned
      .split(/[，,；;]/)
      .map(cleanField)
      .filter(Boolean);
  }

  const rawName = stripLabel(parts[0] || '');
  const name = rawName.replace(/[（(][^）)]*[）)]/g, '').trim();
  if (!name || name.length > 20) return null;
  // 「新登场」后面跟的不是名字而是句子，直接放弃，避免脏数据
  if (/[。！？!?]/.test(name)) return null;

  const rest = parts.slice(1);
  const avatarField = rest.find((p) => isEmojiLike(stripLabel(p)));

  return {
    name,
    tagline: stripLabel(rest[0] || ''),
    personality: stripLabel(rest[1] || ''),
    speakingStyle: stripLabel(rest[2] || ''),
    avatar: avatarField ? stripLabel(avatarField) : undefined,
  };
}

const NPC_IDENTITY_NOISE_RE = /[\s「」『』“”"'【】《》〈〉()（）·•・\-—_]+/g;
const NPC_TITLE_AFFIX_RE =
  /^(?:老板娘|老板|掌柜|店长|酒保|队长|副队长|长老|宗主|掌门|师尊|师父|师傅|师兄|师姐|师弟|师妹|前辈|道友|大人|先生|小姐|女士|夫人|公子|少爷|警官|侦探|医生|教授|博士|将军|统领|护法)|(?:老板娘|老板|掌柜|店长|酒保|队长|副队长|长老|宗主|掌门|师尊|师父|师傅|师兄|师姐|师弟|师妹|前辈|道友|大人|先生|小姐|女士|夫人|公子|少爷|警官|侦探|医生|教授|博士|将军|统领|护法)$/g;

/** 归一化人物名用于防「影分身」重名去重（去空白/引号/分隔点、统一小写） */
export function normalizeNpcIdentityKey(raw: string): string {
  return (raw ?? '').trim().replace(NPC_IDENTITY_NOISE_RE, '').toLowerCase();
}

/** 剥掉首尾常见称谓词缀，仅当剩余主名 ≥ 2 字时返回，避免误合并「张三 / 张三丰」 */
export function stripNpcTitleAffix(normKey: string): string {
  const stripped = normKey.replace(NPC_TITLE_AFFIX_RE, '');
  return Array.from(stripped).length >= 2 ? stripped : normKey;
}

/** 判断两个人物名是否指向同一角色（精确归一化匹配，或同主名加常见称谓变体） */
export function isSameNpcName(a: string, b: string): boolean {
  const na = normalizeNpcIdentityKey(a);
  const nb = normalizeNpcIdentityKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const sa = stripNpcTitleAffix(na);
  const sb = stripNpcTitleAffix(nb);
  if (sa === sb && Array.from(sa).length >= 2) {
    // 至少一方确实带有称谓词缀，避免把完全无关的字面撞车合并
    return sa !== na || sb !== nb;
  }
  return false;
}

/** 解析回复里所有「新人物登场」标记 */
export function parseNpcMarkers(text: string): ParsedNpc[] {
  if (!text) return [];
  const normalized = text.replace(EMPTY_FOLLOW, '【$1：$2】');
  const found: ParsedNpc[] = [];
  NPC_MARKER.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NPC_MARKER.exec(normalized)) !== null) {
    const npc = parseBody(match[1] || '');
    if (!npc) continue;
    if (found.some((existing) => isSameNpcName(existing.name, npc.name))) continue;
    found.push(npc);
  }
  return found;
}

const LORE_CATEGORY_RE = /^(物品|道具|信物|装备|势力|组织|派系|规则|契约|约定|设定|地点|场景)$/;

function categoryFromTag(tag: string): string {
  if (tag.includes('物品')) return '物品';
  if (tag.includes('势力')) return '势力';
  if (tag.includes('规则') || tag.includes('契约')) return '规则';
  if (tag.includes('设定')) return '设定';
  return '地点';
}

/** 解析地点与设定标记：【新地点：名称|描述|氛围】或【新设定：名称|类型|描述|线索】 */
export function parsePlaceMarkers(text: string): ParsedPlace[] {
  if (!text) return [];
  const normalized = text.replace(EMPTY_PLACE_FOLLOW, '【$1：$2】');
  const found: ParsedPlace[] = [];
  const seen = new Set<string>();
  PLACE_MARKER.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PLACE_MARKER.exec(normalized)) !== null) {
    const tag = (m[1] || '').trim();
    // 去掉正文开头的冒号：`【新地点：】` 会被正则把冒号当正文吞进来，
    // 不剥掉就会登记出一个名字叫「：」的垃圾地点。
    const body = (m[2] || '').replace(/^[\s:：]+/, '');
    const rawParts = body
      .split(/[|｜]/)
      .map((s) => s.replace(/^[\s·•\-—、]+|[\s·•\-—]+$/g, '').trim());
    // 首字段为空说明标记本身没写名字（如 `【新地点：|描述】`），直接丢弃，
    // 不能 filter(Boolean) 后再取首项，否则描述会被错当成名字。
    const rawName = rawParts[0] ?? '';
    if (!rawName) continue;
    const parts = rawParts.slice(1).filter(Boolean);
    const name = rawName.replace(/[（(][^）)]*[）)]$/, '').trim();
    if (!name || name.length > 20 || /^[：:|\s]+$/.test(name) || seen.has(name)) continue;
    seen.add(name);

    let category = categoryFromTag(tag);
    let rest = parts;
    if (rest[0] && LORE_CATEGORY_RE.test(rest[0])) {
      category = rest[0];
      rest = rest.slice(1);
    }
    found.push({
      name,
      description: rest[0] || '',
      vibe: rest[1] || '',
      category,
    });
  }
  return found;
}

/** 从正文里去掉登记标记（含流式输出中尚未闭合的半截标记） */
export function stripNpcMarkers(text: string, isFinal = false): string {
  if (!text) return '';
  let src = isFinal ? text.replace(EMPTY_FOLLOW, '【$1：$2】') : text;
  if (isFinal) src = src.replace(EMPTY_PLACE_FOLLOW, '【$1：$2】');
  let out = src
    .replace(NPC_MARKER, '')
    .replace(PLACE_MARKER, '')
    .replace(EMPTY_MARKER, '')
    .replace(EMPTY_PLACE_MARKER, '');

  // 流式输出时标记可能只到一半，先把它藏起来，避免正文里闪出「【新登场：艾」；
  // 终稿也走同一条清理（被长度上限截断时同样会留下半截标记）。
  out = cutPendingMarkerTail(out);

  return out.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+$/gm, '').trimEnd();
}

/** 正文里是否还有未闭合的登记标记（流式输出 / 被长度上限截断时用来把半截标记藏起来） */
function cutPendingMarkerTail(text: string): string {
  const tailStart = Math.max(0, text.length - 200);
  const tail = text.slice(tailStart);
  for (const token of OPEN_TOKENS) {
    const idx = tail.lastIndexOf(token);
    if (idx === -1) continue;
    if (!/[】\]]/.test(tail.slice(idx))) return text.slice(0, tailStart + idx);
  }
  return text;
}

export function npcToCharacter(
  npc: ParsedNpc,
  opts: {
    sessionId: string;
    sessionTitle?: string;
    context?: string;
    worldbookId?: string;
  }
): Character {
  const snippet = (opts.context || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(-140);
  const where = opts.sessionTitle ? `《${opts.sessionTitle}》` : '当前剧情';

  return {
    id: `char-npc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: npc.name,
    avatar: npc.avatar || pickAvatar(npc.name),
    tagline: npc.tagline || '剧情中登场的配角',
    personality: npc.personality || '',
    speakingStyle: npc.speakingStyle || '',
    scenario: snippet ? `在${where}中登场：……${snippet}` : `在${where}中登场。`,
    firstMessage: '',
    exampleDialogue: '',
    worldbookId: opts.worldbookId,
    createdAt: Date.now(),
    origin: 'story',
    sessionId: opts.sessionId,
    lastSeenAt: Date.now(),
  };
}

const CARD_FIELD_MAP: Record<string, keyof Character> = {
  定位: 'tagline',
  身份: 'tagline',
  性格: 'personality',
  口吻: 'speakingStyle',
  说话风格: 'speakingStyle',
  语气: 'speakingStyle',
  背景: 'scenario',
  场景: 'scenario',
  处境: 'scenario',
  开场白: 'firstMessage',
  对话示例: 'exampleDialogue',
};

/** 让模型把一张「自动登记」的薄角色卡补全成完整设定 */
export async function generateCharacterCard(params: {
  apiConfig: ApiConfig;
  character: Character;
  signal?: AbortSignal;
}): Promise<Partial<Character>> {
  const { apiConfig, character, signal } = params;
  const known = [
    character.tagline && `定位：${character.tagline}`,
    character.personality && `性格：${character.personality}`,
    character.speakingStyle && `口吻：${character.speakingStyle}`,
    character.scenario && `登场片段：${character.scenario}`,
  ]
    .filter(Boolean)
    .join('\n');

  const messages: OpenAIMessage[] = [
    {
      role: 'system',
      content:
        '你是角色设定师。请根据给定的角色名与剧情片段，补全一份可用于角色扮演的角色设定。' +
        '只输出下面五个字段，每个字段一行，用中文，不要输出多余解释、不要用 Markdown 标题：\n' +
        '定位：一句话身份定位\n' +
        '性格：60~120 字的性格与核心设定\n' +
        '口吻：30~60 字的说话风格与口癖\n' +
        '背景：80~150 字的当前处境与人物关系\n' +
        '开场白：60~120 字的开场白，动作用*包裹*，对话用“”，可用 {{user}} 指代对方',
    },
    {
      role: 'user',
      content: `角色名：${character.name}\n${known || '（暂无更多信息，请合理创作）'}`,
    },
  ];

  const raw = await requestTaskChatCompletion({
    apiConfig,
    task: 'cardRefine',
    messages,
    signal,
    maxTokens: 800,
    temperature: 0.75,
  });

  const patch: Partial<Character> = {};
  const buf = patch as Record<string, string | undefined>;
  let currentKey: string | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*#\s]*([^\s:：]{2,6})\s*[:：]\s*(.*)$/);
    const mapped = m ? CARD_FIELD_MAP[m[1]] : undefined;
    if (m && mapped) {
      currentKey = mapped;
      buf[currentKey] = (m[2] || '').trim();
      continue;
    }
    if (currentKey && line.trim()) {
      const prev = buf[currentKey] ?? '';
      buf[currentKey] = `${prev ? `${prev}\n` : ''}${line.trim()}`;
    }
  }

  const filled = (['tagline', 'personality', 'speakingStyle', 'scenario'] as const).filter(
    (k) => String(patch[k] || '').trim().length > 4
  );
  if (filled.length < 2) {
    throw new Error('模型返回的格式无法解析，请再试一次（或换一个更听话的模型）');
  }
  return patch;
}
