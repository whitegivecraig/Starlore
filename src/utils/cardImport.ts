import type { Character, Worldbook, WorldbookEntry } from '../types/index.ts';
import { blobToDataUrl } from './imageTools.ts';
import { mapRegexScriptFind, sanitizeRegexFlags } from './importNormalize.ts';
import { mapStRegexScriptToRule } from './jsonlImport.ts';
import { type TextRule } from './regexRules.ts';

export { mapRegexScriptFind, sanitizeRegexFlags };

/**
 * 酒馆角色卡（SillyTavern / TavernAI / Chub）导入
 *
 * 支持三种载体：
 * - PNG：V2 把 base64 JSON 写在 tEXt 块 `chara` 里，V3 写在 `ccv3` 里（同时保留 chara 兼容）
 * - JSON：V2/V3 的 { spec, data: {...} }，以及 V1 的平铺对象
 * - 角色卡内嵌的 character_book：转成本应用的世界书，跟着角色一起建
 *
 * 只做解析与字段映射，不碰 store：id 与重名都由调用方处理。
 */

export type ImportedCharacter = Character & {
  /** 卡内自带的世界书：store 建卡时一并建书并回填 worldbookId */
  attachWorldbook?: Worldbook;
  /** 卡内附带的酒馆正则脚本（extensions.regex_scripts） */
  importedTextRules?: TextRule[];
};

export interface CardParseResult {
  characters: ImportedCharacter[];
  warnings: string[];
}

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/* ── PNG 文本块 ─────────────────────────────────────────── */

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isPngBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}

interface PngTextChunk {
  keyword: string;
  text: string;
}

const latin1Decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('latin1') : null;

const latin1 = (bytes: Uint8Array) => {
  if (latin1Decoder) return latin1Decoder.decode(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
};

async function inflateBytes(bytes: Uint8Array): Promise<Uint8Array<ArrayBufferLike>> {
  if (typeof DecompressionStream === 'undefined') return new Uint8Array();
  try {
    const stream = new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return new Uint8Array();
  }
}

/** 顺序扫 PNG 的 chunk，收集 tEXt / iTXt；遇到 IEND 就停 */
async function readPngTextChunks(buffer: ArrayBuffer): Promise<PngTextChunk[]> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (!isPngBytes(bytes)) return [];
  const chunks: PngTextChunk[] = [];
  let off = 8;
  while (off + 12 <= bytes.length) {
    const len = view.getUint32(off);
    const type = latin1(bytes.subarray(off + 4, off + 8));
    const start = off + 8;
    const end = start + len;
    if (len > bytes.length || end + 4 > bytes.length) break;
    const data = bytes.subarray(start, end);

    if (type === 'tEXt') {
      const nul = data.indexOf(0);
      if (nul > 0) {
        chunks.push({ keyword: latin1(data.subarray(0, nul)), text: latin1(data.subarray(nul + 1)) });
      }
    } else if (type === 'iTXt') {
      const nul = data.indexOf(0);
      if (nul > 0) {
        const keyword = latin1(data.subarray(0, nul));
        const compressed = data[nul + 1] === 1;
        let cursor = nul + 3;
        const langEnd = data.indexOf(0, cursor);
        if (langEnd > -1) {
          const transEnd = data.indexOf(0, langEnd + 1);
          if (transEnd > -1) {
            let body: Uint8Array<ArrayBufferLike> = data.subarray(transEnd + 1);
            if (compressed) body = await inflateBytes(body);
            chunks.push({ keyword, text: new TextDecoder().decode(body) });
          }
        }
      }
    } else if (type === 'zTXt') {
      const nul = data.indexOf(0);
      if (nul > 0) {
        const keyword = latin1(data.subarray(0, nul));
        const body = await inflateBytes(data.subarray(nul + 2));
        if (body.length) chunks.push({ keyword, text: latin1(body) });
      }
    }

    if (type === 'IEND') break;
    off = end + 4;
  }
  return chunks;
}

/** 卡数据可能是 base64（SillyTavern 写卡方式），也可能被别的工具写成明文 JSON */
function decodeCardPayload(text: string): string {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{')) return trimmed;
  try {
    let b64 = trimmed.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4;
    if (pad) b64 += '='.repeat(4 - pad);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
}

/* ── 字段映射 ───────────────────────────────────────────── */

/** V2/V3 是 { spec, data }，V1 是平铺；靠 first_mes / mes_example / spec 辨认，避免误吃本应用的角色卡 */
function asTavernData(value: unknown): Record<string, unknown> | null {
  const record = asRecord(value);
  if (!record) return null;
  const inner = asRecord(record.data);
  if (inner && (typeof inner.name === 'string' || typeof inner.first_mes === 'string')) return inner;
  const looksTavern =
    'first_mes' in record ||
    'mes_example' in record ||
    'character_book' in record ||
    (typeof record.spec === 'string' && record.spec.startsWith('chara_card'));
  if (looksTavern && typeof record.name === 'string') return record;
  return null;
}

function firstSentence(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const cut = flat.split(/[。！？!?\n]/).find((part) => part.trim().length > 0)?.trim() || flat;
  return cut.length > max ? `${cut.slice(0, max)}…` : cut;
}

/** 形如 /pattern/flags 的关键词按正则处理，其余按子串 */
function parseKeyword(raw: string): { value: string; regex: boolean } {
  const match = /^\/(.+)\/([dgimsuvy]*)$/.exec(raw.trim());
  if (match) return { value: match[1], regex: true };
  return { value: raw.trim(), regex: false };
}

function mapBookEntry(raw: unknown, index: number): WorldbookEntry | null {
  const entry = asRecord(raw);
  if (!entry) return null;
  const keys = strArray(entry.keys ?? entry.key ?? entry.keywords).map((k) => k.trim()).filter(Boolean);
  const content = str(entry.content);
  if (!content.trim()) return null;
  const parsed = keys.map(parseKeyword);
  const title =
    str(entry.name).trim() ||
    str(entry.comment).trim() ||
    parsed[0]?.value.slice(0, 24) ||
    `条目 ${index + 1}`;
  const ext = asRecord(entry.extensions) ?? {};
  const useProb = entry.useProbability ?? ext.useProbability;
  const rawProb = num(ext.probability, num(entry.probability, 100));
  const probability = useProb === false ? 100 : rawProb;
  const selective = entry.selective ?? ext.selective;
  const secondaryRaw =
    selective === false
      ? []
      : strArray(entry.secondary_keys ?? entry.keysecondary ?? entry.keys_secondary)
          .map((k) => k.trim())
          .filter(Boolean);
  const selectiveLogicNum = num(entry.selectiveLogic, num(ext.selectiveLogic, 0));
  const logicMap: Record<number, WorldbookEntry['logicMode']> = {
    0: 'and_any',
    1: 'not_all',
    2: 'not_any',
    3: 'and_all',
  };
  const sticky = num(ext.sticky, num(entry.sticky, 0)) || undefined;
  const cooldown = num(ext.cooldown, num(entry.cooldown, 0)) || undefined;
  const delay = num(ext.delay, num(entry.delay, 0)) || undefined;
  const rawPos = entry.position ?? ext.position;
  const isAtDepth = rawPos === 4 || rawPos === 'at_depth';
  const depth = num(ext.depth, num(entry.depth, 4));
  const rawRole = num(ext.role, num(entry.role, 0));
  const roleMap: Record<number, WorldbookEntry['role']> = { 0: 'system', 1: 'user', 2: 'assistant' };
  const rawCase = entry.case_sensitive ?? entry.caseSensitive ?? ext.case_sensitive ?? ext.caseSensitive;
  const rawWhole = entry.match_whole_words ?? entry.matchWholeWords ?? ext.match_whole_words ?? ext.matchWholeWords;
  const group = str(entry.group).trim() || str(ext.group).trim();
  const preventRec = entry.preventRecursion ?? entry.prevent_recursion ?? ext.preventRecursion ?? ext.prevent_recursion;
  const excludeRec = entry.excludeRecursion ?? entry.exclude_recursion ?? ext.excludeRecursion ?? ext.exclude_recursion;
  const isStNative = 'key' in entry || 'disable' in entry || 'uid' in entry || preventRec !== undefined || excludeRec !== undefined;
  const recursive =
    typeof entry.recursive === 'boolean'
      ? entry.recursive
      : isStNative
        ? preventRec !== true
        : false;
  const enabled = entry.disable === true ? false : entry.enabled !== false;
  const entryExt: Record<string, unknown> = {
    ...(typeof rawCase === 'boolean' ? { case_sensitive: rawCase } : {}),
    ...(typeof rawWhole === 'boolean' ? { match_whole_words: rawWhole } : {}),
    ...(group ? { group } : {}),
    ...(excludeRec === true ? { exclude_recursion: true } : {}),
  };
  const baseEntry: WorldbookEntry = {
    id: `wbe-import-${index}`, title, keywords: parsed.map((p) => p.value),
    useRegex: parsed.some((p) => p.regex) || bool(entry.useRegex, false),
    alwaysActive: entry.constant === true || entry.alwaysActive === true,
    content, enabled, order: num(entry.insertion_order, num(entry.order, 100)),
    scanDepth: num(entry.scan_depth, num(entry.scanDepth, num(ext.scan_depth, 0))) || undefined,
    probability: Math.max(0, Math.min(100, probability)), recursive,
    ...(secondaryRaw.length > 0 ? { secondaryKeywords: secondaryRaw.map((k) => parseKeyword(k).value), logicMode: logicMap[selectiveLogicNum] ?? 'and_any' } : {}),
    ...(sticky ? { sticky } : {}), ...(cooldown ? { cooldown } : {}), ...(delay ? { delay } : {}),
    ...(isAtDepth ? { position: 'at_depth' as const, depth: Math.max(0, depth), role: roleMap[rawRole] ?? 'system' } : {}),
    ...(keys.length === 0 && entry.constant !== true && entry.alwaysActive !== true ? { alwaysActive: false } : {}),
    ...(Object.keys(entryExt).length > 0 ? { tavernExtensions: entryExt } : {}),
  } as WorldbookEntry;
  return baseEntry;
}

export function characterBookToWorldbook(book: unknown, charName: string): Worldbook | undefined {
  const record = asRecord(book);
  if (!record || record.entries == null) return undefined;
  const rawEntries = Array.isArray(record.entries)
    ? record.entries
    : asRecord(record.entries)
      ? Object.values(record.entries as Record<string, unknown>)
      : null;
  if (!rawEntries) return undefined;
  const entries = rawEntries
    .map((entry, i) => mapBookEntry(entry, i))
    .filter((e): e is WorldbookEntry => !!e);
  if (entries.length === 0) return undefined;
  return {
    id: 'wb-pending',
    name: str(record.name).trim() || `${charName} 的世界书`,
    description: str(record.description),
    globalLore: '',
    entries,
  };
}

/** 头像压到 384：列表里只显示 40~96px，再大就是白占配额；PNG 保留透明 */
export async function shrinkAvatar(dataUrl: string): Promise<string> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') return dataUrl;
  const isPng = dataUrl.startsWith('data:image/png');
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const longest = Math.max(img.width, img.height);
        const scale = longest > 384 ? 384 / longest : 1;
        if (scale === 1 && dataUrl.length < 260_000) {
          resolve(dataUrl);
          return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL(isPng ? 'image/png' : 'image/jpeg', 0.85));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

const V3_EMOTION_MAP: Record<string, keyof NonNullable<Character['emotionAvatars']>> = {
  neutral: 'neutral',
  normal: 'neutral',
  默认: 'neutral',
  平静: 'neutral',
  happy: 'happy',
  joy: 'happy',
  smile: 'happy',
  开心: 'happy',
  愉悦: 'happy',
  sad: 'sad',
  cry: 'sad',
  sorrow: 'sad',
  难过: 'sad',
  悲伤: 'sad',
  angry: 'angry',
  mad: 'angry',
  furious: 'angry',
  愤怒: 'angry',
  生气: 'angry',
  shy: 'shy',
  blush: 'shy',
  embarrassed: 'shy',
  害羞: 'shy',
  脸红: 'shy',
  surprised: 'surprised',
  shock: 'surprised',
  惊讶: 'surprised',
};

function parseV3Assets(rawAssets: unknown): {
  sprites?: Character['emotionAvatars'];
  droppedRemote: number;
} {
  const sprites: NonNullable<Character['emotionAvatars']> = {};
  let droppedRemote = 0;
  if (!Array.isArray(rawAssets)) return { droppedRemote };
  for (const item of rawAssets) {
    const rec = asRecord(item);
    if (!rec) continue;
    const uri = str(rec.uri).trim();
    if (!uri) continue;
    // 只接受内嵌 data:，外链立绘一律不导入：否则打开卡/切表情就会向卡作者的域名
    // 发请求，等于把「谁在什么时候用了这张卡」白送出去。需要的话用户可手动填地址。
    if (!uri.startsWith('data:')) {
      if (/^https?:\/\//i.test(uri)) droppedRemote += 1;
      continue;
    }
    const label = `${str(rec.name)} ${str(rec.type)}`.toLowerCase();
    for (const [token, emotion] of Object.entries(V3_EMOTION_MAP)) {
      if (label.includes(token) && !sprites[emotion]) {
        sprites[emotion] = uri;
        break;
      }
    }
  }
  return {
    sprites: Object.keys(sprites).length > 0 ? sprites : undefined,
    droppedRemote,
  };
}

function mapCharacter(data: Record<string, unknown>, avatar: string): CardParseResult {
  const warnings: string[] = [];
  const name = str(data.name).trim();
  if (!name) return { characters: [], warnings: ['角色卡没有名字，已跳过'] };

  const description = str(data.description).trim();
  const personality = str(data.personality).trim();
  const mergedPersonality = [description, personality && `性格：${personality}`]
    .filter(Boolean)
    .join('\n\n');
  const greetings = strArray(data.alternate_greetings).filter((g) => g.trim());
  const firstMessage = str(data.first_mes).trim() || greetings[0] || '';
  const tags = strArray(data.tags).map((t) => t.trim()).filter(Boolean);
  const creatorNotes = str(data.creator_notes).trim();
  const groupOnlyGreetings = strArray(data.group_only_greetings).filter((g) => g.trim());
  const rawExtBase = asRecord(data.extensions);
  const rawExt =
    groupOnlyGreetings.length > 0
      ? { ...(rawExtBase ?? {}), group_only_greetings: groupOnlyGreetings }
      : rawExtBase;
  const { sprites: emotionSprites, droppedRemote } = parseV3Assets(data.assets);
  if (droppedRemote > 0) {
    warnings.push(
      `${name}：已忽略 ${droppedRemote} 个外链立绘（外链会在打开卡片时向第三方暴露 IP，需要的话请手动填本地图片）`
    );
  }

  const importedTextRules: TextRule[] = [];
  if (rawExt && Array.isArray(rawExt.regex_scripts)) {
    for (const item of rawExt.regex_scripts) {
      const rule = mapStRegexScriptToRule(item, `${name} 正则`, warnings);
      if (rule) importedTextRules.push(rule);
    }
  }

  const character: ImportedCharacter = {
    id: 'char-pending',
    name,
    avatar: avatar || '🌟',
    tagline: firstSentence(description),
    personality: mergedPersonality,
    scenario: str(data.scenario),
    speakingStyle: '',
    firstMessage,
    exampleDialogue: str(data.mes_example),
    worldbookId: undefined,
    createdAt: Date.now(),
    origin: 'manual',
    systemPrompt: str(data.system_prompt).trim() || undefined,
    authorNote: str(data.post_history_instructions).trim() || undefined,
    ...(greetings.length > 0 ? { alternateGreetings: greetings } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(creatorNotes ? { creatorNotes } : {}),
    ...(rawExt && Object.keys(rawExt).length > 0 ? { tavernExtensions: rawExt } : {}),
    ...(emotionSprites ? { emotionAvatars: emotionSprites } : {}),
    ...(importedTextRules.length > 0 ? { importedTextRules } : {}),
  };

  const book = characterBookToWorldbook(data.character_book, name);
  if (book) character.attachWorldbook = book;

  if (greetings.length > 1) {
    warnings.push(`${name}：已保留 ${greetings.length} 条备用开场白`);
  }
  return { characters: [character], warnings };
}

/* ── 对外入口 ───────────────────────────────────────────── */

/** 解析 PNG 角色卡；不是酒馆卡时返回空结果并给出可读原因 */
export async function parsePngCard(file: Blob): Promise<CardParseResult> {
  const buffer = await file.arrayBuffer();
  const chunks = await readPngTextChunks(buffer);
  const candidates = [
    ...chunks.filter((c) => c.keyword === 'ccv3'),
    ...chunks.filter((c) => c.keyword === 'chara'),
  ].map((c) => c.text).filter(Boolean);

  if (candidates.length === 0) {
    return {
      characters: [],
      warnings: ['这张 PNG 里没有角色卡数据（缺少 chara / ccv3 文本块）'],
    };
  }

  let data: Record<string, unknown> | null = null;
  let sawValidJson = false;
  for (const payload of candidates) {
    try {
      const parsed = JSON.parse(decodeCardPayload(payload));
      sawValidJson = true;
      const mapped = asTavernData(parsed);
      if (mapped) {
        data = mapped;
        break;
      }
    } catch {
      /* ccv3 损坏时自动回退尝试 chara */
    }
  }

  if (!data) {
    return {
      characters: [],
      warnings: [sawValidJson ? 'PNG 里不是可识别的酒馆角色卡格式' : 'PNG 里的角色卡数据不是合法 JSON，可能已损坏'],
    };
  }

  const rawAvatar = await blobToDataUrl(file);
  const avatar = await shrinkAvatar(rawAvatar);
  return mapCharacter(data, avatar);
}

/** 解析角色卡 JSON（V1/V2/V3 都认）；不是酒馆卡时返回 null，让调用方走本应用格式 */
export function parseTavernCardJson(value: unknown): CardParseResult | null {
  const data = asTavernData(value);
  if (!data) return null;
  return mapCharacter(data, '');
}

export function looksLikePngFile(file: Blob): boolean {
  return /\.png$/i.test('name' in file ? String((file as File).name) : '');
}
