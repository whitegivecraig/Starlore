import type { ChatMessage, PendingWorldTask, WorldLedger } from '../types/index.ts';

export type { PendingWorldTask };

/**
 * 结构化世界状态（WorldLedger）与信息隔离（战争迷雾）的纯逻辑层。
 *
 * - 只做数据收敛与筛选，不读写存档、不依赖浏览器 API，便于单测与同步包复用。
 * - 所有函数都不修改入参，脏数据一律收敛为合法结构而不是抛错。
 */

/** 原型污染相关的键：来自外部存档 / 同步包时直接丢弃 */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** 世界标记上限：自动演化合并时超出则淘汰最老条目，防止流水账撑爆账本 */
export const MAX_WORLD_FLAGS = 12;
export const MAX_STANCE_CHARS = 40;
export const MAX_PENDING_TASKS = 6;
export const MAX_PENDING_NAME_CHARS = 24;
export const MAX_PENDING_TASK_CHARS = 40;
export const MAX_PENDING_DUE_CHARS = 24;
/** 带离队待办的账本别名（pendingTasks 已并入 WorldLedger，保留兼容旧引用） */
export type WorldLedgerWithTasks = WorldLedger;

/** 世界状态补丁：账本字段之外，额外支持离队待办与过期标记的增量指令（均可选） */
export type WorldStatePatch = Partial<WorldLedger> & {
  /** 本轮已过期或被替代的旧世界标记键名（从账本中移除） */
  flagsRemove?: string[];
  /** 本轮被派出去执行任务的角色（追加或覆盖同角色同名待办） */
  pendingTasksAdd?: PendingWorldTask[];
  /** 本轮已归来 / 任务完结的角色：按待办 id、角色 id 或角色名移除 */
  pendingTasksDone?: string[];
};

type FlagValue = string | number | boolean;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 文本字段收敛：非字符串或空串一律视为缺省 */
function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

/** 字符串数组收敛：去空白、去空值、去重，保持原顺序 */
function cleanStringList(value: unknown, allowNumber = false): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const text =
      typeof item === 'string'
        ? item.trim()
        : allowNumber && typeof item === 'number' && Number.isFinite(item)
          ? String(item)
          : '';
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function cleanFlagValue(value: unknown): FlagValue | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const text = value.trim();
    return text ? text : undefined;
  }
  return undefined;
}

function normalizeInventory(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!isPlainObject(raw)) return out;
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = rawKey.trim();
    if (!key || UNSAFE_KEYS.has(key)) continue;
    // 脏数据里物品栏可能被写成单个字符串，这里统一收敛成数组
    const items =
      typeof rawValue === 'string' ? cleanStringList([rawValue]) : cleanStringList(rawValue, true);
    if (items.length > 0) out[key] = items;
  }
  return out;
}

function normalizeFlags(raw: unknown): Record<string, FlagValue> {
  const out: Record<string, FlagValue> = {};
  if (!isPlainObject(raw)) return out;
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = rawKey.trim();
    if (!key || UNSAFE_KEYS.has(key)) continue;
    const value = cleanFlagValue(rawValue);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** 立场文本收敛：压平空白、去掉包裹引号、按码点限长；空白值视为「没有立场」 */
export function cleanStanceText(value: unknown, limit = MAX_STANCE_CHARS): string | undefined {
  if (typeof value !== 'string') return undefined;
  let text = value.replace(/\s+/g, ' ').trim();
  text = text.replace(/^["'“”‘’「」『』【】]+/, '').replace(/["'“”‘’「」『』【】]+$/, '').trim();
  if (!text) return undefined;
  // 纯标点 / 纯符号不携带任何意图，直接当作没有立场
  if (!/[\p{L}\p{N}]/u.test(text)) return undefined;
  const chars = Array.from(text);
  return chars.length > limit ? chars.slice(0, limit).join('') : text;
}

/** 按码点裁剪并去首尾空白；非字符串或纯空白返回空串 */
function clipByCodePoints(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > limit ? chars.slice(0, limit).join('') : text;
}

/** 待办身份键：characterId 优先，其次角色名；与任务内容一起决定去重 / 覆盖 */
function pendingTaskIdentity(task: PendingWorldTask): string {
  return `${task.characterId || task.characterName}|${task.task}`;
}

/**
 * 由角色与任务内容推出稳定 id（带前缀，避免与角色 id 混淆），
 * 同一待办跨轮次得到相同 id，pendingTasksDone 才能稳定命中。
 */
export function derivePendingTaskId(
  characterId: string | undefined,
  characterName: string,
  task: string
): string {
  return `pt:${characterId || characterName}:${task}`;
}

/** 单条待办清洗：非对象、空角色名 / 空任务直接丢弃，字段按码点限长 */
function normalizePendingTask(raw: unknown): PendingWorldTask | null {
  if (!isPlainObject(raw)) return null;
  const characterName = clipByCodePoints(raw.characterName, MAX_PENDING_NAME_CHARS);
  const task = clipByCodePoints(raw.task, MAX_PENDING_TASK_CHARS);
  if (!characterName || !task) return null;
  const characterId = typeof raw.characterId === 'string' ? raw.characterId.trim() : '';
  const dueHint = clipByCodePoints(raw.dueHint, MAX_PENDING_DUE_CHARS);
  const idRaw = typeof raw.id === 'string' ? raw.id.trim() : '';
  return {
    id: idRaw || derivePendingTaskId(characterId || undefined, characterName, task),
    ...(characterId ? { characterId } : {}),
    characterName,
    task,
    ...(dueHint ? { dueHint } : {}),
  };
}

/**
 * 待办列表收敛：过滤脏项、按「characterId || characterName + task」去重，
 * 最多保留 6 条；空数组不写入字段，保持空账本精简。
 */
function normalizePendingTasks(raw: unknown): PendingWorldTask[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: PendingWorldTask[] = [];
  for (const item of raw) {
    const task = normalizePendingTask(item);
    if (!task) continue;
    const key = pendingTaskIdentity(task);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(task);
    if (out.length >= MAX_PENDING_TASKS) break;
  }
  return out.length > 0 ? out : undefined;
}

/** 移除已完成 / 已归来的待办：按 id、角色 id 或角色名匹配（大小写不敏感） */
function removePendingTasks(
  list: readonly PendingWorldTask[],
  tokens: readonly string[]
): PendingWorldTask[] {
  const targets = new Set(tokens.map((token) => token.trim().toLowerCase()).filter(Boolean));
  if (targets.size === 0) return [...list];
  return list.filter((task) => {
    if (targets.has(task.id.trim().toLowerCase())) return false;
    if (task.characterId && targets.has(task.characterId.trim().toLowerCase())) return false;
    return !targets.has(task.characterName.trim().toLowerCase());
  });
}

/** 追加或覆盖同角色同名待办；超过上限时丢弃最早的条目 */
function addPendingTasks(
  list: readonly PendingWorldTask[],
  adds: readonly PendingWorldTask[]
): PendingWorldTask[] {
  const out = [...list];
  for (const add of adds) {
    const key = pendingTaskIdentity(add);
    const index = out.findIndex((task) => pendingTaskIdentity(task) === key);
    if (index >= 0) out[index] = add;
    else out.push(add);
    if (out.length > MAX_PENDING_TASKS) out.splice(0, out.length - MAX_PENDING_TASKS);
  }
  return out;
}

/**
 * 立场表收敛：过滤原型链键、空白键与空白值；非字符串值丢弃。
 * 空对象不写入账本，保持存档精简。
 */
function normalizeStances(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(raw)) return out;
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = rawKey.trim();
    if (!key || UNSAFE_KEYS.has(key)) continue;
    const stance = cleanStanceText(rawValue);
    if (stance) out[key] = stance;
  }
  return out;
}

/**
 * 把任意来源的世界状态收敛成合法的 WorldLedger。
 * 缺省字段不会出现（保持对象精简），因此 `normalizeWorldLedger(undefined)` 返回 `{}`。
 */
export function normalizeWorldLedger(raw: unknown): WorldLedgerWithTasks {
  const source = isPlainObject(raw) ? raw : {};
  const ledger: WorldLedgerWithTasks = {};

  const timeLabel = cleanText(source.timeLabel);
  if (timeLabel) ledger.timeLabel = timeLabel;
  const weather = cleanText(source.weather);
  if (weather) ledger.weather = weather;
  const location = cleanText(source.location);
  if (location) ledger.location = location;

  const presentCharacterIds = cleanStringList(source.presentCharacterIds, true);
  if (presentCharacterIds.length > 0) ledger.presentCharacterIds = presentCharacterIds;

  const inventory = normalizeInventory(source.inventory);
  if (Object.keys(inventory).length > 0) ledger.inventory = inventory;

  const flags = normalizeFlags(source.flags);
  if (Object.keys(flags).length > 0) ledger.flags = flags;

  const stances = normalizeStances(source.stances);
  if (Object.keys(stances).length > 0) ledger.stances = stances;

  // 用户拖拽排序的展示顺序：完整列表写入，缺省键由 UI 补到尾部
  const flagOrder = cleanStringList(source.flagOrder, true);
  if (flagOrder.length > 0) ledger.flagOrder = flagOrder;
  const inventoryOrder = cleanStringList(source.inventoryOrder, true);
  if (inventoryOrder.length > 0) ledger.inventoryOrder = inventoryOrder;

  const pendingTasks = normalizePendingTasks(source.pendingTasks);
  if (pendingTasks) ledger.pendingTasks = pendingTasks;

  return ledger;
}

/** 世界状态补丁的合并选项 */
export interface WorldPatchOptions {
  /**
   * 补丁带在场角色时，用补丁列表整体替换旧列表（允许角色离场），
   * 默认 false = 求并集。自动演化需要「谁离开场景」也能生效。
   */
  replacePresent?: boolean;
}

/**
 * 合并立场表：增量覆盖 + 显式删除。
 * - 值为空白串 / null 表示「这个角色不再有立场」，从账本里删掉；
 * - 其余值按 cleanStanceText 收敛后覆盖同键；
 * - 合并结果为空时返回 undefined，避免存档里留下空对象。
 */
function mergeStances(
  base: Record<string, string> | undefined,
  rawPatch: Record<string, unknown>
): Record<string, string> | undefined {
  const out: Record<string, string> = { ...(base ?? {}) };
  for (const [rawKey, rawValue] of Object.entries(rawPatch)) {
    const key = rawKey.trim();
    if (!key || UNSAFE_KEYS.has(key)) continue;
    const stance = cleanStanceText(rawValue);
    if (stance) out[key] = stance;
    else delete out[key];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 幂等合并世界状态补丁：
 * - 文本字段有值才覆盖；
 * - presentCharacterIds 默认求并集并去重（replacePresent 时整体替换）；
 * - inventory / flags 浅合并（补丁里的同键值覆盖旧值）；
 * - 离队待办支持增量指令：pendingTasksAdd 追加 / 覆盖同名待办（上限 6 条），
 *   pendingTasksDone 按 id / 角色 id / 角色名移除；直接给 pendingTasks 时整体替换。
 * 旧账本没有待办字段时完全兼容，空结果不写字段。
 */
export function applyWorldStatePatch(
  ledger: WorldLedger,
  patch: WorldStatePatch,
  options: WorldPatchOptions = {}
): WorldLedgerWithTasks {
  const base = normalizeWorldLedger(ledger);
  const next = normalizeWorldLedger(patch);
  const merged: WorldLedgerWithTasks = { ...base };

  if (next.timeLabel) merged.timeLabel = next.timeLabel;
  if (next.weather) merged.weather = next.weather;
  if (next.location) merged.location = next.location;
  if (next.presentCharacterIds) {
    merged.presentCharacterIds = options.replacePresent
      ? next.presentCharacterIds
      : cleanStringList([...(base.presentCharacterIds ?? []), ...next.presentCharacterIds]);
  }
  if (next.inventory) merged.inventory = { ...(base.inventory ?? {}), ...next.inventory };
  const rawFlagsRemove = Array.isArray(patch?.flagsRemove) ? patch.flagsRemove : [];
  if (next.flags || rawFlagsRemove.length > 0) {
    const combined: Record<string, FlagValue> = { ...(base.flags ?? {}) };
    for (const k of rawFlagsRemove) { if (typeof k === 'string') delete combined[k.trim()]; }
    for (const [k, v] of Object.entries(next.flags ?? {})) { delete combined[k]; combined[k] = v; }
    const entries = Object.entries(combined);
    const trimmed = entries.length > MAX_WORLD_FLAGS ? entries.slice(-MAX_WORLD_FLAGS) : entries;
    if (trimmed.length > 0) merged.flags = Object.fromEntries(trimmed);
    else delete merged.flags;
  }
  // 立场表允许增量合并与删除：脏数据（空串 / null）视为删除该角色的立场
  const rawPatchStances = (patch as WorldLedger | null | undefined)?.stances;
  if (isPlainObject(rawPatchStances)) {
    const mergedStances = mergeStances(merged.stances, rawPatchStances);
    if (mergedStances) merged.stances = mergedStances;
    else delete merged.stances;
  }
  // 顺序字段是「拖出来的完整列表」，直接覆盖，不做并集
  if (next.flagOrder) merged.flagOrder = next.flagOrder;
  if (next.inventoryOrder) merged.inventoryOrder = next.inventoryOrder;

  // 离队待办：显式给了完整列表就整体替换，否则沿用旧账本；再做增量增删
  let pendingTasks = next.pendingTasks ?? base.pendingTasks;
  const rawDone = Array.isArray(patch?.pendingTasksDone) ? patch.pendingTasksDone : [];
  const doneTokens = rawDone.filter((token): token is string => typeof token === 'string');
  if (doneTokens.length > 0) {
    pendingTasks = removePendingTasks(pendingTasks ?? [], doneTokens);
  }
  const rawAdd = Array.isArray(patch?.pendingTasksAdd) ? patch.pendingTasksAdd : [];
  if (rawAdd.length > 0) {
    const adds = normalizePendingTasks(rawAdd) ?? [];
    if (adds.length > 0) pendingTasks = addPendingTasks(pendingTasks ?? [], adds);
  }
  if (pendingTasks && pendingTasks.length > 0) merged.pendingTasks = pendingTasks;
  else delete merged.pendingTasks;

  return merged;
}

/**
 * 把「离队去向与返程约定」拼成提示段：提醒模型在预计节点自然安排角色带着进展归来。
 * 空账本 / 无有效待办返回空串；nameOf 查不到角色时退回角色名，避免把 id 写进正文。
 */
export function formatPendingTasksSection(
  ledger: WorldLedgerWithTasks | undefined,
  nameOf: (id: string) => string
): string {
  const tasks = Array.isArray(ledger?.pendingTasks) ? ledger.pendingTasks : [];
  const valid = tasks.filter(
    (task) =>
      task &&
      typeof task.task === 'string' &&
      task.task.trim() !== '' &&
      typeof task.characterName === 'string' &&
      task.characterName.trim() !== ''
  );
  if (valid.length === 0) return '';

  const lines = ['【离队去向与返程约定】'];
  for (const task of valid) {
    const id = typeof task.characterId === 'string' ? task.characterId.trim() : '';
    const resolved = id ? nameOf(id) : '';
    const displayName = resolved && resolved !== id ? resolved : task.characterName.trim();
    const due = typeof task.dueHint === 'string' ? task.dueHint.trim() : '';
    lines.push(`- ${displayName}：${task.task.trim()}${due ? `（预计：${due}）` : ''}`);
  }
  lines.push(
    '（当剧情时间推进到上述预计节点或条件达成时，请自然安排该角色带着进展或结果回到现场，不必等待用户主动提起。）'
  );
  return lines.join('\n');
}

/** 战争迷雾筛选的可选项 */
export interface SpeakerFilterOptions {
  /** 是否保留全场的系统 / 旁白消息（role=system 或 kind=directive），默认 true */
  includeNarration?: boolean;
}

/**
 * 合并一条新消息的知情角色：在场角色 ∪ 当前发言目标，去重后返回。
 * 结果为空时返回 undefined，表示全场公开（不写 visibleToCharacterIds）。
 */
export function composeVisibleTo(params: {
  presentCharacterIds?: string[];
  targetCharacterId?: string;
}): string[] | undefined {
  const ids = cleanStringList([
    ...(params.presentCharacterIds ?? []),
    ...(params.targetCharacterId ? [params.targetCharacterId] : []),
  ]);
  return ids.length > 0 ? ids : undefined;
}

/** 取出消息的知情角色列表；缺省 / 空数组 / 脏数据都视为「全场公开」 */
function normalizeVisibility(raw: unknown): string[] {
  return cleanStringList(raw);
}

function isNarration(message: ChatMessage): boolean {
  return message.role === 'system' || message.kind === 'directive';
}

/**
 * 按「当前发言角色」过滤消息（战争迷雾）：
 * - targetCharacterId 为空：返回全部消息；
 * - 否则只保留公开消息（visibleToCharacterIds 缺省或为空）与包含该角色的消息；
 * - 系统 / 旁白消息默认对所有人可见，可用 includeNarration 关闭。
 */
export function filterMessagesForSpeaker(
  messages: ChatMessage[],
  targetCharacterId?: string,
  options: SpeakerFilterOptions = {}
): ChatMessage[] {
  const list = Array.isArray(messages) ? messages : [];
  if (list.length === 0) return [];

  const target = cleanText(targetCharacterId);
  if (!target) return list.slice();

  const includeNarration = options.includeNarration !== false;
  return list.filter((message) => {
    if (!message || typeof message !== 'object') return false;
    const visibleTo = normalizeVisibility(message.visibleToCharacterIds);
    if (visibleTo.length > 0) return visibleTo.includes(target);
    return includeNarration || !isNarration(message);
  });
}

/** 单个角色的迷雾透视结果：与 filterMessagesForSpeaker 完全同一套判定 */
export interface FogPartition {
  /** 该角色当前已知（会进上下文）的消息 id */
  visibleIds: string[];
  /** 被隔离、不会进入该角色上下文的消息 id */
  isolatedIds: string[];
}

/**
 * 按某个角色切出「已知 vs 被隔离」两组消息 id，供迷雾透视与批量修正使用。
 * targetCharacterId 为空时全部视为已知（不做隔离）。
 */
export function partitionMessagesByVisibility(
  messages: ChatMessage[],
  targetCharacterId?: string,
  options: SpeakerFilterOptions = {}
): FogPartition {
  const list = Array.isArray(messages) ? messages : [];
  if (list.length === 0) return { visibleIds: [], isolatedIds: [] };

  const visible = filterMessagesForSpeaker(list, targetCharacterId, options);
  const visibleIds = visible.map((message) => message.id);
  const visibleSet = new Set(visibleIds);
  const isolatedIds = list
    .filter((message) => message && typeof message === 'object' && !visibleSet.has(message.id))
    .map((message) => message.id);
  return { visibleIds, isolatedIds };
}

/**
 * 修正一条消息对某个角色是否可见，返回新的 visibleToCharacterIds；
 * 返回 undefined 表示「全场公开」（保持存档精简，避免写冗余白名单）。
 *
 * - known=true：公开消息不产生字段；白名单补齐后若覆盖了全部角色，合并回全场公开；
 * - known=false：公开消息收敛成「除该角色外的其余角色」；白名单剔除该角色，
 *   剔除后为空则退化回全场公开（避免出现没人能看到的死消息）。
 * 角色 id 为空或全员未知时原样返回当前列表，绝不抛错。
 */
export function setCharacterKnown(params: {
  visibleTo?: string[] | null;
  characterId: string;
  known: boolean;
  /** 本次场景里可能知情的全部角色 id：用于把「全场公开」精确换算成白名单 */
  allCharacterIds?: readonly string[];
}): string[] | undefined {
  const characterId = cleanText(params.characterId);
  const current = normalizeVisibility(params.visibleTo);
  if (!characterId) return current.length > 0 ? current : undefined;

  const all = cleanStringList(params.allCharacterIds ? [...params.allCharacterIds] : []);
  const others = all.filter((id) => id !== characterId);

  if (params.known) {
    if (current.length === 0) return undefined;
    if (current.includes(characterId)) return current;
    const next = [...current, characterId];
    if (all.length > 0 && others.every((id) => next.includes(id))) return undefined;
    return next;
  }

  if (current.length === 0) {
    return others.length > 0 ? others : undefined;
  }
  if (!current.includes(characterId)) return current;
  const next = current.filter((id) => id !== characterId);
  return next.length > 0 ? next : undefined;
}
