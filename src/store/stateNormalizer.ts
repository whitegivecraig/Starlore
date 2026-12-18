import {
  DEFAULT_API_CONFIG,
  DEFAULT_MEDIA_CONFIG,
  PRESET_CHARACTERS,
  PRESET_PERSONAS,
  PRESET_WORLDBOOKS,
} from '../data/presets.ts';
import type {
  ApiConfig,
  Character,
  ChatSession,
  MediaConfig,
  SessionSummary,
  UserPersona,
} from '../types/index.ts';
import { ensureApiProfiles } from '../utils/apiProfiles.ts';
import { uid } from '../utils/id.ts';
import {
  DEFAULT_FIRST_TOKEN_TIMEOUT_SEC,
  DEFAULT_IDLE_TIMEOUT_SEC,
  normalizeStreamTimeoutSec,
} from '../utils/llmClient.ts';
import { replacePlaceholders } from '../utils/promptBuilder.ts';
import { normalizeSummary, resolveSummaryCharLimit } from '../utils/sessionMemory.ts';
import { normalizeSessionFacts } from '../utils/memory/factStore.ts';
import { normalizeWorldLedger } from '../utils/worldState.ts';
import { normalizeActionPrefs } from '../utils/messageActionBar.ts';
import type { PersistedState } from './useAppStore.ts';

export function numOrNow(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** 时期标签的最大字数：只用于展示与提示词标注，超长没有意义 */
const TIMELINE_ERA_MAX_CHARS = 30;

/** 按码点截断时期标签，避免把 emoji / 生僻字劈成半个 */
function clipTimelineEra(value: string): string {
  const chars = Array.from(value);
  return chars.length > TIMELINE_ERA_MAX_CHARS
    ? chars.slice(0, TIMELINE_ERA_MAX_CHARS).join('')
    : value;
}

/** 导入时避免和现有名字撞车：同名就加「（2）」「（3）」 */
export function uniqueImportedName(
  base: string,
  used: Set<string>
): { name: string; renamed: boolean } {
  const name = base.trim() || '未命名';
  if (!used.has(name)) {
    used.add(name);
    return { name, renamed: false };
  }
  let i = 2;
  while (used.has(`${name}（${i}）`)) i += 1;
  const finalName = `${name}（${i}）`;
  used.add(finalName);
  return { name: finalName, renamed: true };
}

export function mergeMediaConfig(raw?: Partial<MediaConfig> | null): MediaConfig {
  return {
    image: { ...DEFAULT_MEDIA_CONFIG.image, ...(raw?.image || {}) },
    voice: { ...DEFAULT_MEDIA_CONFIG.voice, ...(raw?.voice || {}) },
  };
}

export function buildInitialSession(
  character: Character,
  persona: UserPersona,
  worldbookId?: string,
  title?: string
): ChatSession {
  const firstMsgRaw = character.firstMessage || `*${character.name} 向你微笑致意。*`;
  const firstMsgContent = replacePlaceholders(firstMsgRaw, character.name, persona.name);
  return {
    id: uid('sess'),
    title: title || `${character.name} · 初遇`,
    characterId: character.id,
    personaId: persona.id,
    worldbookId: worldbookId ?? character.worldbookId,
    castIds: [],
    messages: [
      {
        id: uid('msg'),
        role: 'assistant',
        content: firstMsgContent,
        rawContent: firstMsgRaw,
        timestamp: Date.now(),
        swipes: [firstMsgContent],
        swipeIndex: 0,
      },
    ],
    updatedAt: Date.now(),
  };
}

const LEGACY_PRESET_IDS = new Set([
  'char-irene',
  'char-linxia',
  'wb-starport',
  'wb-frosttown',
  'persona-traveler',
  'persona-student',
]);

function mergeNewPresets<T extends { id: string }>(
  existing: T[] | undefined,
  presets: T[],
  seeded: Set<string>
): T[] {
  // 存档可能被外部工具改坏（例如把数组写成字符串/对象），这里必须先收敛成数组，
  // 否则 `existing.map` 会在启动时直接抛错，用户看到的是整页白屏。
  const current = Array.isArray(existing) ? existing.filter((item) => item && typeof item.id === 'string') : [];
  if (!current.length) {
    presets.forEach((p) => seeded.add(p.id));
    return presets;
  }
  const existingIds = new Set(current.map((item) => item.id));
  const additions: T[] = [];
  for (const preset of presets) {
    if (existingIds.has(preset.id)) {
      seeded.add(preset.id);
      continue;
    }
    if (!seeded.has(preset.id) && !LEGACY_PRESET_IDS.has(preset.id)) {
      additions.push(preset);
    }
    seeded.add(preset.id);
  }
  return additions.length > 0 ? [...current, ...additions] : current;
}

/**
 * 存档条目收敛：旧存档没有 worldState，外部工具也可能把它写成字符串/数组，
 * 这里统一归一成合法账本，避免读取剧情上下文时抛错。
 *
 * 时间线字段先解构剥离、再按合法性写回：timelineOrder 只收有限数字；
 * timelineEra 去空白并按 30 字截断。脏类型（字符串 / NaN / 纯空白）一律彻底清除，
 * 不会以原样残留到存档里。worldState.pendingTasks 由 normalizeWorldLedger 负责。
 */
function normalizeSessionRecord(session: ChatSession, maxSummaryTo = 0): ChatSession {
  if (!session || typeof session !== 'object') return session;
  const {
    timelineOrder: rawTimelineOrder, timelineEra: rawTimelineEra,
    memoryFacts: rawMemoryFacts, memoryWatermark: rawMemoryWatermark,
    factScanCursor: rawFactScanCursor,
    ...rest
  } = session;
  const timelineOrder =
    typeof rawTimelineOrder === 'number' && Number.isFinite(rawTimelineOrder)
      ? rawTimelineOrder
      : undefined;
  const eraRaw = typeof rawTimelineEra === 'string' ? rawTimelineEra.trim() : '';
  const timelineEra = eraRaw ? clipTimelineEra(eraRaw) : undefined;
  const facts = normalizeSessionFacts(rawMemoryFacts);
  const msgCount = Array.isArray(rest.messages) ? rest.messages.length : 0;
  const normalizeCursor = (raw: unknown): number | undefined =>
    typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= msgCount
      ? raw
      : undefined;
  let watermark = normalizeCursor(rawMemoryWatermark);
  let factScanCursor = normalizeCursor(rawFactScanCursor);

  // 一次性回填（v0.6.3 兼容）：旧版 guard 轨道会把 memoryWatermark 推过最大摘要 toIndex，
  // 导致中间未封存的段落被永久跳过。若尚未拆分 factScanCursor 且已有事实入账，把原水位迁给
  // factScanCursor，并把幕志封存水位回退到最大摘要 toIndex，让漏掉的段下次能补封存。
  if (facts.length > 0 && factScanCursor === undefined && watermark !== undefined && watermark > maxSummaryTo) {
    factScanCursor = watermark;
    watermark = maxSummaryTo > 0 ? maxSummaryTo : undefined;
  }

  return {
    ...rest,
    ...(timelineOrder !== undefined ? { timelineOrder } : {}),
    ...(timelineEra ? { timelineEra } : {}),
    ...(facts.length > 0 ? { memoryFacts: facts } : {}),
    ...(watermark !== undefined ? { memoryWatermark: watermark } : {}),
    ...(factScanCursor !== undefined ? { factScanCursor } : {}),
    worldState: normalizeWorldLedger(rest.worldState),
  };
}

export function normalizePersistedState(parsed: Partial<PersistedState>): PersistedState {
  const seeded = new Set(Array.isArray(parsed.seededPresetIds) ? parsed.seededPresetIds : []);
  const characters = mergeNewPresets(parsed.characters, PRESET_CHARACTERS, seeded);
  const worldbooks = mergeNewPresets(parsed.worldbooks, PRESET_WORLDBOOKS, seeded);
  const personas = mergeNewPresets(parsed.personas, PRESET_PERSONAS, seeded);
  const summaries = Array.isArray(parsed.summaries)
    ? parsed.summaries
        .map((s) => normalizeSummary(s))
        .filter((s): s is SessionSummary => !!s)
    : [];
  const maxSummaryToBySession = new Map<string, number>();
  for (const s of summaries) {
    maxSummaryToBySession.set(s.sessionId, Math.max(maxSummaryToBySession.get(s.sessionId) ?? 0, s.toIndex));
  }
  const sessions = (
    parsed.sessions?.length ? parsed.sessions : [buildInitialSession(characters[0], personas[0])]
  ).map((s) => normalizeSessionRecord(s, maxSummaryToBySession.get(s?.id) ?? 0));
  const activeSessionId =
    parsed.activeSessionId && sessions.some((s) => s.id === parsed.activeSessionId)
      ? parsed.activeSessionId
      : sessions[0].id;
  const apiConfig: ApiConfig = ensureApiProfiles({
    ...DEFAULT_API_CONFIG,
    ...(parsed.apiConfig || {}),
  });
  // 摘要字数上限收敛到合法区间：脏数据或旧版本缺省都回落到默认值
  apiConfig.summaryCharLimit = resolveSummaryCharLimit(apiConfig.summaryCharLimit);
  if (typeof apiConfig.autoFactGuard !== 'boolean') apiConfig.autoFactGuard = undefined;
  apiConfig.replyLengthChars =
    typeof apiConfig.replyLengthChars === 'number' &&
    Number.isFinite(apiConfig.replyLengthChars) &&
    apiConfig.replyLengthChars > 0
      ? Math.min(3000, Math.max(60, Math.round(apiConfig.replyLengthChars)))
      : undefined;
  // 流式等待上限：顶层与每个接口档位各自收敛（0 = 不限，负数/NaN 回默认）
  apiConfig.firstTokenTimeoutSec = normalizeStreamTimeoutSec(
    apiConfig.firstTokenTimeoutSec,
    DEFAULT_FIRST_TOKEN_TIMEOUT_SEC,
    3600
  );
  apiConfig.idleTimeoutSec = normalizeStreamTimeoutSec(
    apiConfig.idleTimeoutSec,
    DEFAULT_IDLE_TIMEOUT_SEC,
    1800
  );
  if (apiConfig.profiles?.length) {
    apiConfig.profiles = apiConfig.profiles.map((p) => ({
      ...p,
      config: {
        ...p.config,
        firstTokenTimeoutSec: normalizeStreamTimeoutSec(
          p.config.firstTokenTimeoutSec,
          DEFAULT_FIRST_TOKEN_TIMEOUT_SEC,
          3600
        ),
        idleTimeoutSec: normalizeStreamTimeoutSec(
          p.config.idleTimeoutSec,
          DEFAULT_IDLE_TIMEOUT_SEC,
          1800
        ),
      },
    }));
  }
  // 旧版默认值是 OpenAI 且用户从没填过 key，说明没真正配置过：
  // 跟随新版默认值切到本地服务（LM Studio），免得用户以为还是演示模式
  if (
    !apiConfig.apiKey.trim() &&
    apiConfig.baseUrl.includes('api.openai.com') &&
    apiConfig.model === 'gpt-4o-mini'
  ) {
    apiConfig.baseUrl = DEFAULT_API_CONFIG.baseUrl;
    apiConfig.model = DEFAULT_API_CONFIG.model;
  }
  return {
    characters,
    worldbooks,
    personas,
    sessions,
    summaries,
    activeSessionId,
    apiConfig,
    mediaConfig: mergeMediaConfig(parsed.mediaConfig),
    balance: parsed.balance ?? null,
    textRules: Array.isArray(parsed.textRules) ? parsed.textRules : [],
    // 消息操作条的显隐与排序：旧存档没有这个字段时回落到默认顺序
    actionBarPrefs: normalizeActionPrefs(parsed.actionBarPrefs),
    extensions: Array.isArray(parsed.extensions) ? parsed.extensions : [],
    seededPresetIds: Array.from(seeded),
  };
}

export function parsePersistedState(raw: string | null): PersistedState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizePersistedState(parsed);
  } catch {
    return null;
  }
}
