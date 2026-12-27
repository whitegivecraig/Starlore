import { normalizePlotPlan } from './plotPlan.ts';
import { normalizeSummary } from './sessionMemory.ts';
import { isStarlorePackPayload, parseStarlorePack, type StarlorePack } from './starlorePack.ts';
import {
  characterBookToWorldbook,
  isPngBytes,
  parsePngCard,
  parseTavernCardJson,
  type ImportedCharacter,
} from './cardImport.ts';
import type {
  CardRefineMeta,
  Character,
  ChatMessage,
  ChatSession,
  PendingWorldTask,
  PlotPlan,
  SessionSummary,
  UserPersona,
  Worldbook,
  WorldbookEntry,
} from '../types/index.ts';

/**
 * 通用导入解析器
 *
 * 支持三类数据：
 * - 角色卡：单个角色 JSON / 角色数组 / 整包备份 JSON 里的 characters
 * - 世界书：单个世界书 JSON / 数组 / 整包备份里的 worldbooks
 * - 剧情：存档 JSON / 数组 / 整包备份里的 sessions，以及本应用导出的 Markdown 故事
 *
 * 这里只做「解析 + 归一化」，不碰 store：导入时统一发新 id，避免和现有数据撞车。
 */

export interface StoryDraft {
  title: string;
  messages: ChatMessage[];
  /** 从文件里读到的角色/世界书/配角/面具名字，仅作为 UI 默认选择与整包自动绑定建议 */
  sourceCharacterName?: string;
  sourceWorldbookName?: string;
  sourceCastNames?: string[];
  sourcePersonaName?: string;
  sceneMode?: 'multi' | 'solo';
  trackAffection?: boolean;
  variables?: Record<string, string | number>;
  /** 整包备份里存档自带的剧情玩法，导入时一并带过来 */
  plot?: PlotPlan;
  /** 跨存档时间线锚点：原样带过来，避免导入后与其他存档的时间关系丢失 */
  timelineOrder?: number;
  timelineEra?: string;
  /** 存档自带的长期摘要，导入时重新分配 id 并指向新存档 */
  summaries?: SessionSummary[];
  /**
   * 存档自带的离队待办：导出包里的 characterId 是旧 id，
   * 整包导入时按 characterName 重新绑定到刚导入的新角色。
   */
  pendingTasks?: PendingWorldTask[];
}

export interface ParsedImport {
  characters: ImportedCharacter[];
  worldbooks: Worldbook[];
  stories: StoryDraft[];
  personas?: UserPersona[];
  /** 展开 starlorepack 时保留的包级元数据（文本规则 / 扩展 / 玩法 / 皮肤 / 提示词块等），由调用方决定是否安装 */
  pack?: Omit<StarlorePack, 'characters' | 'worldbooks' | 'mediaPool'>;
  warnings: string[];
}

export const MAX_IMPORT_CHARS = 10 * 1024 * 1024;
const STORY_CHUNK_CHARS = 3500;
/** 时期标签上限与状态归一化保持一致：超长没有意义，且按码点截断避免劈开 emoji */
const TIMELINE_ERA_MAX_CHARS = 30;
const WORLDBOOK_CHUNK_CHARS = 2500;
const MAX_STORY_MESSAGES = 500;
const MAX_WORLDBOOK_ENTRIES = 300;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function normalizeCardRefine(value: unknown): CardRefineMeta | undefined {
  const raw = asRecord(value);
  if (!raw) return undefined;
  const lastRefinedAt = num(raw.lastRefinedAt, 0);
  if (!lastRefinedAt) return undefined;
  return {
    lastRefinedAt,
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : undefined,
    messageCount: Math.max(0, num(raw.messageCount, 0)),
    lastMessageId: typeof raw.lastMessageId === 'string' ? raw.lastMessageId : undefined,
    manualEditAt: num(raw.manualEditAt, 0) || undefined,
    manualBase: asRecord(raw.manualBase)
      ? (Object.fromEntries(
          Object.entries(asRecord(raw.manualBase) as Record<string, unknown>).filter(
            ([k, v]) =>
              ['tagline', 'personality', 'speakingStyle', 'scenario', 'appearance', 'relationships'].includes(k) &&
              typeof v === 'string'
          )
        ) as CardRefineMeta['manualBase'])
      : undefined,
    source:
      raw.source === 'manual' ||
      raw.source === 'auto-idle' ||
      raw.source === 'auto-story'
        ? raw.source
        : undefined,
  };
}

const EMOTION_KEYS = ['neutral', 'happy', 'sad', 'angry', 'shy', 'surprised'] as const;

function isSafeMediaUrl(value: string): boolean {
  return /^(?:https?:\/\/|data:image\/|data:audio\/|blob:)/i.test(value.trim());
}

function normalizeEmotionAvatars(value: unknown): Character['emotionAvatars'] | undefined {
  const raw = asRecord(value);
  if (!raw) return undefined;
  const out: NonNullable<Character['emotionAvatars']> = {};
  for (const key of EMOTION_KEYS) {
    const v = str(raw[key]).trim();
    if (v) out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeStageModel(value: unknown): Character['stageModel'] | undefined {
  const raw = asRecord(value);
  if (!raw) return undefined;
  const type = str(raw.type);
  if (type !== 'none' && type !== 'sprite' && type !== 'vrm' && type !== 'live2d' && type !== 'rig') {
    return undefined;
  }
  // local 是原机器上的绝对路径，换设备后必然失效，不带过来；只保留可移植的 modelUrl
  const modelUrl = str(raw.modelUrl).trim();
  return {
    type,
    ...(modelUrl && isSafeMediaUrl(modelUrl) ? { modelUrl } : {}),
  };
}

function normalizeCharacter(raw: Record<string, unknown>): Character | null {
  const name = str(raw.name).trim();
  if (!name) return null;
  const alternateGreetings = strArray(raw.alternateGreetings).filter((g) => g.trim());
  const tags = strArray(raw.tags).filter((t) => t.trim());
  const tavernExtensions = asRecord(raw.tavernExtensions);
  const emotionAvatars = normalizeEmotionAvatars(raw.emotionAvatars);
  const stageModel = normalizeStageModel(raw.stageModel);
  const bgmUrl = str(raw.bgmUrl).trim();
  const relationships = str(raw.relationships);
  const initialMood = str(raw.initialMood).trim();
  const creatorNotes = str(raw.creatorNotes);
  const initialAffection =
    typeof raw.initialAffection === 'number' && Number.isFinite(raw.initialAffection)
      ? Math.max(0, Math.min(100, raw.initialAffection))
      : undefined;
  return {
    ...(relationships ? { relationships } : {}),
    ...(initialAffection !== undefined ? { initialAffection } : {}),
    ...(initialMood ? { initialMood } : {}),
    ...(alternateGreetings.length ? { alternateGreetings } : {}),
    ...(tags.length ? { tags } : {}),
    ...(creatorNotes ? { creatorNotes } : {}),
    ...(tavernExtensions ? { tavernExtensions } : {}),
    ...(emotionAvatars ? { emotionAvatars } : {}),
    ...(stageModel ? { stageModel } : {}),
    ...(bgmUrl && isSafeMediaUrl(bgmUrl) ? { bgmUrl } : {}),
    ...(typeof raw.innerThought === 'boolean' ? { innerThought: raw.innerThought } : {}),
    id: makeId('char'),
    name,
    avatar: str(raw.avatar, '🌟') || '🌟',
    tagline: str(raw.tagline),
    personality: str(raw.personality),
    scenario: str(raw.scenario),
    speakingStyle: str(raw.speakingStyle),
    firstMessage: str(raw.firstMessage),
    exampleDialogue: str(raw.exampleDialogue),
    appearance: str(raw.appearance) || undefined,
    voice: str(raw.voice) || undefined,
    systemPrompt: str(raw.systemPrompt) || undefined,
    authorNote: str(raw.authorNote) || undefined,
    // voiceProfile 带角色卡指纹，导入后一定会失效，交给朗读时重新推断
    worldbookId: undefined,
    createdAt: num(raw.createdAt, Date.now()),
    origin: raw.origin === 'story' ? 'story' : 'manual',
    lastSeenAt: num(raw.lastSeenAt, 0) || undefined,
    cardRefine: normalizeCardRefine(raw.cardRefine),
  };
}

function normalizeEntry(raw: unknown): WorldbookEntry | null {
  const entry = asRecord(raw);
  if (!entry) return null;
  const title = str(entry.title).trim();
  if (!title) return null;
  return {
    id: makeId('wbe'),
    title,
    keywords: strArray(entry.keywords),
    alwaysActive: entry.alwaysActive === true,
    content: str(entry.content),
    enabled: entry.enabled !== false,
    ...(entry.useRegex === true ? { useRegex: true } : {}),
    order: num(entry.order, 100),
    ...(num(entry.scanDepth, 0) > 0 ? { scanDepth: num(entry.scanDepth, 0) } : {}),
    probability: Math.max(0, Math.min(100, num(entry.probability, 100))),
    ...(entry.recursive === true ? { recursive: true } : {}),
  };
}

function normalizeWorldbook(raw: Record<string, unknown>): Worldbook | null {
  const name = str(raw.name).trim();
  if (!name) return null;
  const entries = Array.isArray(raw.entries)
    ? raw.entries.map(normalizeEntry).filter((e): e is WorldbookEntry => !!e)
    : [];
  return {
    id: makeId('wb'),
    name,
    description: str(raw.description),
    globalLore: str(raw.globalLore),
    entries,
  };
}

function normalizeMessage(raw: unknown, index: number): ChatMessage | null {
  const msg = asRecord(raw);
  if (!msg) return null;
  const content = str(msg.content);
  if (!content.trim()) return null;
  const role = msg.role === 'assistant' || msg.role === 'system' ? msg.role : 'user';
  const result: ChatMessage = {
    id: makeId('msg'),
    role,
    content,
    timestamp: num(msg.timestamp, Date.now() + index),
  };
  if (msg.kind === 'directive') result.kind = 'directive';
  if (typeof msg.personaName === 'string') result.personaName = msg.personaName;
  if (typeof msg.speakerName === 'string') result.speakerName = msg.speakerName;
  if (role === 'assistant') {
    result.swipes = [content];
    result.swipeIndex = 0;
  }
  return result;
}

function normalizeStory(
  raw: Record<string, unknown>,
  filename: string,
  lookup?: {
    characters?: { id: string; name: string }[];
    worldbooks?: { id: string; name: string }[];
    personas?: { id: string; name: string }[];
    summariesBySessionId?: Map<string, SessionSummary[]>;
  }
): StoryDraft | null {
  if (!Array.isArray(raw.messages)) return null;
  const messages = raw.messages
    .map(normalizeMessage)
    .filter((m): m is ChatMessage => !!m);
  if (messages.length === 0) return null;
  const sessionId = str(raw.id);
  const characterId = str(raw.characterId);
  const worldbookId = str(raw.worldbookId);
  const personaId = str(raw.personaId);
  const castIds = strArray(raw.castIds);
  const sourceCastNames = castIds
    .map((cid) => lookup?.characters?.find((c) => c.id === cid)?.name)
    .filter((n): n is string => !!n);

  let variables: Record<string, string | number> | undefined;
  const rawVars = asRecord(raw.variables);
  if (rawVars) {
    const cleanVars: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(rawVars)) {
      if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) {
        cleanVars[k] = v;
      }
    }
    if (Object.keys(cleanVars).length > 0) variables = cleanVars;
  }

  const inlineSummaries = Array.isArray(raw.summaries)
    ? raw.summaries
        .map((s) => normalizeSummary(s as Partial<SessionSummary>))
        .filter((s): s is SessionSummary => !!s)
    : [];
  const linkedSummaries =
    sessionId && lookup?.summariesBySessionId?.get(sessionId)
      ? lookup.summariesBySessionId.get(sessionId)!
      : [];
  const mergedSummaries = inlineSummaries.length > 0 ? inlineSummaries : linkedSummaries;

  return {
    title: str(raw.title).trim() || filename || '导入剧情',
    messages,
    sourceCharacterName: lookup?.characters?.find((c) => c.id === characterId)?.name,
    sourceWorldbookName: lookup?.worldbooks?.find((w) => w.id === worldbookId)?.name,
    ...(sourceCastNames.length > 0 ? { sourceCastNames } : {}),
    ...(personaId
      ? { sourcePersonaName: lookup?.personas?.find((p) => p.id === personaId)?.name }
      : {}),
    ...(raw.sceneMode === 'multi' || raw.sceneMode === 'solo'
      ? { sceneMode: raw.sceneMode }
      : {}),
    ...(typeof raw.trackAffection === 'boolean' ? { trackAffection: raw.trackAffection } : {}),
    // 时间线字段只按「有限数字 / 30 字以内的非空标签」保留，旧存档缺省不受影响
    ...(typeof raw.timelineOrder === 'number' && Number.isFinite(raw.timelineOrder)
      ? { timelineOrder: raw.timelineOrder }
      : {}),
    ...(() => {
      const era = typeof raw.timelineEra === 'string' ? raw.timelineEra.trim() : '';
      if (!era) return {};
      const chars = Array.from(era);
      return { timelineEra: chars.slice(0, TIMELINE_ERA_MAX_CHARS).join('') };
    })(),
    ...(variables ? { variables } : {}),
    ...(raw.plot ? { plot: normalizePlotPlan(raw.plot as Partial<PlotPlan>) } : {}),
    ...(mergedSummaries.length > 0 ? { summaries: mergedSummaries } : {}),
    ...(() => {
      // 世界账本里的离队待办随包带走；characterId 可能是旧 id，导入时按名字重绑
      const ws = asRecord(raw.worldState);
      if (!ws || !Array.isArray(ws.pendingTasks)) return {};
      const tasks: PendingWorldTask[] = [];
      for (const [index, item] of ws.pendingTasks.entries()) {
        const rec = asRecord(item);
        if (!rec) continue;
        const characterName = str(rec.characterName).trim();
        const task = str(rec.task).trim();
        if (!characterName || !task) continue;
        const id = str(rec.id).trim();
        const characterId = str(rec.characterId).trim();
        const dueHint = str(rec.dueHint).trim();
        tasks.push({
          id: id || `pt-import-${index}`,
          ...(characterId ? { characterId } : {}),
          characterName,
          task,
          ...(dueHint ? { dueHint } : {}),
        });
      }
      return tasks.length > 0 ? { pendingTasks: tasks } : {};
    })(),
  };
}

/** 将超长纯文本按段落（或单行硬切）拆成可控长度的片段，避免单条消息/条目过大卡死渲染 */
function splitLongText(text: string, maxChars: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];

  const chunks: string[] = [];
  const paragraphs = trimmed.split(/\n{2,}/);
  let current = '';

  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };

  const pushHardSplit = (block: string) => {
    let offset = 0;
    while (offset < block.length) {
      let end = Math.min(offset + maxChars, block.length);
      if (end < block.length) {
        // 尽量在换行、句号或空格处断开
        const slice = block.slice(offset, end);
        const breakAt = Math.max(
          slice.lastIndexOf('\n'),
          slice.lastIndexOf('。'),
          slice.lastIndexOf('！'),
          slice.lastIndexOf('？'),
          slice.lastIndexOf('. '),
          slice.lastIndexOf(' ')
        );
        if (breakAt > maxChars * 0.4) {
          end = offset + breakAt + 1;
        }
      }
      const part = block.slice(offset, end).trim();
      if (part) chunks.push(part);
      offset = end;
    }
  };

  for (const para of paragraphs) {
    const clean = para.trim();
    if (!clean) continue;
    if (clean.length > maxChars) {
      flush();
      // 若单段内有单换行，先按单行拼装，再对超长单行硬切
      const lines = clean.split('\n');
      for (const line of lines) {
        const lineClean = line.trim();
        if (!lineClean) continue;
        if (lineClean.length > maxChars) {
          flush();
          pushHardSplit(lineClean);
        } else if (current.length + lineClean.length + 1 > maxChars) {
          flush();
          current = lineClean;
        } else {
          current = current ? `${current}\n${lineClean}` : lineClean;
        }
      }
      flush();
      continue;
    }
    if (current.length + clean.length + 2 > maxChars) {
      flush();
      current = clean;
    } else {
      current = current ? `${current}\n\n${clean}` : clean;
    }
  }
  flush();
  return chunks;
}

/** 解析本应用导出的 Markdown：# 标题 / - 角色：xxx / **说话人** + 正文 */
function markdownToStory(text: string, filename: string, warnings?: string[]): StoryDraft {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  let title = filename || '导入剧情';
  let sourceCharacterName: string | undefined;

  for (const line of lines.slice(0, 20)) {
    const heading = line.match(/^#\s+(.+?)\s*$/);
    if (heading) {
      title = heading[1];
      break;
    }
  }
  for (const line of lines.slice(0, 20)) {
    const metadata = line.match(/^-\s*角色[：:]\s*(.+?)\s*$/);
    if (metadata) {
      sourceCharacterName = metadata[1].replace(/（.*$|\(.*$/, '').trim();
      break;
    }
  }

  const blocks: { speaker: string; body: string[] }[] = [];
  let current: { speaker: string; body: string[] } | null = null;
  for (const line of lines) {
    const speaker = line.match(/^\*\*(.+?)\*\*\s*$/);
    if (speaker) {
      if (current) blocks.push(current);
      current = { speaker: speaker[1].trim(), body: [] };
      continue;
    }
    if (!current) continue;
    if (/^---+\s*$/.test(line)) continue;
    if (/^[-#]\s/.test(line)) continue; // 导出文件头部的元信息
    current.body.push(line);
  }
  if (current) blocks.push(current);

  const messages: ChatMessage[] = [];
  for (const block of blocks) {
    const content = block.body.join('\n').trim();
    if (!content) continue;
    const isMain = !!sourceCharacterName && block.speaker === sourceCharacterName;
    const parts = content.length > STORY_CHUNK_CHARS * 3 ? splitLongText(content, STORY_CHUNK_CHARS) : [content];
    for (const part of parts) {
      if (messages.length >= MAX_STORY_MESSAGES) break;
      const msg: ChatMessage = {
        id: makeId('msg'),
        role: isMain ? 'assistant' : 'user',
        content: part,
        timestamp: Date.now() + messages.length,
      };
      if (!isMain) msg.personaName = block.speaker;
      if (isMain) {
        msg.swipes = [part];
        msg.swipeIndex = 0;
      }
      messages.push(msg);
    }
    if (messages.length >= MAX_STORY_MESSAGES) {
      warnings?.push(`文档过长，已截取前 ${MAX_STORY_MESSAGES} 段导入`);
      break;
    }
  }

  // 纯文本小说 / 没写成 **名字** 的故事：作为旁白指令导入，超长文档自动分段
  if (messages.length === 0) {
    const body = lines
      .filter((line) => !/^#\s/.test(line) && !/^-\s/.test(line) && !/^---+\s*$/.test(line))
      .join('\n')
      .trim();
    if (body) {
      const parts = splitLongText(body, STORY_CHUNK_CHARS);
      const limited = parts.slice(0, MAX_STORY_MESSAGES);
      if (parts.length > MAX_STORY_MESSAGES) {
        warnings?.push(
          `长文档共 ${parts.length} 段，已截取前 ${MAX_STORY_MESSAGES} 段导入，建议拆分后分批导入`
        );
      } else if (limited.length > 1) {
        warnings?.push(`长文档已自动拆分为 ${limited.length} 段，方便阅读与上下文管理`);
      }
      const now = Date.now();
      for (let i = 0; i < limited.length; i += 1) {
        messages.push({
          id: makeId('msg'),
          role: 'user',
          kind: 'directive',
          content: limited[i],
          personaName: limited.length > 1 ? `导入旁白 (${i + 1}/${limited.length})` : '导入旁白',
          timestamp: now + i,
        });
      }
    }
  }

  return { title, messages, sourceCharacterName };
}

function collectRecords(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  if (!record) return [];
  // 整包备份或单存档整包：每个分类各取各的
  if (
    'characters' in record ||
    'worldbooks' in record ||
    'sessions' in record ||
    'session' in record ||
    'personas' in record
  ) {
    return [
      ...(Array.isArray(record.characters) ? record.characters : []),
      ...(Array.isArray(record.worldbooks) ? record.worldbooks : []),
      ...(Array.isArray(record.sessions) ? record.sessions : []),
      ...(asRecord(record.session) ? [record.session] : []),
    ];
  }
  return [value];
}

/**
 * 解析导入文件内容。文件格式不对时返回空结果 + warnings，不抛异常，
 * 让调用方统一展示「没识别到可导入的内容」。
 */
export function parseImportText(text: string, filename = ''): ParsedImport {
  const result: ParsedImport = { characters: [], worldbooks: [], stories: [], warnings: [] };
  const cleanText = text.replace(/^\uFEFF/, '');
  if (!cleanText || !cleanText.trim()) {
    result.warnings.push('文件是空的');
    return result;
  }
  if (cleanText.length > MAX_IMPORT_CHARS) {
    result.warnings.push('文件超过 10 MB，请先拆分后再导入');
    return result;
  }

  const cleanName = filename.replace(/\.(json|md|markdown|txt|starlorepack)$/i, '').trim();
  const trimmed = cleanText.trim();

  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    result.stories.push(markdownToStory(cleanText, cleanName, result.warnings));
    return result;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    result.warnings.push(`JSON 解析失败：${err instanceof Error ? err.message : '格式错误'}`);
    return result;
  }

  if (isStarlorePackPayload(parsed)) {
    const resolvedPack = parseStarlorePack(parsed);
    if (resolvedPack) {
      parsed = resolvedPack.pack;
      const { characters: _c, worldbooks: _w, mediaPool: _m, ...packMeta } = resolvedPack.pack;
      result.pack = packMeta;
      if (resolvedPack.deduplicatedMediaCount > 0) {
        result.warnings.push(
          `已从模组包「${resolvedPack.pack.name}」恢复并去重展开 ${resolvedPack.mediaRefsCount} 处媒体引用`
        );
      }
    }
  }

  const records = collectRecords(parsed);
  // 整包备份时先归一化角色/世界书，供存档里的 id 反查名字
  const root = asRecord(parsed);
  const backupCharacters = Array.isArray(root?.characters)
    ? root.characters.map(asRecord).filter((r): r is Record<string, unknown> => !!r)
    : [];
  const backupWorldbooks = Array.isArray(root?.worldbooks)
    ? root.worldbooks.map(asRecord).filter((r): r is Record<string, unknown> => !!r)
    : [];
  const backupPersonas = Array.isArray(root?.personas)
    ? root.personas.map(asRecord).filter((r): r is Record<string, unknown> => !!r)
    : [];
  const summariesBySessionId = new Map<string, SessionSummary[]>();
  if (Array.isArray(root?.summaries)) {
    for (const s of root.summaries) {
      const rec = asRecord(s);
      if (!rec) continue;
      const norm = normalizeSummary(rec as Partial<SessionSummary>);
      if (norm && norm.sessionId) {
        const list = summariesBySessionId.get(norm.sessionId) ?? [];
        list.push(norm);
        summariesBySessionId.set(norm.sessionId, list);
      }
    }
  }
  if (backupPersonas.length > 0) {
    result.personas = backupPersonas
      .map((p): UserPersona | null => {
        const name = str(p.name).trim();
        if (!name) return null;
        return {
          id: makeId('persona'),
          name,
          avatar: str(p.avatar, '🧭') || '🧭',
          description: str(p.description),
          aiNotes: str(p.aiNotes).trim() || undefined,
        };
      })
      .filter((p): p is UserPersona => !!p);
  }
  const lookup = {
    characters: backupCharacters
      .map((r) => ({ id: str(r.id), name: str(r.name) }))
      .filter((c) => c.id && c.name),
    worldbooks: backupWorldbooks
      .map((r) => ({ id: str(r.id), name: str(r.name) }))
      .filter((w) => w.id && w.name),
    personas: backupPersonas
      .map((r) => ({ id: str(r.id), name: str(r.name) }))
      .filter((p) => p.id && p.name),
    summariesBySessionId,
  };

  for (const item of records) {
    const raw = asRecord(item);
    if (!raw) {
      result.warnings.push('跳过了一条不是对象的数据');
      continue;
    }
    if (Array.isArray(raw.messages)) {
      const story = normalizeStory(raw, cleanName, lookup);
      if (story) result.stories.push(story);
      else result.warnings.push(`剧情「${str(raw.title, '未命名')}」没有可用消息，已跳过`);
      continue;
    }
    // 酒馆角色卡（V1 平铺 / V2、V3 的 { spec, data }）：字段名和本应用不一样，单独映射
    const tavern = parseTavernCardJson(raw);
    if (tavern) {
      result.characters.push(...tavern.characters);
      result.warnings.push(...tavern.warnings);
      continue;
    }
    if (Array.isArray(raw.entries) && str(raw.name).trim()) {
      const worldbook = normalizeWorldbook(raw);
      if (worldbook) result.worldbooks.push(worldbook);
      continue;
    }
    // 兼容 SillyTavern 独立导出的 Lorebook JSON（entries 常为对象映射且顶层可无 name）
    if (raw.entries && (Array.isArray(raw.entries) || asRecord(raw.entries))) {
      const stBook = characterBookToWorldbook(raw, cleanName || '导入世界书');
      if (stBook) {
        result.worldbooks.push({
          ...stBook,
          id: makeId('wb'),
          name: str(raw.name).trim() || cleanName || stBook.name,
          entries: stBook.entries.map((e) => ({ ...e, id: makeId('wbe') })),
        });
        continue;
      }
    }
    if (str(raw.name).trim()) {
      const character = normalizeCharacter(raw);
      if (character) result.characters.push(character);
      continue;
    }
    result.warnings.push('有一条数据缺少名字或消息，已跳过');
  }
  return result;
}

/** 读取导入文件：限制体积，避免再被超大文件拖垮内存 */
export async function readImportFile(file: File, maxBytes = MAX_IMPORT_CHARS): Promise<string> {
  if (file.size > maxBytes) {
    const limitMb = Math.round(maxBytes / (1024 * 1024));
    throw new Error(`文件超过 ${limitMb} MB，请先拆分后再导入`);
  }
  return file.text();
}

function extractKeywordsFromTitle(title: string): string[] {
  const cleaned = title
    .replace(/^[第\d一二三四五六七八九十百千万]+[章节回卷篇幕部]\s*[：:.\-—]?\s*/, '')
    .trim();
  const parts = (cleaned || title)
    .split(/[：:·、/|｜\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  return [...new Set(parts)].slice(0, 5);
}

/**
 * 将世界书 JSON 或 Markdown / 纯文本设定集解析为世界书：
 * - JSON 走 parseImportText（支持本应用格式、ST Lorebook、整包备份）
 * - Markdown / TXT 按标题或段落自动切分为词条，超长文本自动分段并限制最大词条数
 */
export function parseWorldbookFromDocument(
  text: string,
  filename = ''
): { worldbooks: Worldbook[]; warnings: string[] } {
  const cleanText = text.replace(/^\uFEFF/, '');
  if (!cleanText || !cleanText.trim()) {
    return { worldbooks: [], warnings: ['文件是空的'] };
  }
  if (cleanText.length > MAX_IMPORT_CHARS) {
    return { worldbooks: [], warnings: ['文件超过 10 MB，请先拆分后再导入'] };
  }

  const trimmed = cleanText.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = parseImportText(cleanText, filename);
    return { worldbooks: parsed.worldbooks, warnings: parsed.warnings };
  }

  const warnings: string[] = [];
  const cleanName = filename.replace(/\.(json|md|markdown|txt)$/i, '').trim() || '导入世界观';
  const lines = cleanText.replace(/\r\n?/g, '\n').split('\n');

  const sections: { title: string; body: string[] }[] = [];
  let currentTitle = '';
  let currentBody: string[] = [];

  for (const line of lines) {
    const heading = line.match(/^#{1,4}\s+(.+?)\s*$/);
    if (heading) {
      if (currentBody.join('\n').trim()) {
        sections.push({ title: currentTitle || `${cleanName} · 概览`, body: currentBody });
      }
      currentTitle = heading[1].trim();
      currentBody = [];
      continue;
    }
    currentBody.push(line);
  }
  if (currentBody.join('\n').trim()) {
    sections.push({ title: currentTitle || `${cleanName} · 正文`, body: currentBody });
  }

  const entries: WorldbookEntry[] = [];
  let truncated = false;

  for (const sec of sections) {
    const rawContent = sec.body.join('\n').trim();
    if (!rawContent) continue;
    const chunks = splitLongText(rawContent, WORLDBOOK_CHUNK_CHARS);
    const keywords = extractKeywordsFromTitle(sec.title);
    for (let i = 0; i < chunks.length; i += 1) {
      if (entries.length >= MAX_WORLDBOOK_ENTRIES) {
        truncated = true;
        break;
      }
      const entryTitle = chunks.length > 1 ? `${sec.title} (${i + 1}/${chunks.length})` : sec.title;
      entries.push({
        id: makeId('wbe'),
        title: entryTitle,
        keywords: keywords.length > 0 ? keywords : [sec.title.slice(0, 16)],
        alwaysActive: entries.length === 0 && chunks[i].length <= 1200 && sections.length <= 1,
        content: chunks[i],
        enabled: true,
        order: 100 + entries.length,
        probability: 100,
      });
    }
    if (truncated) break;
  }

  if (truncated) {
    warnings.push(`文档较长，已截取前 ${MAX_WORLDBOOK_ENTRIES} 条词条，建议拆分后分批导入`);
  } else if (entries.length > 1) {
    warnings.push(`已从文档自动切分为 ${entries.length} 条世界书词条`);
  }

  if (entries.length === 0) {
    return { worldbooks: [], warnings: ['没有在文档里识别到有效内容'] };
  }

  return {
    worldbooks: [
      {
        id: makeId('wb'),
        name: cleanName,
        description: `从 ${filename || '文档'} 导入（${entries.length} 条词条）`,
        globalLore: '',
        entries,
      },
    ],
    warnings,
  };
}

/**
 * 统一文件入口：PNG 当成酒馆角色卡解析（读 chara / ccv3 文本块），
 * 其余按 JSON / Markdown / 纯文本走 parseImportText。
 *
 * 大文件（≥64KB）经 `parseImportTextAsync` 移交 Web Worker 解析，主线程不再因
 * 超大世界书 / 长剧情掉帧；小文件与 Node 环境自动回退同步实现，结果完全一致。
 * 这里用动态 import 取 workerBridge：`workerBridge` 需要 importAssets 的类型与
 * 同步实现兜底，静态互引会形成 importAssets ⇄ workerBridge ⇄ computeWorker 的循环依赖。
 */
export async function parseImportFile(file: File): Promise<ParsedImport> {
  if (file.size > MAX_IMPORT_CHARS) {
    throw new Error('文件超过 10 MB，请先拆分后再导入');
  }
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (isPngBytes(head)) {
    const parsed = await parsePngCard(file);
    return {
      characters: parsed.characters,
      worldbooks: [],
      stories: [],
      warnings: parsed.warnings,
    };
  }
  const { parseImportTextAsync } = await import('./workerBridge.ts');
  return parseImportTextAsync(await file.text(), file.name);
}

/** 从整包备份里只挑某一类，供各面板的「导入」按钮使用 */
export function pickImportCategory(parsed: ParsedImport, kind: 'character' | 'worldbook' | 'story') {
  if (kind === 'character') return parsed.characters;
  if (kind === 'worldbook') return parsed.worldbooks;
  return parsed.stories;
}

/** 给会话标题用：去掉文件名后缀和路径 */
export function importBaseName(filename: string): string {
  return filename.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim();
}

/**
 * 导出单个完整存档包（JSON）：
 * 打包当前剧情、主角与登场配角、关联世界书、用到的面具、长期摘要与 MVU 变量（不含 API Key）。
 * 接收方在「剧情存档与分支」里一次导入即可直接开玩，无需分步导入。
 */
export function exportSessionBundleJson(params: {
  session: ChatSession;
  characters: Character[];
  worldbooks: Worldbook[];
  personas: UserPersona[];
  summaries: SessionSummary[];
}): string {
  const { session, characters, worldbooks, personas, summaries } = params;
  const charIds = new Set<string>([session.characterId, ...(session.castIds ?? [])]);
  const relatedChars = characters.filter((c) => charIds.has(c.id));
  const mainChar = relatedChars.find((c) => c.id === session.characterId);

  const wbId = session.worldbookId ?? mainChar?.worldbookId;
  const relatedWorldbooks = wbId ? worldbooks.filter((w) => w.id === wbId) : [];

  const personaIds = new Set<string>([session.personaId]);
  for (const m of session.messages) {
    if (m.personaId) personaIds.add(m.personaId);
  }
  const relatedPersonas = personas.filter((p) => personaIds.has(p.id));
  const relatedSummaries = summaries.filter((s) => s.sessionId === session.id);

  return JSON.stringify(
    {
      format: 'starlore-session-bundle-v1',
      exportedAt: Date.now(),
      session,
      characters: relatedChars,
      worldbooks: relatedWorldbooks,
      personas: relatedPersonas,
      summaries: relatedSummaries,
    },
    null,
    2
  );
}
