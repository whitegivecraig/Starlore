import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG, PRESET_PERSONAS } from '../data/presets.ts';
import type { PersistedState } from '../store/useAppStore.ts';
import type { ChatSession, SessionSummary } from '../types/index.ts';
import { isLocalBaseUrl } from './llmClient.ts';
import { normalizeSummary } from './sessionMemory.ts';
import { aeadOpen, aeadSeal } from './chacha.ts';
import { uid } from './id.ts';

export interface SyncBundle {
  schemaVersion: 2;
  exportedAt: number;
  includesImages: boolean;
  state: PersistedState;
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

export function buildSyncBundle(state: PersistedState, includeImages = true): SyncBundle {
  const normalizedState: PersistedState = includeImages
    ? state
    : {
        ...state,
        sessions: stripSessionImages(state.sessions),
      };

  return {
    schemaVersion: 2,
    exportedAt: Date.now(),
    includesImages: includeImages,
    state: normalizedState,
  };
}

function normalizePersistedState(raw: Partial<PersistedState>): PersistedState | null {
  if (!raw || !Array.isArray(raw.characters) || !raw.characters.length || !Array.isArray(raw.sessions) || !raw.sessions.length) {
    return null;
  }
  return {
    characters: raw.characters,
    worldbooks: Array.isArray(raw.worldbooks) ? raw.worldbooks : [],
    personas: Array.isArray(raw.personas) && raw.personas.length ? raw.personas : PRESET_PERSONAS,
    sessions: raw.sessions,
    summaries: Array.isArray(raw.summaries)
      ? raw.summaries
          .map((s) => normalizeSummary(s))
          .filter((s): s is SessionSummary => !!s)
      : [],
    activeSessionId: raw.activeSessionId || raw.sessions[0].id,
    apiConfig: { ...DEFAULT_API_CONFIG, ...(raw.apiConfig || {}) },
    mediaConfig: {
      image: { ...DEFAULT_MEDIA_CONFIG.image, ...(raw.mediaConfig?.image || {}) },
      voice: { ...DEFAULT_MEDIA_CONFIG.voice, ...(raw.mediaConfig?.voice || {}) },
    },
    balance: raw.balance ?? null,
    textRules: Array.isArray(raw.textRules) ? raw.textRules : [],
    extensions: Array.isArray(raw.extensions) ? raw.extensions : [],
    seededPresetIds: Array.isArray(raw.seededPresetIds) ? raw.seededPresetIds : [],
  };
}

export function parseSyncInput(
  rawText: string
): { ok: true; bundle: SyncBundle } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (parsed && parsed.schemaVersion === 2 && parsed.state && typeof parsed.state === 'object') {
      const state = normalizePersistedState(parsed.state as Partial<PersistedState>);
      if (!state) {
        return { ok: false, error: '同步包格式不完整，缺少角色或存档数据' };
      }
      return {
        ok: true,
        bundle: {
          schemaVersion: 2,
          exportedAt: typeof parsed.exportedAt === 'number' ? parsed.exportedAt : Date.now(),
          includesImages: parsed.includesImages !== false,
          state,
        },
      };
    }

    const legacyState = normalizePersistedState(parsed as Partial<PersistedState>);
    if (!legacyState) {
      return { ok: false, error: 'JSON 格式不完整，缺少角色或存档数据' };
    }
    return {
      ok: true,
      bundle: {
        schemaVersion: 2,
        exportedAt: Date.now(),
        includesImages: true,
        state: legacyState,
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : '解析 JSON 失败' };
  }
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
  const worldbooks = mergeById(current.worldbooks, incoming.worldbooks, (_a, b) => b);
  const personas = mergeById(current.personas, incoming.personas, (_a, b) => b);
  const extensions = mergeById(
    current.extensions ?? [],
    incoming.extensions ?? [],
    (_a, b) => b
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

    if (sameLength && sameLastId) {
      sessionMap.set(inc.id, incTime >= curTime ? inc : cur);
    } else {
      const winner = incTime >= curTime ? inc : cur;
      const loser = incTime >= curTime ? cur : inc;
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
    apiConfig: keepConfig ? current.apiConfig : incoming.apiConfig,
    mediaConfig: keepConfig ? current.mediaConfig : incoming.mediaConfig,
    balance: keepConfig ? current.balance : incoming.balance,
    textRules: keepConfig ? current.textRules : incoming.textRules,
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

export async function encryptAndPackBundle(bundle: SyncBundle): Promise<{
  payload: string;
  keyStr: string;
}> {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(bundle));
  const hasCompression = typeof CompressionStream !== 'undefined';
  const compressed = hasCompression ? await compressBytes(jsonBytes, 'gzip') : jsonBytes;

  // 1 字节标记是否 gzip 压缩，再进行 AEAD 加密
  const plainWithFlag = new Uint8Array(1 + compressed.length);
  plainWithFlag[0] = hasCompression ? 1 : 0;
  plainWithFlag.set(compressed, 1);

  const rawKey = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = aeadSeal(rawKey, nonce, plainWithFlag);

  const packed = new Uint8Array(1 + NONCE_BYTES + sealed.length);
  packed[0] = SCHEME_CHACHA;
  packed.set(nonce, 1);
  packed.set(sealed, 1 + NONCE_BYTES);

  return {
    payload: bytesToBase64Url(packed),
    keyStr: bytesToBase64Url(rawKey),
  };
}

export async function unpackAndDecryptBundle(
  payload: string,
  keyStr: string
): Promise<SyncBundle> {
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

  const plainWithFlag = aeadOpen(rawKey, nonce, sealed);
  if (!plainWithFlag) {
    throw new Error('解密失败：同步码与数据不匹配（密钥被截断或内容被改动）');
  }
  const flag = plainWithFlag[0];
  const body = plainWithFlag.subarray(1);

  const jsonBytes = flag === 1 ? await decompressBytes(body, 'gzip') : body;
  const jsonStr = new TextDecoder().decode(jsonBytes);
  const parsed = parseSyncInput(jsonStr);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed.bundle;
}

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
