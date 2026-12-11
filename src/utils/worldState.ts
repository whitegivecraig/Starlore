import type { ChatMessage, WorldLedger } from '../types/index.ts';

/**
 * 结构化世界状态（WorldLedger）与信息隔离（战争迷雾）的纯逻辑层。
 *
 * - 只做数据收敛与筛选，不读写存档、不依赖浏览器 API，便于单测与同步包复用。
 * - 所有函数都不修改入参，脏数据一律收敛为合法结构而不是抛错。
 */

/** 原型污染相关的键：来自外部存档 / 同步包时直接丢弃 */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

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

/**
 * 把任意来源的世界状态收敛成合法的 WorldLedger。
 * 缺省字段不会出现（保持对象精简），因此 `normalizeWorldLedger(undefined)` 返回 `{}`。
 */
export function normalizeWorldLedger(raw: unknown): WorldLedger {
  const source = isPlainObject(raw) ? raw : {};
  const ledger: WorldLedger = {};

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
 * 幂等合并世界状态补丁：
 * - 文本字段有值才覆盖；
 * - presentCharacterIds 默认求并集并去重（replacePresent 时整体替换）；
 * - inventory / flags 浅合并（补丁里的同键值覆盖旧值）。
 */
export function applyWorldStatePatch(
  ledger: WorldLedger,
  patch: Partial<WorldLedger>,
  options: WorldPatchOptions = {}
): WorldLedger {
  const base = normalizeWorldLedger(ledger);
  const next = normalizeWorldLedger(patch);
  const merged: WorldLedger = { ...base };

  if (next.timeLabel) merged.timeLabel = next.timeLabel;
  if (next.weather) merged.weather = next.weather;
  if (next.location) merged.location = next.location;
  if (next.presentCharacterIds) {
    merged.presentCharacterIds = options.replacePresent
      ? next.presentCharacterIds
      : cleanStringList([...(base.presentCharacterIds ?? []), ...next.presentCharacterIds]);
  }
  if (next.inventory) merged.inventory = { ...(base.inventory ?? {}), ...next.inventory };
  if (next.flags) merged.flags = { ...(base.flags ?? {}), ...next.flags };

  return merged;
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
