import type { WorldLedger } from '../types/index.ts';
import {
  cleanStanceText,
  derivePendingTaskId,
  MAX_PENDING_DUE_CHARS,
  MAX_PENDING_NAME_CHARS,
  MAX_PENDING_TASKS,
  MAX_PENDING_TASK_CHARS,
  MAX_WORLD_FLAGS,
} from './worldState.ts';
import type {
  PendingWorldTask,
  WorldLedgerWithTasks,
  WorldStatePatch,
} from './worldState.ts';

/**
 * 世界账本自动演化 · 纯逻辑层
 *
 * 生成完一段正文后，让模型（或旁路小模型）只输出「这一轮真正发生变化」的增量，
 * 再由 applyWorldStatePatch 幂等合并进世界状态，省得用户手动去改地点/时间/天气。
 *
 * - 只做提示词组装与模型输出解析，不读写存档、不依赖浏览器 API；
 * - 脏输出一律收敛为空补丁而不是抛错，正文生成不受影响。
 */

/** 参与解析的最小角色结构：id 用于写入 presentCharacterIds */
export interface WorldCastRef {
  id: string;
  name: string;
}

/** 提示词里回看的最小消息结构（ChatMessage 天然满足） */
export interface WorldRecentLine {
  role: string;
  content: string;
  speakerName?: string;
  personaName?: string;
  kind?: string;
}

export interface BuildWorldPatchPromptInput {
  ledger?: WorldLedger | null;
  recentMessages: readonly WorldRecentLine[];
  cast: readonly WorldCastRef[];
}

/** 组装提示词时最多回看的消息条数 */
const EVOLVE_RECENT_MESSAGES = 8;
/** 单条消息在提示词里的最大字符数 */
const EVOLVE_MESSAGE_CHARS = 200;
/** 解析结果里字符串字段的最大字符数 */
const EVOLVE_FIELD_CHARS = 40;
/** 单次补丁最多保留的在场角色 / 物品 / 标记数量 */
const EVOLVE_MAX_PRESENT = 8;
const EVOLVE_MAX_ITEMS = 6;
/** 单轮最多新增或更新 3 条世界标记，避免流水账泛滥 */
const EVOLVE_MAX_FLAGS = 3;
/** 单条世界标记值的最大字符数（短状态标签，不写长句） */
const EVOLVE_FLAG_VALUE_CHARS = 24;
/** 单次最多移除的过期标记条数 */
const EVOLVE_MAX_FLAGS_REMOVE = 8;
/** 典型一次性对话微动作标记（不属于持久世界状态，直接过滤） */
const TRIVIAL_DIALOGUE_FLAG_RE =
  /已(道歉|闲聊|提议|示弱|寒暄|打招呼|点头|摇头|微笑|叹气|沉默|开口|安抚|展示|透露)/;
/** 单次补丁最多保留的 NPC 立场条数（一行式当前意图，只为提醒注意力） */
const EVOLVE_MAX_STANCES = 8;
/** 单次补丁最多接受的离队待办新增条数 */
const EVOLVE_MAX_PENDING_ADDS = 4;
/** 物品归属「玩家」的固定键，与 worldState 注释保持一致 */
const PLAYER_INVENTORY_KEY = 'player';

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 压平空白并按码点裁剪，避免旧长文挤占提示词预算 */
function compactText(value: unknown, limit: number): string {
  const flat = cleanText(value).replace(/\s+/g, ' ');
  if (!flat) return '';
  const chars = Array.from(flat);
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : flat;
}

/** 压平空白并按码点硬裁（不加省略号），用于待办字段解析 */
function clipText(value: unknown, limit: number): string {
  const flat = cleanText(value).replace(/\s+/g, ' ');
  if (!flat) return '';
  const chars = Array.from(flat);
  return chars.length > limit ? chars.slice(0, limit).join('') : flat;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 把当前账本压成一句「已知局势」，让模型知道哪些字段不需要重复输出 */
function buildLedgerBrief(
  ledger?: WorldLedgerWithTasks | null,
  cast: readonly WorldCastRef[] = []
): string {
  if (!ledger) return '';
  const nameOf = (id: string): string => {
    const hit = cast.find((c) => c.id === id);
    return hit?.name ?? id;
  };
  const parts: string[] = [];
  if (ledger.timeLabel) parts.push(`时间：${ledger.timeLabel}`);
  if (ledger.location) parts.push(`地点：${ledger.location}`);
  if (ledger.weather) parts.push(`天气：${ledger.weather}`);
  const present = (ledger.presentCharacterIds ?? []).map(nameOf).filter(Boolean);
  if (present.length > 0) parts.push(`在场：${present.join('、')}`);
  if (ledger.inventory) {
    const items = Object.entries(ledger.inventory)
      .slice(0, EVOLVE_MAX_ITEMS)
      .map(([owner, list]) => `${owner === PLAYER_INVENTORY_KEY ? '玩家' : nameOf(owner)}（${list.join('、')}）`);
    if (items.length > 0) parts.push(`持有：${items.join('；')}`);
  }
  if (ledger.flags) {
    // 展示全部现存标记（最多 MAX_WORLD_FLAGS + 4 条），避免模型看不见靠后的旧标记而重复造近义词
    const flags = Object.entries(ledger.flags)
      .slice(0, MAX_WORLD_FLAGS + 4)
      .map(([key, value]) => `${key}=${compactText(String(value), EVOLVE_FLAG_VALUE_CHARS)}`);
    if (flags.length > 0) parts.push(`标记：${flags.join('；')}`);
  }
  if (ledger.stances) {
    const stances = Object.entries(ledger.stances)
      .filter(([id, stance]) => id.trim() && typeof stance === 'string' && stance.trim())
      .slice(0, 4)
      .map(([id, stance]) => `${nameOf(id)}=${stance}`);
    if (stances.length > 0) parts.push(`立场：${stances.join('；')}`);
  }
  // 已派出去、还没回来的角色：提醒模型别把他们当成在场，并记得安排返程
  if (ledger.pendingTasks && ledger.pendingTasks.length > 0) {
    const away = ledger.pendingTasks
      .filter((task) => task && typeof task.task === 'string' && task.task.trim())
      .slice(0, MAX_PENDING_TASKS)
      .map((task) => {
        const id = typeof task.characterId === 'string' ? task.characterId : '';
        const resolved = id ? nameOf(id) : '';
        const displayName =
          resolved && resolved !== id ? resolved : cleanText(task.characterName) || id;
        const due =
          typeof task.dueHint === 'string' && task.dueHint.trim()
            ? `（预计：${task.dueHint.trim()}）`
            : '';
        return `${displayName}=${task.task.trim()}${due}`;
      })
      .filter(Boolean);
    if (away.length > 0) parts.push(`离队未归：${away.join('；')}`);
  }
  return parts.join('；');
}

function describeLine(line: WorldRecentLine, fallbackSpeaker: string): string {
  const content = compactText(line?.content, EVOLVE_MESSAGE_CHARS);
  if (!content) return '';
  if (line.kind === 'directive') return `【导演指令】${content}`;
  const speaker =
    line.role === 'user'
      ? cleanText(line.personaName) || '玩家'
      : cleanText(line.speakerName) || fallbackSpeaker;
  return `${speaker}：${content}`;
}

/**
 * 组装「世界账本增量演化」提示词：要求模型只输出一个 JSON 对象，
 * 只写这一轮发生变化的字段，没有变化的字段直接省略。
 */
export function buildWorldStatePatchPrompt(input: BuildWorldPatchPromptInput): string {
  const cast = Array.isArray(input.cast) ? input.cast.filter((c) => c && cleanText(c.name)) : [];
  const castNames = cast.map((c) => cleanText(c.name)).filter(Boolean);

  const lines: string[] = [
    '【世界账本 · 增量更新】',
    '你是这出互动剧场的场记，只负责记录「剧情里已经明确发生」的世界变化，不续写剧情。',
  ];

  const brief = buildLedgerBrief(input.ledger, cast);
  if (brief) lines.push(`【当前账本】${brief}`);

  if (castNames.length > 0) {
    lines.push(`【可登记的在场角色】${castNames.join('、')}`);
  }

  const transcript = (Array.isArray(input.recentMessages) ? input.recentMessages : [])
    .filter((line) => line && typeof line.content === 'string')
    .slice(-EVOLVE_RECENT_MESSAGES)
    .map((line) => describeLine(line, '角色'))
    .filter(Boolean);
  lines.push('【最近剧情】');
  lines.push(transcript.length > 0 ? transcript.join('\n') : '（暂无）');

  lines.push(
    '【输出格式】只输出一个 JSON 对象，不要解释、不要 Markdown 代码块：',
    '{"timeLabel":"新的时间（如 深夜 / 第2天 14:30）","weather":"新的天气","location":"新的地点",' +
      '"presentCharacters":["此刻真正在场的角色名"],"inventory":{"角色名或 player":["新获得的关键物品"]},' +
      '"flags":{"标记名":"简短状态值（≤20字）/数字/布尔"},"flagsRemove":["已过期的旧标记名"],' +
      '"stances":{"角色名":"当前立场/意图（15~30 字）"},' +
      '"pendingTasksAdd":[{"who":"角色名","task":"去做什么","due":"预计何时/何条件返回"}],' +
      '"pendingTasksDone":["已归来的角色名"]}',
    '【规则】',
    '1. 只写这一轮明确发生变化、或旧账本缺省的字段；没有变化的字段直接省略，不要复述旧值。',
    '2. 时间只写剧情内时间标签；天气只有明确描写时才写。',
    '3. presentCharacters 写「这一刻」仍在场的角色名（可以移除已经离开的人），只用人名列表里出现过的名字。',
    '4. inventory 只记剧情里明确被拿到的关键物品；玩家持有的用 "player" 作为键。',
    '5. flags 只记持续影响后续局势的客观世界状态/机关/线索（如 已锁门=true、封印状态=读数停滞、雾港封锁=true），严禁记一次性对话小动作（如 某人已道歉/已闲聊/已示弱/已透露某话），不要写文风或好感度；优先复用已有标记名改写值而非新造近义键，每轮最多 2–3 条且值保持简短；已过期或被替代的旧标记写入 flagsRemove 移除。',
    '6. stances 只写此刻仍在场的 NPC：这一轮他想要什么、在防着谁、打算做什么；一角色一句话，不写旁白或好感度。',
    '7. stances 只写新增或发生变化的；角色离场不写即可；要清空某个角色的立场时，把它的值写成空字符串。',
    '8. pendingTasksAdd 仅当本轮有角色被派出去执行任务、暂时离队并约定稍后返回/回报时填写；一旦最近剧情里某位离队角色已经回到现场（出现 / 走来 / 赶来 / 归来 / 露面 / 登场等），本轮必须用 pendingTasksDone:["角色名"] 核销，不要省略；任务取消或完结同理。都没有就省略。',
    '9. 没有任何变化时输出 {}。'
  );
  return lines.join('\n');
}

/** 从模型输出里抠出全部完整的顶层 JSON 对象（容忍前后解释文字与 ```json 围栏）。
 *  小模型常把待办增量拆成第二个对象续写（`{...正文...},{"pendingTasksAdd":[...]}`），
 *  只取第一个会静默丢掉离队待办，因此这里全量收集后再合并。 */
function extractJsonObjects(raw: string): Record<string, unknown>[] {
  const text = raw.replace(/```json/gi, '```').replace(/\r\n?/g, '\n');
  const out: Record<string, unknown>[] = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          const parsed: unknown = JSON.parse(text.slice(start, i + 1));
          if (isPlainObject(parsed)) out.push(parsed);
        } catch {
          // 单个坏对象跳过，继续找后面的合法对象
        }
        start = -1;
      }
    }
  }
  return out;
}

/** 合并多个顶层对象：先出现者优先；数组字段做去重并集（如拆写的 pendingTasksAdd）。 */
function mergeWorldStateObjects(objs: readonly Record<string, unknown>[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  const arraySeen = new Map<string, Set<string>>();
  for (const obj of objs) {
    for (const [key, value] of Object.entries(obj)) {
      if (value === undefined || value === null || value === '') continue;
      if (!(key in merged)) {
        merged[key] = value;
        if (Array.isArray(value)) arraySeen.set(key, new Set(value.map((item) => JSON.stringify(item))));
        continue;
      }
      if (Array.isArray(merged[key]) && Array.isArray(value)) {
        const seen = arraySeen.get(key) ?? new Set<string>();
        const list = [...(merged[key] as unknown[])];
        for (const item of value) {
          const token = JSON.stringify(item);
          if (!seen.has(token)) {
            seen.add(token);
            list.push(item);
          }
        }
        arraySeen.set(key, seen);
        merged[key] = list;
      }
    }
  }
  return merged;
}

/** 名字 → 角色 id：大小写与首尾空白不敏感，同时接受直接写 id */
function resolveCastId(name: string, cast: readonly WorldCastRef[]): string | null {
  const target = name.trim().toLowerCase();
  if (!target) return null;
  for (const ref of cast) {
    if (!ref) continue;
    if (ref.id.trim().toLowerCase() === target) return ref.id;
    if (cleanText(ref.name).toLowerCase() === target) return ref.id;
  }
  return null;
}

function cleanFlagValue(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const text = value.trim();
    return text ? text.slice(0, EVOLVE_FIELD_CHARS * 2) : undefined;
  }
  return undefined;
}

/**
 * 解析模型输出的世界状态增量：
 * - 地点 / 时间 / 天气只在非空时进入补丁；
 * - presentCharacters 按角色名映射成 id，未登记的名字直接丢弃（不擅自建卡）；
 * - inventory 的键支持角色名与 "player"，空物品列表丢弃；
 * - flags 只保留字符串 / 有限数字 / 布尔；
 * - stances 的键按在场角色名映射成 id，空串表示删除该角色的立场；
 * - pendingTasksAdd / pendingTasksDone 是离队待办的增量指令：who 反查 cast 补
 *   characterId，查不到也保留 characterName；脏数据、非数组、空项一律静默忽略。
 *
 * 任何非法输入都返回 {}，调用方判空即可。
 */
export function parseWorldStatePatch(
  rawText: string,
  cast: readonly WorldCastRef[] = []
): WorldStatePatch {
  if (typeof rawText !== 'string') return {};
  const objects = extractJsonObjects(rawText);
  if (objects.length === 0) return {};
  const obj = mergeWorldStateObjects(objects);

  const patch: WorldStatePatch = {};

  const timeLabel = compactText(obj.timeLabel ?? obj.time, EVOLVE_FIELD_CHARS);
  if (timeLabel) patch.timeLabel = timeLabel;
  const weather = compactText(obj.weather, EVOLVE_FIELD_CHARS);
  if (weather) patch.weather = weather;
  const location = compactText(obj.location, EVOLVE_FIELD_CHARS);
  if (location) patch.location = location;

  const rawPresent = obj.presentCharacters ?? obj.present;
  if (Array.isArray(rawPresent)) {
    const ids: string[] = [];
    for (const name of rawPresent) {
      if (typeof name !== 'string') continue;
      const id = resolveCastId(name, cast);
      if (id && !ids.includes(id)) ids.push(id);
      if (ids.length >= EVOLVE_MAX_PRESENT) break;
    }
    if (ids.length > 0) patch.presentCharacterIds = ids;
  }

  if (isPlainObject(obj.inventory)) {
    const inventory: Record<string, string[]> = {};
    for (const [rawOwner, rawItems] of Object.entries(obj.inventory)) {
      const ownerKey =
        rawOwner.trim().toLowerCase() === PLAYER_INVENTORY_KEY
          ? PLAYER_INVENTORY_KEY
          : resolveCastId(rawOwner, cast);
      if (!ownerKey || UNSAFE_KEYS.has(ownerKey)) continue;
      const list = (Array.isArray(rawItems) ? rawItems : typeof rawItems === 'string' ? [rawItems] : [])
        .map((item) =>
          typeof item === 'number' && Number.isFinite(item)
            ? String(item)
            : compactText(item, EVOLVE_FIELD_CHARS)
        )
        .filter(Boolean)
        .slice(0, EVOLVE_MAX_ITEMS);
      if (list.length > 0) inventory[ownerKey] = list;
    }
    if (Object.keys(inventory).length > 0) patch.inventory = inventory;
  }

  if (isPlainObject(obj.flags)) {
    const flags: Record<string, string | number | boolean> = {};
    for (const [rawKey, rawValue] of Object.entries(obj.flags)) {
      const key = compactText(rawKey, EVOLVE_FIELD_CHARS);
      if (!key || UNSAFE_KEYS.has(key) || TRIVIAL_DIALOGUE_FLAG_RE.test(key)) continue;
      const value = cleanFlagValue(rawValue);
      if (value !== undefined) {
        flags[key] = typeof value === 'string' ? compactText(value, EVOLVE_FLAG_VALUE_CHARS) : value;
      }
      if (Object.keys(flags).length >= EVOLVE_MAX_FLAGS) break;
    }
    if (Object.keys(flags).length > 0) patch.flags = flags;
  }

  if (Array.isArray(obj.flagsRemove)) {
    const removed: string[] = [];
    for (const item of obj.flagsRemove) {
      if (typeof item !== 'string') continue;
      const key = clipText(item, EVOLVE_FIELD_CHARS);
      if (!key || UNSAFE_KEYS.has(key) || removed.includes(key)) continue;
      removed.push(key);
      if (removed.length >= EVOLVE_MAX_FLAGS_REMOVE) break;
    }
    if (removed.length > 0) patch.flagsRemove = removed;
  }

  // 立场表：角色名 → id，空字符串 = 显式删除（由 applyWorldStatePatch 处理）
  if (isPlainObject(obj.stances)) {
    const stances: Record<string, string> = {};
    for (const [rawName, rawValue] of Object.entries(obj.stances)) {
      if (typeof rawValue !== 'string') continue;
      const id = resolveCastId(rawName, cast);
      if (!id || UNSAFE_KEYS.has(id)) continue;
      const stance = cleanStanceText(rawValue);
      if (stance) stances[id] = stance;
      else if (!rawValue.trim()) stances[id] = '';
      else continue;
      if (Object.keys(stances).length >= EVOLVE_MAX_STANCES) break;
    }
    if (Object.keys(stances).length > 0) patch.stances = stances;
  }

  // 离队待办增量：who/task/due，反查 cast 补 characterId（查不到保留角色名）
  if (Array.isArray(obj.pendingTasksAdd)) {
    const adds: PendingWorldTask[] = [];
    for (const item of obj.pendingTasksAdd) {
      if (!isPlainObject(item)) continue;
      const who = clipText(item.who, MAX_PENDING_NAME_CHARS);
      const task = clipText(item.task, MAX_PENDING_TASK_CHARS);
      if (!who || !task) continue;
      const characterId = resolveCastId(who, cast) ?? undefined;
      const due = clipText(item.due, MAX_PENDING_DUE_CHARS);
      adds.push({
        id: derivePendingTaskId(characterId, who, task),
        ...(characterId ? { characterId } : {}),
        characterName: who,
        task,
        ...(due ? { dueHint: due } : {}),
      });
      if (adds.length >= EVOLVE_MAX_PENDING_ADDS) break;
    }
    if (adds.length > 0) patch.pendingTasksAdd = adds;
  }

  if (Array.isArray(obj.pendingTasksDone)) {
    const done: string[] = [];
    for (const item of obj.pendingTasksDone) {
      if (typeof item !== 'string') continue;
      const token = clipText(item, EVOLVE_FIELD_CHARS);
      if (!token) continue;
      done.push(token);
      if (done.length >= MAX_PENDING_TASKS) break;
    }
    if (done.length > 0) patch.pendingTasksDone = done;
  }

  return patch;
}

/** 补丁是否有实际内容（调用方据此决定要不要写存档） */
export function hasWorldStatePatch(patch: WorldStatePatch | null | undefined): boolean {
  if (!patch || typeof patch !== 'object') return false;
  return (
    Boolean(patch.timeLabel || patch.weather || patch.location) ||
    (patch.presentCharacterIds?.length ?? 0) > 0 ||
    (patch.pendingTasks?.length ?? 0) > 0 ||
    (patch.pendingTasksAdd?.length ?? 0) > 0 ||
    (patch.pendingTasksDone?.length ?? 0) > 0 ||
    Object.keys(patch.inventory ?? {}).length > 0 ||
    Object.keys(patch.flags ?? {}).length > 0 ||
    (patch.flagsRemove?.length ?? 0) > 0 ||
    Object.keys(patch.stances ?? {}).length > 0
  );
}
