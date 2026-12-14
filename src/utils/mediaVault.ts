/**
 * 大体积媒体沉降（Web 端 OPFS 外置）。
 *
 * 立绘差分、BGM、消息配图在存档里都是 base64 data URL，一条长剧情就能把
 * 主存档顶到几十 MB：localStorage 先爆，IndexedDB 序列化与同步包也跟着变慢。
 * 这里把这类媒体换成 `media://sha256/<hash>` 引用，内容按哈希去重后落到
 * `opfsVault.ts` 的 media 分片，冷启动时只按需读回当前用到的几条。
 *
 * 三个函数都是纯函数（哈希用同步实现的 sha256HexJs），便于 node --test 直接跑：
 * - `sinkMediaInState`：把**已确认落盘**的媒体换成引用，新发现的媒体交还调用方；
 * - `expandMediaInState`：按媒体池把引用换回 data URL；
 * - `collectMediaValues` / `collectMediaRefs`：给落盘与回填算差集。
 *
 * 引用格式与 `starlorePack.ts` 的模组包媒体池保持一致，方便互相搬运。
 */

import type {
  Character,
  ChatSession,
  ChatMessage,
  Worldbook,
  WorldLedger,
  UserPersona,
} from '../types/index.ts';
import type { PersistedState } from '../store/useAppStore.ts';
import { sha256HexJs } from './sha256.ts';

export const MEDIA_REF_PREFIX = 'media://sha256/';

/** 小于这个长度的 data URL（emoji、极简 SVG、占位图标）留在原处更划算 */
export const DEFAULT_MEDIA_SINK_MIN_LENGTH = 4096;

const HASH_CACHE_LIMIT = 512;
const hashCache = new Map<string, string>();

export function isMediaRef(value: string): boolean {
  return value.startsWith(MEDIA_REF_PREFIX) && value.length > MEDIA_REF_PREFIX.length;
}

export function mediaRefHash(value: string): string | null {
  return isMediaRef(value) ? value.slice(MEDIA_REF_PREFIX.length) : null;
}

/** 同步内容哈希（带缓存）：同一段 data URL 每次落盘不必重算 */
export function hashMediaValue(value: string): string {
  const cached = hashCache.get(value);
  if (cached) return cached;
  const hash = sha256HexJs(value);
  if (hashCache.size >= HASH_CACHE_LIMIT) hashCache.clear();
  hashCache.set(value, hash);
  return hash;
}

type MediaTransform = (value: string) => string;

function transformList<T>(list: T[], fn: (item: T) => T): T[];
function transformList<T>(list: T[] | undefined, fn: (item: T) => T): T[] | undefined;
function transformList<T>(list: T[] | undefined, fn: (item: T) => T): T[] | undefined {
  if (!list || list.length === 0) return list;
  let changed = false;
  const next = list.map((item) => {
    const mapped = fn(item);
    if (mapped !== item) changed = true;
    return mapped;
  });
  return changed ? next : list;
}

function transformCharacter(character: Character, transform: MediaTransform): Character {
  const avatar = transform(character.avatar);
  const bgmUrl = character.bgmUrl ? transform(character.bgmUrl) : character.bgmUrl;
  const modelUrl = character.stageModel?.modelUrl
    ? transform(character.stageModel.modelUrl)
    : character.stageModel?.modelUrl;
  let emotionAvatars = character.emotionAvatars;
  if (emotionAvatars) {
    let changed = false;
    const next: typeof emotionAvatars = {};
    for (const [key, value] of Object.entries(emotionAvatars)) {
      if (value === undefined) continue;
      const mapped = transform(value);
      if (mapped !== value) changed = true;
      next[key as keyof typeof next] = mapped;
    }
    emotionAvatars = changed ? next : emotionAvatars;
  }

  if (
    avatar === character.avatar &&
    bgmUrl === character.bgmUrl &&
    modelUrl === character.stageModel?.modelUrl &&
    emotionAvatars === character.emotionAvatars
  ) {
    return character;
  }

  return {
    ...character,
    avatar,
    ...(bgmUrl !== character.bgmUrl ? { bgmUrl } : {}),
    ...(modelUrl !== character.stageModel?.modelUrl
      ? { stageModel: { ...character.stageModel!, modelUrl } }
      : {}),
    ...(emotionAvatars !== character.emotionAvatars ? { emotionAvatars } : {}),
  };
}

function transformMessage(message: ChatMessage, transform: MediaTransform): ChatMessage {
  const url = message.image?.url;
  if (!url) return message;
  const nextUrl = transform(url);
  return nextUrl === url ? message : { ...message, image: { ...message.image!, url: nextUrl } };
}

/**
 * 世界账本 flags 是模型 / 用户都能写的开放键值表，场景 BGM 就存在这里
 * （见 `bgmPlayer.resolveSceneBgmUrl` 读 sceneBgmUrl / sceneBgm / bgmUrl / bgm）。
 * 其中的字符串同样可能持有媒体引用 / data URL，必须和顶层字段一起沉降与收集。
 */
function transformWorldLedger(ledger: WorldLedger, transform: MediaTransform): WorldLedger {
  const flags = ledger.flags;
  if (!flags) return ledger;
  let changed = false;
  const nextFlags: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(flags)) {
    if (typeof value === 'string') {
      const mapped = transform(value);
      if (mapped !== value) changed = true;
      nextFlags[key] = mapped;
    } else {
      nextFlags[key] = value;
    }
  }
  return changed ? { ...ledger, flags: nextFlags } : ledger;
}

function transformSession(session: ChatSession, transform: MediaTransform): ChatSession {
  const messages = transformList(session.messages, (msg) => transformMessage(msg, transform));
  const worldState = session.worldState
    ? transformWorldLedger(session.worldState, transform)
    : session.worldState;
  if (messages === session.messages && worldState === session.worldState) return session;
  return { ...session, messages, ...(worldState !== session.worldState ? { worldState } : {}) };
}

function transformWorldbook(worldbook: Worldbook, transform: MediaTransform): Worldbook {
  if (!worldbook.bgmUrl) return worldbook;
  const bgmUrl = transform(worldbook.bgmUrl);
  return bgmUrl === worldbook.bgmUrl ? worldbook : { ...worldbook, bgmUrl };
}

function transformPersona(persona: UserPersona, transform: MediaTransform): UserPersona {
  const avatar = transform(persona.avatar);
  return avatar === persona.avatar ? persona : { ...persona, avatar };
}

function mapStateMedia<T extends Partial<PersistedState>>(state: T, transform: MediaTransform): T {
  const characters = transformList(state.characters, (c) => transformCharacter(c, transform));
  const worldbooks = transformList(state.worldbooks, (w) => transformWorldbook(w, transform));
  const personas = transformList(state.personas, (p) => transformPersona(p, transform));
  const sessions = transformList(state.sessions, (s) => transformSession(s, transform));

  if (
    characters === state.characters &&
    worldbooks === state.worldbooks &&
    personas === state.personas &&
    sessions === state.sessions
  ) {
    return state;
  }
  return { ...state, characters, worldbooks, personas, sessions };
}

function isSinkable(value: string, minLength: number): boolean {
  return value.startsWith('data:') && value.length >= minLength && !isMediaRef(value);
}

/** 存档里值得沉降的媒体原值（去重后），用于算差集与统计体积 */
export function collectMediaValues(
  state: Partial<PersistedState>,
  minLength = DEFAULT_MEDIA_SINK_MIN_LENGTH
): string[] {
  const seen = new Set<string>();
  mapStateMedia(state, (value) => {
    if (isSinkable(value, minLength)) seen.add(value);
    return value;
  });
  return [...seen];
}

/**
 * ── 引用收集（带对象级 WeakMap 缓存）─────────────────────
 * 大存档每次落盘都全量遍历一遍太贵；未变更的角色 / 会话 / 消息在不可变更新里
 * 仍是同一个对象引用，按对象缓存后，重复收集（当前态 + 上一次快照、多次回填）
 * 只扫真正变化过的那部分。缓存是 WeakMap，对象被回收时条目自动消失。
 */
const characterRefsCache = new WeakMap<Character, string[]>();
const worldbookRefsCache = new WeakMap<Worldbook, string[]>();
const personaRefsCache = new WeakMap<UserPersona, string[]>();
const sessionRefsCache = new WeakMap<ChatSession, string[]>();
const messageRefsCache = new WeakMap<ChatMessage, string[]>();
const worldLedgerRefsCache = new WeakMap<WorldLedger, string[]>();
const stateRefsCache = new WeakMap<Partial<PersistedState>, string[]>();

function pushMediaHash(hashes: string[], value: unknown): void {
  if (typeof value !== 'string') return;
  const hash = mediaRefHash(value);
  if (hash) hashes.push(hash);
}

function dedupeMediaHashes(hashes: string[]): string[] {
  return [...new Set(hashes)];
}

function cacheMediaRefs<T extends object>(
  cache: WeakMap<T, string[]>,
  key: T,
  hashes: string[]
): string[] {
  const refs = Object.freeze(dedupeMediaHashes(hashes)) as string[];
  cache.set(key, refs);
  return refs;
}

function collectCharacterMediaRefs(character: Character): string[] {
  const cached = characterRefsCache.get(character);
  if (cached) return cached;

  const hashes: string[] = [];
  pushMediaHash(hashes, character.avatar);
  pushMediaHash(hashes, character.bgmUrl);
  pushMediaHash(hashes, character.stageModel?.modelUrl);
  for (const value of Object.values(character.emotionAvatars ?? {})) {
    pushMediaHash(hashes, value);
  }
  return cacheMediaRefs(characterRefsCache, character, hashes);
}

function collectWorldbookMediaRefs(worldbook: Worldbook): string[] {
  const cached = worldbookRefsCache.get(worldbook);
  if (cached) return cached;

  const hashes: string[] = [];
  pushMediaHash(hashes, worldbook.bgmUrl);
  return cacheMediaRefs(worldbookRefsCache, worldbook, hashes);
}

function collectPersonaMediaRefs(persona: UserPersona): string[] {
  const cached = personaRefsCache.get(persona);
  if (cached) return cached;

  const hashes: string[] = [];
  pushMediaHash(hashes, persona.avatar);
  return cacheMediaRefs(personaRefsCache, persona, hashes);
}

function collectMessageMediaRefs(message: ChatMessage): string[] {
  const cached = messageRefsCache.get(message);
  if (cached) return cached;

  const hashes: string[] = [];
  pushMediaHash(hashes, message.image?.url);
  return cacheMediaRefs(messageRefsCache, message, hashes);
}

function collectWorldLedgerMediaRefs(ledger?: WorldLedger | null): string[] {
  // 账本缺失时没有可扫字段；返回普通空数组即可（调用方只读取 / 展开）
  if (!ledger) return [];
  const cached = worldLedgerRefsCache.get(ledger);
  if (cached) return cached;

  const hashes: string[] = [];
  for (const value of Object.values(ledger.flags ?? {})) {
    pushMediaHash(hashes, value);
  }
  return cacheMediaRefs(worldLedgerRefsCache, ledger, hashes);
}

function collectSessionMediaRefs(session: ChatSession): string[] {
  const cached = sessionRefsCache.get(session);
  if (cached) return cached;

  const hashes: string[] = [];
  for (const message of session.messages ?? []) {
    hashes.push(...collectMessageMediaRefs(message));
  }
  // 场景 BGM 等嵌套媒体字段：漏扫这里会让 GC 误删仍可播放的分片
  hashes.push(...collectWorldLedgerMediaRefs(session.worldState));
  return cacheMediaRefs(sessionRefsCache, session, hashes);
}

/** 存档里已写成引用的媒体哈希（去重），用于冷启动按需回填 */
export function collectMediaRefs(state: Partial<PersistedState>): string[] {
  const cached = stateRefsCache.get(state);
  if (cached) return cached;

  const hashes: string[] = [];
  for (const character of state.characters ?? []) {
    hashes.push(...collectCharacterMediaRefs(character));
  }
  for (const worldbook of state.worldbooks ?? []) {
    hashes.push(...collectWorldbookMediaRefs(worldbook));
  }
  for (const persona of state.personas ?? []) {
    hashes.push(...collectPersonaMediaRefs(persona));
  }
  for (const session of state.sessions ?? []) {
    hashes.push(...collectSessionMediaRefs(session));
  }

  const refs = Object.freeze(dedupeMediaHashes(hashes)) as string[];
  stateRefsCache.set(state, refs);
  return refs;
}

export interface MediaSinkOptions {
  /** 只有确认已经落进 OPFS 的哈希才剥离，避免出现「有引用没内容」的丢图 */
  canSink: (hash: string) => boolean;
  minLength?: number;
}

export interface MediaSinkResult {
  state: PersistedState;
  /** 本次被换成引用的媒体条数 */
  refCount: number;
  /** 尚未确认落盘的新媒体（hash → data URL） */
  discovered: Record<string, string>;
}

export function sinkMediaInState(
  state: PersistedState,
  options: MediaSinkOptions
): MediaSinkResult {
  const minLength = options.minLength ?? DEFAULT_MEDIA_SINK_MIN_LENGTH;
  const discovered: Record<string, string> = {};
  let refCount = 0;

  const next = mapStateMedia(state, (value) => {
    if (!isSinkable(value, minLength)) return value;
    const hash = hashMediaValue(value);
    if (!options.canSink(hash)) {
      discovered[hash] = value;
      return value;
    }
    refCount += 1;
    return `${MEDIA_REF_PREFIX}${hash}`;
  });

  return { state: next, refCount, discovered };
}

export function expandMediaInState<T extends Partial<PersistedState>>(
  state: T,
  pool: Record<string, string>
): T {
  if (Object.keys(pool).length === 0) {
    // 没有媒体池时只做一次引用扫描，避免无谓克隆
    const hasRef = collectMediaRefs(state).length > 0;
    if (!hasRef) return state;
  }
  return mapStateMedia(state, (value) => {
    const hash = mediaRefHash(value);
    return hash ? pool[hash] ?? value : value;
  });
}
