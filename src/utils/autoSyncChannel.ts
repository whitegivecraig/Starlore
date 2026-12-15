/**
 * 多端自动同步 · 一次配对 + 独立槽位异步/准实时通道
 *
 * 复用既有密文中转的 `PUT /sync/R<pairId>#d/<deviceId>` 与 `GET /index?prefix=R<pairId>#d/`：
 * - 每台已配对设备只写自己的 `#d/<deviceId>` 槽位，绝不覆盖对端写入；
 * - 双方在线时 10s 轮询 + 切回前台准实时拉取；一方离线时写在中转上异步接力（7 天有效）；
 * - 载荷使用 ChaCha20-Poly1305 端到端加密（密钥仅存本机配对记录，绝不落服务端明文），
 *   拉取后默认按「智能合并 + 保留本机 API/语音设置」合入。
 */

import type { PersistedState } from '../store/useAppStore.ts';
import { uid } from './id.ts';
// 只用基元层：邀请码与密文封装，不把整份房间协议拉进主包
import {
  createRoomInvitation,
  parseRoomInvitation,
  sealRoomPayload,
  unpackRoomPayload,
} from './roomShared.ts';
import type { RoomTransport } from './roomTransport.ts';
import { buildSyncBundle, type SyncBundle } from './syncBundle.ts';
import { collectMediaRefs } from './mediaVault.ts';
import {
  dedupeSyncBundleMedia,
  loadOpfsMediaPool,
  restoreMediaRefs,
} from './syncMediaDedup.ts';

export const PAIR_INVITATION_PREFIX = 'SLP-';
export const DEVICE_SLOT_PREFIX = '#d/';
const STORAGE_KEY = 'starlore:auto-sync-pair:v1';

export interface AutoSyncPairRecord {
  pairId: string;
  keyStr: string;
  deviceId: string;
  deviceName: string;
  enabled: boolean;
  includeImages: boolean;
  relayUrl?: string;
  lastPushAt?: number;
  lastPullAt?: number;
  lastPushedSig?: string;
  /** 每个对端设备最近一次已合并的 envelope.updatedAt */
  peerWatermarks: Record<string, number>;
  /** 每个对端设备最近一次声明持有的媒体哈希（用于裁剪重复媒体） */
  peerMediaHashes?: Record<string, string[]>;
}

export interface AutoSyncEnvelope {
  format: 'starlore-auto-sync-slot';
  version: 1;
  pairId: string;
  deviceId: string;
  deviceName: string;
  updatedAt: number;
  bundle: SyncBundle;
  /** 发送端当前持有的 `media://sha256/<hash>` 清单，供对端去重 */
  mediaHashes?: string[];
}

export interface PulledPeerSlot {
  peerDeviceId: string;
  peerDeviceName: string;
  updatedAt: number;
  bundle: SyncBundle;
  /** 对端本次声明的媒体哈希清单（旧版对端没有该字段） */
  mediaHashes?: string[];
}

export function createPairInvitation(): { pairId: string; keyStr: string; code: string } {
  const { roomId, keyStr } = createRoomInvitation();
  return { pairId: roomId, keyStr, code: `${PAIR_INVITATION_PREFIX}${roomId}.${keyStr}` };
}

export function parsePairInvitation(raw: string): { pairId: string; keyStr: string } | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(PAIR_INVITATION_PREFIX)) return null;
  const parsed = parseRoomInvitation(`RM-${trimmed.slice(PAIR_INVITATION_PREFIX.length)}`);
  if (!parsed) return null;
  return { pairId: parsed.roomId, keyStr: parsed.keyStr };
}

export function deviceSyncSlotKey(pairId: string, deviceId: string): string {
  return `R${pairId}${DEVICE_SLOT_PREFIX}${deviceId}`;
}

export function parseDeviceSyncSlotKey(
  key: string
): { pairId: string; deviceId: string } | null {
  if (!key.startsWith('R')) return null;
  const idx = key.indexOf(DEVICE_SLOT_PREFIX);
  if (idx <= 1) return null;
  const pairId = key.slice(1, idx);
  if (!/^[A-Z0-9]{4,32}$/.test(pairId)) return null;
  const deviceId = key.slice(idx + DEVICE_SLOT_PREFIX.length);
  if (!deviceId || deviceId.includes('/')) return null;
  return { pairId, deviceId };
}

export function detectDefaultDeviceName(): string {
  if (typeof navigator === 'undefined') return '本机设备';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android 手机';
  if (/iPhone|iPad/i.test(ua)) return 'iOS 设备';
  if (/Windows/i.test(ua)) return 'Windows 电脑';
  if (/Mac/i.test(ua)) return 'Mac 电脑';
  return 'Web 浏览器';
}

export function computeStateSignature(state: PersistedState): string {
  const sessPart = state.sessions
    .map((s) => `${s.id}:${s.updatedAt || 0}:${s.messages.length}:${s.messages[s.messages.length - 1]?.id || ''}`)
    .join(',');
  const charPart = state.characters
    .map((c) => `${c.id}:${c.lastSeenAt ?? c.createdAt ?? 0}:${c.name}`)
    .join(',');
  const wbPart = state.worldbooks
    .map((w) => `${w.id}:${w.entries.length}:${w.name}`)
    .join(',');
  const personaPart = state.personas.map((p) => `${p.id}:${p.name}`).join(',');
  const sumPart = state.summaries.map((s) => s.id).join(',');
  const extPart = (state.extensions ?? []).map((e) => `${e.id}:${e.updatedAt ?? 0}`).join(',');
  return `${sessPart}|${charPart}|${wbPart}|${personaPart}|${sumPart}|${extPart}`;
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

const pairListeners = new Set<() => void>();
let cachedPairRaw: string | null | undefined;
let cachedPairObj: AutoSyncPairRecord | null = null;

function notifyPairListeners(): void {
  cachedPairRaw = undefined;
  for (const fn of pairListeners) fn();
}

export function subscribeAutoSyncPair(fn: () => void): () => void {
  pairListeners.add(fn);
  return () => {
    pairListeners.delete(fn);
  };
}

export function loadAutoSyncPair(): AutoSyncPairRecord | null {
  const storage = safeLocalStorage();
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (raw === cachedPairRaw) return cachedPairObj;
  cachedPairRaw = raw;
  if (!raw) {
    cachedPairObj = null;
    return null;
  }
  try {
    const rec = JSON.parse(raw) as AutoSyncPairRecord;
    if (
      !rec ||
      typeof rec.pairId !== 'string' ||
      typeof rec.keyStr !== 'string' ||
      typeof rec.deviceId !== 'string'
    ) {
      cachedPairObj = null;
      return null;
    }
    cachedPairObj = {
      ...rec,
      enabled: rec.enabled !== false,
      includeImages: rec.includeImages !== false,
      peerWatermarks: rec.peerWatermarks && typeof rec.peerWatermarks === 'object'
        ? rec.peerWatermarks
        : {},
      peerMediaHashes:
        rec.peerMediaHashes && typeof rec.peerMediaHashes === 'object' &&
        Object.values(rec.peerMediaHashes).every((v) => Array.isArray(v))
          ? rec.peerMediaHashes
          : undefined,
    };
    return cachedPairObj;
  } catch {
    cachedPairObj = null;
    return null;
  }
}

export function saveAutoSyncPair(record: AutoSyncPairRecord): void {
  const storage = safeLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // 忽略配额错误
  }
  notifyPairListeners();
}

export function clearAutoSyncPair(): void {
  const storage = safeLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // 忽略
  }
  notifyPairListeners();
}

export function createPairRecord(input: {
  pairId: string;
  keyStr: string;
  relayUrl?: string;
  deviceName?: string;
  includeImages?: boolean;
}): AutoSyncPairRecord {
  const cleanId = uid('dev').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 24);
  return {
    pairId: input.pairId,
    keyStr: input.keyStr,
    deviceId: cleanId,
    deviceName: input.deviceName?.trim() || detectDefaultDeviceName(),
    enabled: true,
    includeImages: input.includeImages !== false,
    relayUrl: input.relayUrl?.trim().replace(/\/+$/, '') || undefined,
    peerWatermarks: {},
  };
}

/** 汇总所有对端已声明的媒体哈希；旧记录没有任何条目时返回 null（按原样全量内嵌） */
function mergeKnownPeerMediaHashes(record?: Record<string, string[]>): Set<string> | null {
  if (!record) return null;
  const union = new Set<string>();
  let found = false;
  for (const hashes of Object.values(record)) {
    if (!Array.isArray(hashes)) continue;
    found = true;
    for (const hash of hashes) if (typeof hash === 'string' && hash) union.add(hash);
  }
  return found ? union : null;
}

/** 把本机最新快照密封写入自己的 `#d/<deviceId>` 槽位；含图超限时自动降级为纯文字 */
export async function pushDeviceSyncSlot(input: {
  pair: AutoSyncPairRecord;
  state: PersistedState;
  transport: RoomTransport;
  now?: number;
  maxSealedBytes?: number;
}): Promise<{ pushedAt: number; signature: string; downgradedNoImages: boolean }> {
  const { pair, state, transport } = input;
  const rawNow = input.now ?? Date.now();
  // 单调递增：即使本机时钟偶发回拨，也能保证对端 watermark 正常推进
  const now = Math.max((pair.lastPushAt ?? 0) + 1, rawNow);
  const signature = computeStateSignature(state);
  const limit = input.maxSealedBytes ?? 11 * 1024 * 1024;

  const knownPeerHashes = mergeKnownPeerMediaHashes(pair.peerMediaHashes);
  const mediaHashes = collectMediaRefs(state);
  const sealWith = async (withImages: boolean) => {
    // 对端已持有的媒体只发引用，缺失分片由 dedupeSyncBundleMedia 从本机 OPFS 补传
    const base = buildSyncBundle(state, withImages);
    const bundle = knownPeerHashes
      ? await dedupeSyncBundleMedia(base, knownPeerHashes)
      : base;
    const envelope: AutoSyncEnvelope = {
      format: 'starlore-auto-sync-slot',
      version: 1,
      pairId: pair.pairId,
      deviceId: pair.deviceId,
      deviceName: pair.deviceName,
      updatedAt: now,
      bundle,
      mediaHashes,
    };
    return sealRoomPayload(envelope, pair.keyStr);
  };

  let downgradedNoImages = false;
  let sealed = await sealWith(pair.includeImages);
  if (pair.includeImages && sealed.length > limit) {
    sealed = await sealWith(false);
    downgradedNoImages = true;
  }
  await transport.put(deviceSyncSlotKey(pair.pairId, pair.deviceId), sealed);
  return { pushedAt: now, signature, downgradedNoImages };
}

/** 列举同组内所有对端设备槽位，解密并返回比本地 watermark 更新的包 */
export async function pullPeerSyncSlots(input: {
  pair: AutoSyncPairRecord;
  transport: RoomTransport;
}): Promise<{ updates: PulledPeerSlot[]; peerDevices: string[] }> {
  const { pair, transport } = input;
  const prefix = `R${pair.pairId}${DEVICE_SLOT_PREFIX}`;
  const keys = await transport.listKeys(prefix);
  const updates: PulledPeerSlot[] = [];
  const peerDevices: string[] = [];

  for (const key of keys) {
    const parsed = parseDeviceSyncSlotKey(key);
    if (!parsed || parsed.pairId !== pair.pairId) continue;
    if (parsed.deviceId === pair.deviceId) continue;
    peerDevices.push(parsed.deviceId);
    const raw = await transport.get(key);
    if (!raw) continue;
    let envelope: AutoSyncEnvelope | null = null;
    try {
      const unpacked = (await unpackRoomPayload(raw, pair.keyStr)) as Partial<AutoSyncEnvelope>;
      if (
        unpacked &&
        unpacked.format === 'starlore-auto-sync-slot' &&
        unpacked.pairId === pair.pairId &&
        typeof unpacked.deviceId === 'string' &&
        unpacked.deviceId === parsed.deviceId &&
        typeof unpacked.updatedAt === 'number' &&
        Number.isFinite(unpacked.updatedAt) &&
        unpacked.bundle &&
        typeof unpacked.bundle === 'object' &&
        'state' in unpacked.bundle
      ) {
        envelope = unpacked as AutoSyncEnvelope;
      }
    } catch {
      continue;
    }
    if (!envelope) continue;
    const prevWatermark = pair.peerWatermarks[envelope.deviceId] ?? 0;
    if (envelope.updatedAt <= prevWatermark) continue;

    // 先还原媒体：对端补传的分片落回 data URL，本机 OPFS 已有的哈希保留引用复用
    let bundle = envelope.bundle;
    const incomingPool = envelope.bundle.mediaPool ?? {};
    if (Object.keys(incomingPool).length > 0) {
      const refs = collectMediaRefs(envelope.bundle.state);
      const localPool = refs.length > 0 ? await loadOpfsMediaPool(refs) : {};
      bundle = {
        ...envelope.bundle,
        state: restoreMediaRefs(envelope.bundle.state, incomingPool, localPool),
      };
    }

    // 记住对端声明持有的媒体哈希，下次推流按它裁剪重复分片
    const declared = Array.isArray(envelope.mediaHashes)
      ? envelope.mediaHashes.filter((hash): hash is string => typeof hash === 'string' && !!hash)
      : null;
    if (declared) {
      pair.peerMediaHashes = {
        ...(pair.peerMediaHashes ?? {}),
        [envelope.deviceId]: declared,
      };
      saveAutoSyncPair(pair);
    }

    updates.push({
      peerDeviceId: envelope.deviceId,
      peerDeviceName: envelope.deviceName || '对端设备',
      updatedAt: envelope.updatedAt,
      bundle,
      mediaHashes: declared ?? undefined,
    });
  }

  updates.sort((a, b) => a.updatedAt - b.updatedAt);
  return { updates, peerDevices };
}
