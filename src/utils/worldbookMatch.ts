import type { WorldLedger, Worldbook, WorldbookEntry } from '../types/index.ts';

/**
 * 世界书触发引擎
 *
 * 支持：
 * - 正则：条目可写 /pattern/flags，或打开 useRegex 直接把关键词当正则
 * - 逻辑门：主关键词 + 次要关键词（and_any / and_all / not_any / not_all）
 * - 扫描深度：只看最近 N 条消息，避免开场提过一次的地名永远常驻
 * - 时序控制：delay（延迟登场）、sticky（粘滞回合）、cooldown（冷却回合）
 * - 注入顺序：按 order 升序，重要的设定先出现
 * - 概率：用「种子 + 条目 id」做稳定哈希，同一条消息重生成结果不变
 * - 递归：命中条目的内容可以再触发别的条目，最多两层
 */

export interface MatchInput {
  /** 全量扫描文本（历史 + 当前输入），大小写不敏感 */
  fullText: string;
  /** 按时间正序的消息文本，scanDepth / sticky / cooldown / delay 从这里读取 */
  recent: string[];
  /** 稳定随机种子，一般传最后一条消息的 id 或内容摘要 */
  seed: string;
  /**
   * 结构化世界状态：条目配置了 worldConditions 时用它做前置判定。
   * 条目未配置条件时完全走原逻辑；未传本字段则视条件不满足。
   */
  worldState?: WorldLedger;
  /** 可选宏上下文：展开关键词中的 {{char}} / {{user}}（大小写不敏感） */
  macroCtx?: { charName?: string; userName?: string };
}

export type MatchReason = 'always' | 'keyword' | 'regex' | 'recursive' | 'sticky';

export interface MatchResult {
  entries: WorldbookEntry[];
  reasons: Record<string, MatchReason>;
}

const regexCache = new Map<string, RegExp | null>();

type LorebookMetaEntry = WorldbookEntry & {
  case_sensitive?: boolean;
  match_whole_words?: boolean;
  group?: string;
  exclude_recursion?: boolean;
  tavernExtensions?: {
    case_sensitive?: boolean;
    match_whole_words?: boolean;
    group?: string;
    exclude_recursion?: boolean;
  };
};

function getLorebookMeta(entry: WorldbookEntry): {
  caseSensitive: boolean;
  matchWholeWords: boolean;
  group: string;
  excludeRecursion: boolean;
} {
  const e = entry as LorebookMetaEntry;
  const ext = e.tavernExtensions;
  const cs = e.case_sensitive ?? ext?.case_sensitive;
  const mww = e.match_whole_words ?? ext?.match_whole_words;
  const grp = e.group ?? ext?.group;
  const excRec = e.exclude_recursion ?? ext?.exclude_recursion;
  return {
    caseSensitive: typeof cs === 'boolean' ? cs : false,
    matchWholeWords: typeof mww === 'boolean' ? mww : false,
    group: typeof grp === 'string' ? grp.trim() : '',
    excludeRecursion: excRec === true,
  };
}

function expandKeywordMacros(kw: string, macroCtx?: MatchInput['macroCtx']): string {
  if (!macroCtx || !kw.includes('{{')) return kw;
  return kw.replace(/\{\{(char|user)\}\}/gi, (m, name: string) => {
    const key = name.toLowerCase();
    if (key === 'char' && macroCtx.charName) return macroCtx.charName;
    if (key === 'user' && macroCtx.userName) return macroCtx.userName;
    return m;
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchWholeWord(kw: string, text: string, caseSensitive: boolean): boolean {
  const left = /^\w/.test(kw) ? '(?<!\\w)' : '';
  const right = /\w$/.test(kw) ? '(?!\\w)' : '';
  const key = `ww:${caseSensitive ? 'cs' : 'ci'}:${kw}`;
  let re = regexCache.get(key);
  if (re === undefined) {
    try {
      re = new RegExp(`${left}${escapeRegExp(kw)}${right}`, caseSensitive ? '' : 'i');
    } catch {
      re = null;
    }
    regexCache.set(key, re);
  }
  if (re) return re.test(text);
  return caseSensitive ? text.includes(kw) : text.toLowerCase().includes(kw.toLowerCase());
}

/** 编译正则；/pattern/flags 形式的按给定 flags，否则按 caseSensitive 决定是否加 i。g/y 会被去掉，避免 lastIndex 串状态 */
function toRegex(pattern: string, caseSensitive = false): RegExp | null {
  const key = caseSensitive ? `cs:${pattern}` : pattern;
  if (regexCache.has(key)) return regexCache.get(key) ?? null;
  let compiled: RegExp | null = null;
  try {
    const wrapped = /^\/([\s\S]+)\/([dgimsuvy]*)$/.exec(pattern);
    if (wrapped) {
      const flags = wrapped[2].replace(/[gy]/g, '');
      compiled = new RegExp(wrapped[1], flags);
    } else {
      compiled = new RegExp(pattern, caseSensitive ? '' : 'i');
    }
  } catch {
    compiled = null;
  }
  regexCache.set(key, compiled);
  return compiled;
}

function hash32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 稳定概率：同一条消息 + 同一个条目，结果不变 */
function rollHit(seed: string, entryId: string, probability: number): boolean {
  if (probability >= 100) return true;
  if (probability <= 0) return false;
  return hash32(`${seed}|${entryId}`) % 100 < probability;
}

function sliceScanText(recent: string[], fullText: string, depth: number, preserveCase = false): string {
  if (depth > 0 && recent.length > 0) {
    const joined = recent.slice(-depth).join('\n');
    return preserveCase ? joined : joined.toLowerCase();
  }
  return fullText;
}

function matchSingleKeyword(
  kw: string,
  text: string,
  lower: string,
  forceRegex: boolean,
  caseSensitive = false,
  matchWholeWords = false
): MatchReason | null {
  const asRegex = forceRegex || /^\/[\s\S]+\/[dgimsuvy]*$/.test(kw);
  if (asRegex) {
    const re = toRegex(kw, caseSensitive);
    if (re && re.test(text)) return 'regex';
    if (!re && (caseSensitive ? text.includes(kw) : lower.includes(kw.toLowerCase()))) return 'keyword';
    return null;
  }
  if (matchWholeWords) {
    return matchWholeWord(kw, text, caseSensitive) ? 'keyword' : null;
  }
  return (caseSensitive ? text.includes(kw) : lower.includes(kw.toLowerCase())) ? 'keyword' : null;
}

function keywordHit(
  entry: WorldbookEntry,
  text: string,
  macroCtx?: MatchInput['macroCtx']
): MatchReason | null {
  if (!text) return null;
  const keywords = entry.keywords.map((k) => expandKeywordMacros(k.trim(), macroCtx)).filter(Boolean);
  if (keywords.length === 0) return null;

  const meta = getLorebookMeta(entry);
  const lower = text.toLowerCase();
  const forceRegex = Boolean(entry.useRegex);

  let primaryReason: MatchReason | null = null;
  for (const kw of keywords) {
    const hit = matchSingleKeyword(kw, text, lower, forceRegex, meta.caseSensitive, meta.matchWholeWords);
    if (hit) {
      primaryReason = hit;
      break;
    }
  }
  if (!primaryReason) return null;

  const secondary = (entry.secondaryKeywords ?? [])
    .map((k) => expandKeywordMacros(k.trim(), macroCtx))
    .filter(Boolean);
  if (secondary.length === 0) return primaryReason;

  const hits = secondary.map(
    (kw) => matchSingleKeyword(kw, text, lower, forceRegex, meta.caseSensitive, meta.matchWholeWords) !== null
  );
  const hitCount = hits.filter(Boolean).length;
  const mode = entry.logicMode ?? 'and_any';

  if (mode === 'and_any') return hitCount > 0 ? primaryReason : null;
  if (mode === 'and_all') return hitCount === secondary.length ? primaryReason : null;
  if (mode === 'not_any') return hitCount === 0 ? primaryReason : null;
  if (mode === 'not_all') return hitCount < secondary.length ? primaryReason : null;
  return primaryReason;
}

/**
 * 基于历史消息序列的无状态 sticky / cooldown 推演：
 * 回溯最近若干轮，计算当前回合处于激活、粘滞还是冷却状态。
 */
function evaluateTimingState(
  entry: WorldbookEntry,
  input: MatchInput
): { active: boolean; reason: MatchReason | null } {
  const sticky = Math.max(0, Math.floor(entry.sticky ?? 0));
  const cooldown = Math.max(0, Math.floor(entry.cooldown ?? 0));
  const scanDepth = entry.scanDepth ?? 0;
  const preserveCase = getLorebookMeta(entry).caseSensitive;

  if (sticky === 0 && cooldown === 0) {
    const text = sliceScanText(input.recent, input.fullText, scanDepth, preserveCase);
    const reason = keywordHit(entry, text, input.macroCtx);
    return { active: reason !== null, reason };
  }

  const recent = input.recent;
  if (recent.length === 0) {
    const reason = keywordHit(entry, input.fullText, input.macroCtx);
    return { active: reason !== null, reason };
  }

  const lookback = Math.min(recent.length, Math.max(24, sticky + cooldown + 6));
  const startIdx = recent.length - lookback;
  let stickyLeft = 0;
  let cooldownLeft = 0;
  let lastActive = false;
  let lastReason: MatchReason | null = null;

  for (let i = startIdx; i < recent.length; i += 1) {
    if (stickyLeft > 0) {
      lastActive = true;
      lastReason = 'sticky';
      stickyLeft -= 1;
      if (stickyLeft === 0 && cooldown > 0) {
        cooldownLeft = cooldown;
      }
      continue;
    }
    if (cooldownLeft > 0) {
      lastActive = false;
      lastReason = null;
      cooldownLeft -= 1;
      continue;
    }

    const prefix = recent.slice(0, i + 1);
    const slice = scanDepth > 0 ? prefix.slice(-scanDepth) : prefix;
    const joined = slice.join('\n');
    const text = preserveCase ? joined : joined.toLowerCase();
    const hit = keywordHit(entry, text, input.macroCtx);
    if (hit) {
      lastActive = true;
      lastReason = hit;
      if (sticky > 1) {
        stickyLeft = sticky - 1;
      } else if (cooldown > 0) {
        cooldownLeft = cooldown;
      }
    } else {
      lastActive = false;
      lastReason = null;
    }
  }

  return { active: lastActive, reason: lastReason };
}

/**
 * 世界状态条件里可引用的字段：
 * - location / timeLabel（或 time）/ weather：文本字段
 * - present（或 presentCharacterIds）：在场角色列表，按精确 id 比较
 * - flag.xxx / flags.xxx / xxx：结构化世界标记
 */
function resolveWorldConditionValues(
  key: string,
  ledger: WorldLedger
): { values: string[]; exact: boolean } | null {
  const field = key.trim();
  if (!field) return null;

  if (field === 'present' || field === 'presentCharacterIds') {
    const ids = (ledger.presentCharacterIds ?? [])
      .map((id) => id.trim().toLowerCase())
      .filter(Boolean);
    return ids.length > 0 ? { values: ids, exact: true } : null;
  }

  const textField =
    field === 'location'
      ? ledger.location
      : field === 'timeLabel' || field === 'time'
        ? ledger.timeLabel
        : field === 'weather'
          ? ledger.weather
          : undefined;
  if (textField !== undefined) {
    const value = textField.trim().toLowerCase();
    return value ? { values: [value], exact: false } : null;
  }

  const flagKey = (
    field.startsWith('flag.') ? field.slice(5) : field.startsWith('flags.') ? field.slice(6) : field
  ).trim();
  if (!flagKey) return null;
  const flag = ledger.flags?.[flagKey];
  if (flag === undefined) return null;
  return { values: [String(flag).trim().toLowerCase()], exact: false };
}

/** 单条世界状态条件：取不到值一律视为不满足 */
function worldConditionMet(
  condition: { key: string; op: 'eq' | 'neq' | 'includes'; value: string },
  ledger: WorldLedger
): boolean {
  const resolved = resolveWorldConditionValues(condition.key, ledger);
  if (!resolved) return false;
  const { values, exact } = resolved;
  const expected = condition.value.trim().toLowerCase();

  if (condition.op === 'neq') {
    return exact ? !values.includes(expected) : values.every((v) => v !== expected);
  }
  if (condition.op === 'includes') {
    // 在场角色按精确 id 匹配；文本与标记按子串匹配
    return exact ? values.includes(expected) : values.some((v) => v.includes(expected));
  }
  // eq：在场角色列表按「包含该角色」理解，文本与标记按完全相等
  return exact ? values.includes(expected) : values.some((v) => v === expected);
}

/**
 * 条目的世界状态前置条件是否满足。
 * 未配置 worldConditions（或数据损坏成非数组）时完全走原逻辑，保证旧世界书向后兼容。
 */
function passesWorldConditions(entry: WorldbookEntry, ledger?: WorldLedger): boolean {
  const conditions = entry.worldConditions;
  if (!Array.isArray(conditions) || conditions.length === 0) return true;
  if (!ledger) return false;
  return conditions.every((condition) => {
    if (!condition || typeof condition.key !== 'string' || typeof condition.value !== 'string') {
      return false;
    }
    if (condition.op !== 'eq' && condition.op !== 'neq' && condition.op !== 'includes') {
      return false;
    }
    return worldConditionMet(condition, ledger);
  });
}

export function matchWorldbook(
  worldbook: Worldbook | undefined,
  input: MatchInput,
  maxDepth = 2
): MatchResult {
  if (!worldbook) return { entries: [], reasons: {} };

  const enabled = worldbook.entries.filter((e) => e.enabled && e.content.trim());
  const selected = new Map<string, WorldbookEntry>();
  const reasons: Record<string, MatchReason> = {};

  // 第一轮：常驻 + 历史消息命中（含逻辑门 / delay / sticky / cooldown）
  for (const entry of enabled) {
    const delay = Math.max(0, Math.floor(entry.delay ?? 0));
    if (delay > 0 && input.recent.length < delay) continue;
    if (!passesWorldConditions(entry, input.worldState)) continue;

    const prob = entry.probability ?? 100;
    if (entry.alwaysActive) {
      if (rollHit(input.seed, entry.id, prob)) {
        selected.set(entry.id, entry);
        reasons[entry.id] = 'always';
      }
      continue;
    }

    const timing = evaluateTimingState(entry, input);
    if (!timing.active || !timing.reason) continue;
    if (rollHit(input.seed, entry.id, prob)) {
      selected.set(entry.id, entry);
      reasons[entry.id] = timing.reason;
    }
  }

  const originalIndex = new Map(enabled.map((e, i) => [e.id, i]));
  const applyGroupExclusion = () => {
    const winners = new Map<string, WorldbookEntry>();
    for (const entry of selected.values()) {
      const group = getLorebookMeta(entry).group;
      if (!group) continue;
      const cur = winners.get(group);
      if (!cur) {
        winners.set(group, entry);
        continue;
      }
      const oa = entry.order ?? 100;
      const ob = cur.order ?? 100;
      const better =
        oa < ob ||
        (oa === ob && (originalIndex.get(entry.id) ?? 0) < (originalIndex.get(cur.id) ?? 0));
      if (better) {
        selected.delete(cur.id);
        delete reasons[cur.id];
        winners.set(group, entry);
      } else {
        selected.delete(entry.id);
        delete reasons[entry.id];
      }
    }
  };
  applyGroupExclusion();

  // 递归：已选条目（且 recursive 打开的）的内容可以再触发其他条目，最多 maxDepth 层
  let frontier = Array.from(selected.values()).filter((e) => e.recursive);
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
    const cascadeText = frontier.map((e) => e.content).join('\n');
    const nextFrontier: WorldbookEntry[] = [];
    for (const entry of enabled) {
      if (selected.has(entry.id) || entry.alwaysActive || getLorebookMeta(entry).excludeRecursion) continue;
      const delay = Math.max(0, Math.floor(entry.delay ?? 0));
      if (delay > 0 && input.recent.length < delay) continue;
      if (!passesWorldConditions(entry, input.worldState)) continue;
      const reason = keywordHit(entry, cascadeText, input.macroCtx);
      if (!reason) continue;
      if (!rollHit(input.seed, entry.id, entry.probability ?? 100)) continue;
      selected.set(entry.id, entry);
      reasons[entry.id] = 'recursive';
      if (entry.recursive) nextFrontier.push(entry);
    }
    frontier = nextFrontier;
  }

  applyGroupExclusion();

  // 按 order 升序（默认 100），同 order 保持世界书原顺序
  const entries = Array.from(selected.values()).sort((a, b) => {
    const oa = a.order ?? 100;
    const ob = b.order ?? 100;
    if (oa !== ob) return oa - ob;
    return (originalIndex.get(a.id) ?? 0) - (originalIndex.get(b.id) ?? 0);
  });

  return { entries, reasons };
}

export function matchWorldbookEntries(
  worldbook: Worldbook | undefined,
  fullText: string,
  recent: string[] = [],
  seed = '',
  worldState?: WorldLedger
): string[] {
  return matchWorldbook(worldbook, { fullText, recent, seed, worldState }).entries.map((e) => e.title);
}
