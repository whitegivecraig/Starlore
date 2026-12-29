/**
 * 提示词构建管线：阶段契约、共享上下文、区块标签、调度器与世界状态段落助手。
 *
 * 把可复用类型、调度器与辅助函数从 promptBuilder.ts 拆出，使两边都远低于 500 行上限，
 * 并允许测试或新玩法通过 PromptStage / runPromptStages 独立编排阶段。
 */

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
import { resolveWorldbookBudget, resolveWorldbookTokenBudget } from './contextBudget.ts';
import type { VariableMap } from './macroEngine.ts';
import type { EverMemoryStats } from './memory/memoryPrompt.ts';
import type { BuiltinPromptKey, PromptBlock } from './promptPreset.ts';
import type { RagSnippet } from './ragMemory.ts';
import { normalizeWorldLedger } from './worldState.ts';
import { EXT_CTX_PREFIX } from './varDiff.ts';

/** 场景模式：multi 多人同场 / solo 单线隔离 */
export type SceneMode = 'multi' | 'solo';

/** 这一条回复由谁发：主角、用户的某个面具，或剧情里登场的配角 */
export interface Responder {
  kind: 'main' | 'persona' | 'cast' | 'auto';
  id: string;
  name: string;
  description?: string;
  candidates?: string[];
}

export interface BuiltPromptResult {
  messages: OpenAIMessage[];
  matchedEntries: string[];
  isolatedCount: number;
  foggedCount: number;
  speakerNames: string[];
  sceneMode: SceneMode;
  omittedCount: number;
  estimatedChars: number;
  estimatedTokens: number;
  budgetMode: 'chars' | 'tokens';
  breakdown: ContextBreakdown;
}

export interface PromptSectionStat {
  key: string;
  label: string;
  chars: number;
  tokens: number;
  atDepth?: boolean;
}

export interface ContextBreakdown {
  sections: PromptSectionStat[];
  history: {
    chars: number;
    tokens: number;
    kept: number;
    omitted: number;
    fogged: number;
    limit: number;
  };
  worldbook: {
    used: number;
    budget: number;
    matched: number;
    droppedTitles: string[];
  };
  rag: { configured: boolean; enabled: boolean; hits: number };
  total: { chars: number; tokens: number };
  memoryStats?: EverMemoryStats;
}

export interface BuildPromptParams {
  character: Character;
  persona: UserPersona;
  worldbook?: Worldbook;
  history: ChatMessage[];
  apiConfig: ApiConfig;
  sceneMode?: SceneMode;
  cast?: Character[];
  allowNewCast?: boolean;
  allPersonaNames?: string[];
  responder?: Responder;
  plot?: PlotPlan;
  localMemory?: string;
  worldMemory?: string;
  variables?: VariableMap;
  precomputedRagHits?: RagSnippet[];
  trackAffection?: boolean;
  targetCharacterId?: string;
  worldState?: WorldLedger;
  memoryStats?: EverMemoryStats;
}

export const SECTION_LABELS: Record<BuiltinPromptKey, string> = {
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

/** 提示词管线阶段：order 小者先执行，同序保持注册顺序 */
export interface PromptStage<C = PromptPipelineContext> {
  id: string;
  order?: number;
  run: (ctx: C) => void;
}

export function runPromptStages<C>(stages: readonly PromptStage<C>[], ctx: C): void {
  const ordered = stages
    .map((stage, index) => ({ stage, index }))
    .sort((a, b) => (a.stage.order ?? 0) - (b.stage.order ?? 0) || a.index - b.index);
  for (const { stage } of ordered) stage.run(ctx);
}

/** 管线共享可变上下文：各阶段按序填充 */
export interface PromptPipelineContext {
  params: BuildPromptParams;
  cast: Character[];
  allowNewCast: boolean;
  mode: SceneMode;
  responder: Responder;
  charName: string;
  userName: string;
  useTokenBudget: boolean;
  wbBudget: number;
  wbUsed: number;
  worldState?: WorldLedger;
  mutableVars: VariableMap;
  rp: (s: string) => string;
  validMessages: ChatMessage[];
  foggedCount: number;
  speakerNames: string[];
  isolatedCount: number;
  multiSpeaker: boolean;
  turns: ChatMessage[];
  historyMessages: OpenAIMessage[];
  omittedHistory: OpenAIMessage[];
  trimmedHistory: OpenAIMessage[];
  finalHistory: OpenAIMessage[];
  omittedCount: number;
  worldLoreSection: string;
  worldEntriesSection: string;
  matchedEntries: string[];
  droppedEntryTitles: string[];
  worldbookMatchedCount: number;
  budgetedEntriesForStats: Worldbook['entries'];
  sections: Record<BuiltinPromptKey, string[]>;
  presetBlocks: PromptBlock[];
  ragHitCount: number;
  ragEnabled: boolean;
  messages: OpenAIMessage[];
  estimatedChars: number;
  estimatedTokens: number;
  breakdown: ContextBreakdown;
}

export function resolveOpeningName(
  history: ChatMessage[],
  currentName: string,
  mode: SceneMode
): string {
  if (mode !== 'multi') return currentName;
  const firstUser = history.find((m) => m.role === 'user' && m.personaName);
  return firstUser?.personaName || currentName;
}

const WORLD_STATE_MAX_CHARS = 300;
const WORLD_STATE_MAX_STANCES = 5;
const PENDING_TASKS_MAX_CHARS = 320;

/** 待办段落安全截断：只裁中间任务行，保留标题与末尾返程引导句 */
export function clipPendingTasksBlock(block: string): string {
  if (block.length <= PENDING_TASKS_MAX_CHARS) return block;
  const lines = block.split('\n');
  const header = lines[0];
  const guide = lines[lines.length - 1];
  const taskBudget = Math.max(40, PENDING_TASKS_MAX_CHARS - header.length - guide.length - 2);
  let used = 0;
  const kept: string[] = [];
  for (const line of lines.slice(1, -1)) {
    if (used + line.length + 1 > taskBudget) break;
    kept.push(line);
    used += line.length + 1;
  }
  return [header, ...kept, guide].join('\n');
}

function buildStanceLine(params: {
  ledger?: WorldLedger;
  nameOf: (id: string) => string;
  focusCharacterIds: readonly string[];
  budgetChars: number;
}): string {
  const stances = params.ledger?.stances;
  if (!stances || typeof stances !== 'object') return '';
  const focusSet = new Set(params.focusCharacterIds.map((id) => id.trim()).filter(Boolean));
  const entries = Object.entries(stances).filter(([id, stance]) => {
    if (typeof stance !== 'string' || !id.trim() || !stance.trim()) return false;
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

export function buildWorldStateSection(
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
    Array.isArray(items) && items.length > 0
      ? [`${owner === 'player' ? '玩家' : nameOf(owner)}(${items.join('、')})`]
      : []
  );
  if (inventory.length > 0) lines.push(`持有物品：${inventory.join('、')}`.slice(0, 120));
  const flags = Object.entries(ledger.flags ?? {})
    .filter(([k, v]) => k.trim() && (typeof v === 'string' ? v.trim() : true))
    .slice(-8)
    .map(([k, v]) => `${k.trim()}=${String(v).slice(0, 24)}`);
  if (flags.length > 0) {
    const s = `世界标记：${flags.join('，')}`;
    lines.push(s.length > 120 ? `${s.slice(0, 119)}…` : s);
  }
  const header = '【当前世界状态｜结构化事实，叙述需保持一致】';
  const usedChars = header.length + 1 + lines.join('\n').length;
  const stanceLine = buildStanceLine({
    ledger,
    nameOf,
    focusCharacterIds,
    budgetChars: WORLD_STATE_MAX_CHARS - usedChars - 1,
  });
  if (stanceLine) lines.push(stanceLine);
  if (lines.length === 0) return '';
  const text = `${header}\n${lines.join('\n')}`;
  return text.length > WORLD_STATE_MAX_CHARS ? `${text.slice(0, WORLD_STATE_MAX_CHARS - 1)}…` : text;
}

const EXT_CTX_MAX_ITEMS = 6;
const EXT_CTX_MAX_VALUE_CHARS = 120;
const EXT_CTX_MAX_TOTAL_CHARS = 480;

/**
 * 扩展面板轻量状态回传：把 `ext_ctx:<模块名>` 变量收敛为受控预算摘要注入主上下文，
 * 让侧栏 0 Token 本地操作（整理行囊、切换状态等）下一轮自动对 AI 可见，且不撑爆预算。
 */
export function buildExtContextSection(variables: VariableMap | undefined): string {
  if (!variables) return '';
  const lines: string[] = [];
  let used = 0;
  for (const [key, raw] of Object.entries(variables)) {
    if (!key.startsWith(EXT_CTX_PREFIX)) continue;
    const label = key.slice(EXT_CTX_PREFIX.length).trim();
    const val = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!label || !val) continue;
    const clipped = val.length > EXT_CTX_MAX_VALUE_CHARS ? `${val.slice(0, EXT_CTX_MAX_VALUE_CHARS)}…` : val;
    const line = `- ${label}：${clipped}`;
    if (used + line.length + 1 > EXT_CTX_MAX_TOTAL_CHARS) break;
    lines.push(line);
    used += line.length + 1;
    if (lines.length >= EXT_CTX_MAX_ITEMS) break;
  }
  if (lines.length === 0) return '';
  return `【扩展面板同步状态｜来自侧栏面板的最新状态，供参考，勿复述此格式】\n${lines.join('\n')}`;
}

export function createPromptPipelineContext(params: BuildPromptParams): PromptPipelineContext {
  const { character, persona, apiConfig } = params;
  const useTokenBudget = apiConfig.experimentalTokenBudget === true;
  return {
    params,
    cast: params.cast ?? [],
    allowNewCast: params.allowNewCast !== false,
    mode: params.sceneMode ?? 'multi',
    responder: params.responder ?? { kind: 'main', id: character.id, name: character.name },
    charName: character.name,
    userName: persona.name,
    useTokenBudget,
    wbBudget: useTokenBudget
      ? resolveWorldbookTokenBudget(apiConfig.worldbookTokenBudget)
      : resolveWorldbookBudget(apiConfig.worldbookBudget),
    wbUsed: 0,
    worldState: params.worldState ? normalizeWorldLedger(params.worldState) : undefined,
    mutableVars: { ...(params.variables ?? {}) },
    rp: (s) => s,
    validMessages: [],
    foggedCount: 0,
    speakerNames: [],
    isolatedCount: 0,
    multiSpeaker: false,
    turns: [],
    historyMessages: [],
    omittedHistory: [],
    trimmedHistory: [],
    finalHistory: [],
    omittedCount: 0,
    worldLoreSection: '',
    worldEntriesSection: '',
    matchedEntries: [],
    droppedEntryTitles: [],
    worldbookMatchedCount: 0,
    budgetedEntriesForStats: [],
    sections: {
      system_directive: [],
      char_system_prompt: [],
      language_guard: [],
      memory: [],
      plot: [],
      char_profile: [],
      world_lore: [],
      world_entries: [],
      cast: [],
      persona: [],
      scene_rules: [],
      chat_history: [],
    },
    presetBlocks: [],
    ragHitCount: 0,
    ragEnabled: false,
    messages: [],
    estimatedChars: 0,
    estimatedTokens: 0,
    breakdown: {
      sections: [],
      history: { chars: 0, tokens: 0, kept: 0, omitted: 0, fogged: 0, limit: 0 },
      worldbook: { used: 0, budget: 0, matched: 0, droppedTitles: [] },
      rag: { configured: apiConfig.enableRag !== false, enabled: false, hits: 0 },
      total: { chars: 0, tokens: 0 },
      memoryStats: params.memoryStats,
    },
  };
}
