import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG, FALLBACK_PERSONA } from '../data/defaults.ts';
import type { PersistedState } from '../store/useAppStore.ts';
import type { ChatSession, SessionSummary } from '../types/index.ts';
import { ensureApiProfiles } from './apiProfiles.ts';
import { isLocalBaseUrl } from './llmClient.ts';
import { normalizeSummary } from './sessionMemory.ts';
import { mergeSessionFacts } from './memory/factStore.ts';
import { aeadOpenAsync, aeadSealAsync } from './workerBridge.ts';
import { uid } from './id.ts';
import { inheritApiSecrets, inheritMediaSecrets, stripStateSecrets } from './syncSecrets.ts';
import type { SyncDelta, SyncManifest } from './syncDelta.ts';
import { dedupeStateMedia } from './syncMediaDedup.ts';

export interface SyncBundle {
  schemaVersion: 2;
  exportedAt: number;
  includesImages: boolean;
  state: PersistedState;
  mediaPool?: Record<string, string>; // 仅对端缺失的媒体分片（hash → data URL）
}

/** 构建全量包时的可选去重参数（配对同步按对端已知哈希裁剪重复媒体） */
export type BuildSyncBundleOptions = {
  remoteMediaHashes?: ReadonlySet<string>; // 对端已持有；命中的 data URL 换成 media:// 引用
  mediaPool?: Record<string, string>; // 本机可补传的媒体池（对端缺失的引用）
};

/** v0.3.7 起同一加密通道同时承载全量包与增量包；旧包不带 format，天然向后兼容。 */
export type SyncPayload = SyncBundle | SyncDelta;

export function isSyncDeltaPayload(value: unknown): value is SyncDelta {
  if (!value || typeof value !== 'object') return false;
  return (value as { format?: unknown }).format === 'starlore-sync-delta';
}

export type SyncImportMode = 'overwrite' | 'merge';

export interface SyncImportOptions {
  mode: SyncImportMode;
  /** 合并模式下是否保留本机的 API / 生图 / 语音配置（默认 false，即使用导入端配置） */
  keepLocalConfig?: boolean;
}

export interface SyncBundleSummary {
  characters: number;
  worldbooks: number;
  personas: number;
  sessions: number;
  messages: number;
  images: number;
  summaries: number;
  exportedAt?: number;
  includesImages: boolean;
  isLocalApi: boolean;
  apiBaseUrl: string;
}

function stripSessionImages(sessions: ChatSession[]): ChatSession[] {
  return sessions.map((sess) => ({
    ...sess,
    messages: sess.messages.map((msg) => {
      if (!msg.image) return msg;
      const { image: _dropped, ...rest } = msg;
      return rest;
    }),
  }));
}

export function buildSyncBundle(
  state: PersistedState,
  includeImages = true,
  options?: BuildSyncBundleOptions
): SyncBundle {
  // 同步码可能被贴到群里：先把接口凭据清空，接收端再用本机已有的补回来
  const stripped = stripStateSecrets(state);
  const normalizedState: PersistedState = includeImages
    ? stripped
    : { ...stripped, sessions: stripSessionImages(stripped.sessions) };
  const deduped = options?.remoteMediaHashes ? dedupeStateMedia(normalizedState, options.remoteMediaHashes) : null;
  const bundle: SyncBundle = {
    schemaVersion: 2,
    exportedAt: Date.now(),
    includesImages: includeImages,
    state: deduped ? deduped.state : normalizedState,
  };
  if (options?.mediaPool && Object.keys(options.mediaPool).length) bundle.mediaPool = options.mediaPool;
  return bundle;
}

function normalizePersistedState(raw: Partial<PersistedState>): PersistedState | null {
  if (!raw || !Array.isArray(raw.characters) || !raw.characters.length || !Array.isArray(raw.sessions) || !raw.sessions.length) {
    return null;
  }
  return {
    characters: raw.characters,
    worldbooks: Array.isArray(raw.worldbooks) ? raw.worldbooks : [],
    personas: Array.isArray(raw.personas) && raw.personas.length ? raw.personas : [FALLBACK_PERSONA],
    sessions: raw.sessions,
    summaries: Array.isArray(raw.summaries)
      ? raw.summaries
          .map((s) => normalizeSummary(s))
          .filter((s): s is SessionSummary => !!s)
      : [],
    activeSessionId: raw.activeSessionId || raw.sessions[0].id,
    apiConfig: ensureApiProfiles({ ...DEFAULT_API_CONFIG, ...(raw.apiConfig || {}) }),
    mediaConfig: {
      image: { ...DEFAULT_MEDIA_CONFIG.image, ...(raw.mediaConfig?.image || {}) },
      voice: { ...DEFAULT_MEDIA_CONFIG.voice, ...(raw.mediaConfig?.voice || {}) },
    },
    balance: raw.balance ?? null,
    textRules: Array.isArray(raw.textRules) ? raw.textRules : [],
    actionBarPrefs: raw.actionBarPrefs,
    extensions: Array.isArray(raw.extensions) ? raw.extensions : [],
    seededPresetIds: Array.isArray(raw.seededPresetIds) ? raw.seededPresetIds : [],
  };
}

function normalizeMediaPool(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (typeof v === 'string') out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * 增量包归一化：字段缺失一律按空集合处理，保证 applySyncDelta 不会因脏字段抛错。
 * 空增量（本次没有任何变更）是合法载荷，合并后即为无操作。
 */
export function normalizeDeltaPayload(raw: unknown): SyncDelta | null {
  if (!isSyncDeltaPayload(raw)) return null;
  const rec = raw as unknown as Record<string, unknown>;
  return {
    schemaVersion: 2,
    format: 'starlore-sync-delta',
    exportedAt: typeof rec.exportedAt === 'number' ? rec.exportedAt : Date.now(),
    baseCreatedAt: typeof rec.baseCreatedAt === 'number' ? rec.baseCreatedAt : null,
    includesImages: rec.includesImages !== false,
    sessions: asArray<ChatSession>(rec.sessions),
    deletedSessionIds: asArray<string>(rec.deletedSessionIds),
    characters: asArray(rec.characters),
    deletedCharacterIds: asArray<string>(rec.deletedCharacterIds),
    worldbooks: asArray(rec.worldbooks),
    deletedWorldbookIds: asArray<string>(rec.deletedWorldbookIds),
    personas: asArray(rec.personas),
    deletedPersonaIds: asArray<string>(rec.deletedPersonaIds),
    summaries: asArray(rec.summaries),
    deletedSummaryIds: asArray<string>(rec.deletedSummaryIds),
    textRules: asArray(rec.textRules),
    deletedTextRuleIds: asArray<string>(rec.deletedTextRuleIds),
    extensions: asArray(rec.extensions),
    deletedExtensionIds: asArray<string>(rec.deletedExtensionIds),
    activeSessionId: typeof rec.activeSessionId === 'string' ? rec.activeSessionId : undefined,
    ...(normalizeMediaPool(rec.mediaPool) ? { mediaPool: normalizeMediaPool(rec.mediaPool) } : {}),
  };
}

export type SyncPayloadParseResult =
  | { ok: true; payload: SyncPayload }
  | { ok: false; error: string };

/** 统一解析：自动识别增量包 / 全量包 / 旧版裸状态 JSON */
export function parseSyncPayload(rawText: string): SyncPayloadParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : '解析 JSON 失败' };
  }

  if (isSyncDeltaPayload(parsed)) {
    const delta = normalizeDeltaPayload(parsed);
    if (!delta) {
      return { ok: false, error: '增量同步包格式不正确' };
    }
    return { ok: true, payload: delta };
  }

  const rec = (parsed ?? {}) as Record<string, unknown>;
  if ((rec.schemaVersion === 2 || 'version' in rec) && rec.state && typeof rec.state === 'object') {
    const state = normalizePersistedState(rec.state as Partial<PersistedState>);
    if (!state) {
      return { ok: false, error: '同步包格式不完整，缺少角色或存档数据' };
    }
    return {
      ok: true,
      payload: {
        schemaVersion: 2,
        exportedAt: typeof rec.exportedAt === 'number' ? rec.exportedAt : Date.now(),
        includesImages: rec.includesImages !== false,
        state,
        // 全量包携带的「对端缺失媒体分片」必须原样保留，否则 media:// 引用在接收端会悬空
        ...(normalizeMediaPool(rec.mediaPool) ? { mediaPool: normalizeMediaPool(rec.mediaPool) } : {}),
      },
    };
  }

  const legacyState = normalizePersistedState(rec as Partial<PersistedState>);
  if (!legacyState) {
    return { ok: false, error: 'JSON 格式不完整，缺少角色或存档数据' };
  }
  return {
    ok: true,
    payload: {
      schemaVersion: 2,
      exportedAt: Date.now(),
      includesImages: true,
      state: legacyState,
    },
  };
}

export function parseSyncInput(
  rawText: string
): { ok: true; bundle: SyncBundle } | { ok: false; error: string } {
  const parsed = parseSyncPayload(rawText);
  if (!parsed.ok) return parsed;
  if (isSyncDeltaPayload(parsed.payload)) {
    return { ok: false, error: '这是增量同步包，请用「多端数据互通」的导入流程处理' };
  }
  return { ok: true, bundle: parsed.payload };
}

export function summarizeSyncBundle(bundle: SyncBundle): SyncBundleSummary {
  const { state } = bundle;
  let messages = 0;
  let images = 0;
  for (const s of state.sessions) {
    messages += s.messages.length;
    for (const m of s.messages) {
      if (m.image) images += 1;
    }
  }
  const apiBaseUrl = state.apiConfig?.baseUrl || '';
  return {
    characters: state.characters.length,
    worldbooks: state.worldbooks.length,
    personas: state.personas.length,
    sessions: state.sessions.length,
    messages,
    images,
    summaries: state.summaries.length,
    exportedAt: bundle.exportedAt,
    includesImages: bundle.includesImages,
    isLocalApi: !!apiBaseUrl && isLocalBaseUrl(apiBaseUrl),
    apiBaseUrl,
  };
}

function mergeById<T extends { id: string }>(
  current: T[],
  incoming: T[],
  pick: (a: T, b: T) => T
): T[] {
  const map = new Map<string, T>();
  for (const item of current) map.set(item.id, item);
  for (const item of incoming) {
    const existing = map.get(item.id);
    map.set(item.id, existing ? pick(existing, item) : item);
  }
  return Array.from(map.values());
}

export function mergePersistedState(
  current: PersistedState,
  incoming: PersistedState,
  options: SyncImportOptions
): PersistedState {
  if (options.mode === 'overwrite') {
    return incoming;
  }

  const characters = mergeById(current.characters, incoming.characters, (a, b) =>
    (b.lastSeenAt ?? b.createdAt) >= (a.lastSeenAt ?? a.createdAt) ? b : a
  );
  const pickNewerEntity = <T extends object>(a: T, b: T): T => {
    const recA = a as { updatedAt?: number; createdAt?: number };
    const recB = b as { updatedAt?: number; createdAt?: number };
    const timeA = recA.updatedAt ?? recA.createdAt ?? 0;
    const timeB = recB.updatedAt ?? recB.createdAt ?? 0;
    return timeB >= timeA ? b : a;
  };
  const worldbooks = mergeById(current.worldbooks, incoming.worldbooks, pickNewerEntity);
  const personas = mergeById(current.personas, incoming.personas, pickNewerEntity);
  const extensions = mergeById(
    current.extensions ?? [],
    incoming.extensions ?? [],
    pickNewerEntity
  );
  const seededPresetIds = Array.from(
    new Set([...(current.seededPresetIds ?? []), ...(incoming.seededPresetIds ?? [])])
  );
  const summaries = mergeById(current.summaries, incoming.summaries, (a, b) =>
    b.createdAt >= a.createdAt ? b : a
  );

  // 剧情存档合并：同 ID 若两边都有不同消息进度，保留较新者并把较旧者另存为副本，防止丢剧情
  const sessionMap = new Map<string, ChatSession>();
  for (const s of current.sessions) sessionMap.set(s.id, s);

  const conflictCopies: ChatSession[] = [];
  for (const inc of incoming.sessions) {
    const cur = sessionMap.get(inc.id);
    if (!cur) {
      sessionMap.set(inc.id, inc);
      continue;
    }
    const sameLength = cur.messages.length === inc.messages.length;
    const sameLastId =
      cur.messages[cur.messages.length - 1]?.id === inc.messages[inc.messages.length - 1]?.id;
    const curTime = cur.updatedAt || 0;
    const incTime = inc.updatedAt || 0;
    // 两边都带事实账本时按时间戳/主体合并，避免同步把旧端事实整批丢掉
    const sharedFacts =
      cur.memoryFacts?.length && inc.memoryFacts?.length
        ? { memoryFacts: mergeSessionFacts(cur.memoryFacts, inc.memoryFacts) }
        : {};

    if (sameLength && sameLastId) {
      sessionMap.set(inc.id, { ...(incTime >= curTime ? inc : cur), ...sharedFacts });
    } else {
      const winner = { ...(incTime >= curTime ? inc : cur), ...sharedFacts };
      const loser = { ...(incTime >= curTime ? cur : inc), ...sharedFacts };
      sessionMap.set(inc.id, winner);
      conflictCopies.push({
        ...loser,
        id: uid('sess'),
        title: `${loser.title} (同步副本)`,
      });
    }
  }

  const sessions = [...Array.from(sessionMap.values()), ...conflictCopies].sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  );

  const keepConfig = !!options.keepLocalConfig;

  return {
    characters,
    worldbooks,
    personas,
    sessions,
    summaries,
    activeSessionId: sessions.some((s) => s.id === current.activeSessionId)
      ? current.activeSessionId
      : incoming.activeSessionId || sessions[0].id,
    // 同步包里的凭据已在导出时清空：这里用本机同配置档的密钥补回来，
    // 既不会把 key 传出去，也不会因为接收别人的包把自己本机的 key 抹掉
    apiConfig: keepConfig ? current.apiConfig : inheritApiSecrets(incoming.apiConfig, current.apiConfig),
    mediaConfig: keepConfig
      ? current.mediaConfig
      : inheritMediaSecrets(incoming.mediaConfig, current.mediaConfig),
    balance: keepConfig ? current.balance : incoming.balance,
    textRules: keepConfig ? current.textRules : incoming.textRules,
    actionBarPrefs: keepConfig ? current.actionBarPrefs : incoming.actionBarPrefs,
    extensions,
    seededPresetIds,
  };
}

// ── 二进制压缩 + Base64url + AES-GCM 端到端加密 ──────────────────────────────

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function compressBytes(
  raw: Uint8Array,
  format: 'gzip' | 'deflate-raw'
): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持原生压缩流 (CompressionStream)');
  }
  const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream(format));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

async function decompressBytes(
  compressed: Uint8Array,
  format: 'gzip' | 'deflate-raw'
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持原生解压流 (DecompressionStream)');
  }
  const stream = new Blob([compressed as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream(format));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * 打包格式：[方案字节][12 字节 nonce][密文 || 16 字节 tag]，整体 base64url。
 *
 * 方案 2 = ChaCha20-Poly1305（纯 JS，http 下也能用）。
 * 之所以不用 `crypto.subtle` 的 AES-GCM：它只在安全上下文存在，而线上是
 * `http://IP/rp/`，会直接不可用；纯 JS 实现与 Node/OpenSSL 交叉验证过。
 */
const SCHEME_CHACHA = 2;
const NONCE_BYTES = 12;
const KEY_BYTES = 32;

/**
 * 加密打包：密文格式与 v0.3.6 完全一致（同一方案字节 + nonce + 明文 JSON），
 * 只是明文从「全量包」放宽为「同步载荷」，因此旧版客户端仍可解出全量包。
 */
export async function encryptAndPackPayload(payload: SyncPayload): Promise<{
  payload: string;
  keyStr: string;
}> {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  const hasCompression = typeof CompressionStream !== 'undefined';
  const compressed = hasCompression ? await compressBytes(jsonBytes, 'gzip') : jsonBytes;

  // 1 字节标记是否 gzip 压缩，再进行 AEAD 加密
  const plainWithFlag = new Uint8Array(1 + compressed.length);
  plainWithFlag[0] = hasCompression ? 1 : 0;
  plainWithFlag.set(compressed, 1);

  const rawKey = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = await aeadSealAsync(rawKey, nonce, plainWithFlag); // 大密文走 Worker，小载荷 bridge 内同步直算

  const packed = new Uint8Array(1 + NONCE_BYTES + sealed.length);
  packed[0] = SCHEME_CHACHA;
  packed.set(nonce, 1);
  packed.set(sealed, 1 + NONCE_BYTES);

  return {
    payload: bytesToBase64Url(packed),
    keyStr: bytesToBase64Url(rawKey),
  };
}

export async function unpackAndDecryptPayload(
  payload: string,
  keyStr: string
): Promise<SyncPayload> {
  const packed = base64UrlToBytes(payload);
  if (packed.length < 1 + NONCE_BYTES + 16) {
    throw new Error('同步包数据损坏或格式不正确');
  }
  const scheme = packed[0];
  if (scheme !== SCHEME_CHACHA) {
    throw new Error('同步包使用了不支持的加密方案，请升级到最新版本');
  }
  const nonce = packed.subarray(1, 1 + NONCE_BYTES);
  const sealed = packed.subarray(1 + NONCE_BYTES);
  const rawKey = base64UrlToBytes(keyStr);
  if (rawKey.length !== KEY_BYTES) {
    throw new Error('同步码里的密钥长度不对，可能复制时截断了');
  }

  const plainWithFlag = await aeadOpenAsync(rawKey, nonce, sealed);
  if (!plainWithFlag) {
    throw new Error('解密失败：同步码与数据不匹配（密钥被截断或内容被改动）');
  }
  const flag = plainWithFlag[0];
  const body = plainWithFlag.subarray(1);

  const jsonBytes = flag === 1 ? await decompressBytes(body, 'gzip') : body;
  const jsonStr = new TextDecoder().decode(jsonBytes);
  const parsed = parseSyncPayload(jsonStr);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed.payload;
}

/** 兼容入口：只接受全量包（旧调用方语义不变），遇到增量包时提示升级 */
export async function unpackAndDecryptBundle(
  payload: string,
  keyStr: string
): Promise<SyncBundle> {
  const result = await unpackAndDecryptPayload(payload, keyStr);
  if (isSyncDeltaPayload(result)) {
    throw new Error('这是增量同步包，请升级到 v0.3.7 或以上版本后再导入');
  }
  return result;
}

/** 兼容入口：全量包加密（内部与增量包共用同一条加密通道） */
export const encryptAndPackBundle = encryptAndPackPayload;

/** 纯离线压缩码（无需中转服务，适合不含配图的轻量迁移） */
export async function encodeOfflineSyncCode(bundle: SyncBundle): Promise<string> {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(bundle));
  const compressed = await compressBytes(jsonBytes, 'deflate-raw');
  return `SL1:${bytesToBase64Url(compressed)}`;
}

export async function decodeOfflineSyncCode(code: string): Promise<SyncBundle> {
  const trimmed = code.trim();
  if (!trimmed.startsWith('SL1:')) {
    throw new Error('不是有效的离线压缩码（应以 SL1: 开头）');
  }
  const compressed = base64UrlToBytes(trimmed.slice(4));
  const jsonBytes = await decompressBytes(compressed, 'deflate-raw');
  const jsonStr = new TextDecoder().decode(jsonBytes);
  const parsed = parseSyncInput(jsonStr);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed.bundle;
}

// ── 同步基准（增量基线）本地持久化（按「中转通道」维度，留空代表局域网内置中转）──

const SYNC_BASELINE_PREFIX = 'starlore.sync.baseline.v2:';

export function syncBaselineStorageKey(relayUrl: string): string {
  const normalized = (relayUrl || '').trim().replace(/\/+$/, '').toLowerCase();
  return `${SYNC_BASELINE_PREFIX}${normalized || 'lan-relay'}`;
}

/** 受限环境（Node 单测、隐私模式）下 localStorage 可能不可用，一律降级为「无基准」 */
function getBaselineStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isSyncManifestLike(value: unknown): value is SyncManifest {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.schemaVersion === 2 &&
    typeof rec.createdAt === 'number' &&
    !!rec.sessions &&
    typeof rec.sessions === 'object'
  );
}

export function loadSyncBaseline(relayUrl: string): SyncManifest | null {
  const storage = getBaselineStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(syncBaselineStorageKey(relayUrl));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isSyncManifestLike(parsed)) {
      storage.removeItem(syncBaselineStorageKey(relayUrl));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveSyncBaseline(relayUrl: string, manifest: SyncManifest): boolean {
  const storage = getBaselineStorage();
  if (!storage) return false;
  try {
    storage.setItem(syncBaselineStorageKey(relayUrl), JSON.stringify(manifest));
    return true;
  } catch {
    // 配额写满时不要让同步整体失败，只是下次退回全量
    return false;
  }
}

export function clearSyncBaseline(relayUrl: string): boolean {
  const storage = getBaselineStorage();
  if (!storage) return false;
  try {
    storage.removeItem(syncBaselineStorageKey(relayUrl));
    return true;
  } catch {
    return false;
  }
}
