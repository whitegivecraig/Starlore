/**
 * 联机同房跑团 · 房间协议（纯逻辑层，可单测）
 *
 * 传输模型：房间不引入 WebSocket，复用既有的「密文中转 + 覆盖写」通道。
 * - host 周期性把加密房间快照 PUT 到 `/sync/<roomId>`（同 id 覆盖，天然续期）；
 * - guest 轮询 `GET /sync/<roomId>` 拉取快照，并把上行槽位 PUT 到 `/sync/<roomId>#u/<peerId>`；
 * - host 用 `GET /index/<roomId>#u/` 前缀列举发现成员（三处中转都已支持）。
 *
 * 加密格式与 syncBundle 同构（[方案字节][nonce][密文||tag]，base64url），
 * 只是方案字节用 3，解包后按房间格式校验，绝不与同步包互相解析。
 */

import { aeadOpen, aeadSeal } from './chacha.ts';
import type { WorldLedger } from '../types/index.ts';

export const ROOM_SCHEMA_VERSION = 1;
/** 邀请码前缀：RM-<roomId>.<keyStr>（与同步码 SL- 平行，互不混用） */
export const ROOM_INVITATION_PREFIX = 'RM-';
/** 单个房间最多在快照亮累积的事件条数，超出丢旧留新，防止快照无限膨胀 */
export const ROOM_EVENT_LIMIT = 30;
/** 成员上行槽位前缀；host 用 /index 列举该前缀发现成员 */
export const ROOM_UPLINK_PREFIX = '#u/';
export const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const SCHEME_ROOM = 3;

// ── 类型 ─────────────────────────────────────────────────────────────────────

export type RoomRole = 'dm' | 'player';

export interface RoomMember {
  peerId: string;
  name: string;
  role: RoomRole;
  /** player 分配到的角色 id（DM 为空） */
  characterId?: string;
  joinedAt: number;
  /** 该成员已确认消费到的快照 seq */
  lastSeenSeq: number;
}

/** 回合结束事件：携带正文，guest 据此渲染「房间动态」流 */
export interface RoomTurnEndEvent {
  kind: 'turnEnd';
  turn: number;
  messageId: string;
  sessionId: string;
  speakerName?: string;
  content: string;
  /** 战争迷雾：为空表示全场公开；否则只有名单内角色可见 */
  visibleToCharacterIds?: string[];
}

/** 世界账本增量事件：地点 / 天气 / 在场角色变化时广播 */
export interface RoomWorldPatchEvent {
  kind: 'worldPatch';
  location?: string;
  weather?: string;
  presentCharacterIds?: string[];
}

/** DM 编排节拍（复用导演引擎语义：daily → foreshadow → conflict → climax） */
export interface RoomBeatEvent {
  kind: 'beat';
  beat: 'daily' | 'foreshadow' | 'conflict' | 'climax';
}

/** 玩家发言（DM 认领后按自己节奏执行） */
export interface RoomDirectiveEvent {
  kind: 'directive';
  directiveId: string;
  authorPeerId: string;
  authorName: string;
  text: string;
  at: number;
}

export type RoomEvent =
  | RoomTurnEndEvent
  | RoomWorldPatchEvent
  | RoomBeatEvent
  | RoomDirectiveEvent;

export interface RoomSnapshot {
  schemaVersion: typeof ROOM_SCHEMA_VERSION;
  format: 'starlore-room-snapshot';
  roomId: string;
  /** 单调递增；guest 只处理比本地大的 seq */
  seq: number;
  hostPeerId: string;
  activeSessionId: string;
  members: RoomMember[];
  worldState: WorldLedger | null;
  turn: number;
  events: RoomEvent[];
  updatedAt: number;
  /** host 主动关闭房间时置位，guest 看到后提示并停止轮询 */
  closedAt?: number;
}

/** guest → host 的上行槽位：身份声明 + 已读位置 + 待处理指令 */
export interface GuestUplink {
  schemaVersion: typeof ROOM_SCHEMA_VERSION;
  format: 'starlore-room-uplink';
  peerId: string;
  name: string;
  role: RoomRole;
  characterId?: string;
  lastSeq: number;
  /** 最近一次上行时间，host 据此判断成员是否离线 */
  at: number;
  pendingDirective: RoomDirectiveEvent | null;
}

// ── 邀请码与 id ──────────────────────────────────────────────────────────────

function randomFromAlphabet(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ROOM_ID_ALPHABET[bytes[i] % ROOM_ID_ALPHABET.length];
  }
  return out;
}

export function createRoomInvitation(): { roomId: string; keyStr: string; code: string } {
  const roomId = randomFromAlphabet(8);
  const keyBytes = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const keyStr = bytesToBase64Url(keyBytes);
  return { roomId, keyStr, code: `${ROOM_INVITATION_PREFIX}${roomId}.${keyStr}` };
}

/** 解析邀请码：RM-<roomId>.<keyStr>；非法输入一律返回 null */
export function parseRoomInvitation(raw: string): { roomId: string; keyStr: string } | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(ROOM_INVITATION_PREFIX)) return null;
  const body = trimmed.slice(ROOM_INVITATION_PREFIX.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= body.length - 1) return null;
  const roomId = body.slice(0, dotIdx);
  const keyStr = body.slice(dotIdx + 1);
  if (!/^[A-Z0-9]{4,32}$/.test(roomId)) return null;
  try {
    if (base64UrlToBytes(keyStr).length !== KEY_BYTES) return null;
  } catch {
    return null;
  }
  return { roomId, keyStr };
}

// ── 通道键命名（与普通同步码隔离，一律以 R 开头） ────────────────────────────

/** host 快照键：`R<roomId>` */
export function roomChannelKey(roomId: string): string {
  return `R${roomId}`;
}

/** 成员上行槽位键：`R<roomId>#u/<peerId>` */
export function roomUplinkKey(roomId: string, peerId: string): string {
  return `${roomChannelKey(roomId)}${ROOM_UPLINK_PREFIX}${peerId}`;
}

/**
 * 把完整通道键解析回 roomId / peerId；普通快照键没有 peerId。
 * 非法键返回 null（列举结果里可能混进别的房间或脏数据）。
 */
export function parseRoomChannelKey(
  key: string
): { roomId: string; peerId?: string } | null {
  if (!key.startsWith('R')) return null;
  const markerIdx = key.indexOf(ROOM_UPLINK_PREFIX);
  const roomId = markerIdx === -1 ? key.slice(1) : key.slice(1, markerIdx);
  if (!/^[A-Z0-9]{4,32}$/.test(roomId)) return null;
  if (markerIdx === -1) return { roomId };
  const peerId = key.slice(markerIdx + ROOM_UPLINK_PREFIX.length);
  if (!peerId || peerId.includes('/')) return null;
  return { roomId, peerId };
}

// ── 快照纯函数（host 状态机与单测共用） ──────────────────────────────────────

export function createRoomSnapshot(input: {
  roomId: string;
  hostPeerId: string;
  activeSessionId: string;
  now: number;
}): RoomSnapshot {
  return {
    schemaVersion: ROOM_SCHEMA_VERSION,
    format: 'starlore-room-snapshot',
    roomId: input.roomId,
    seq: 0,
    hostPeerId: input.hostPeerId,
    activeSessionId: input.activeSessionId,
    members: [],
    worldState: null,
    turn: 0,
    events: [],
    updatedAt: input.now,
  };
}

/** 追加事件并推进 seq；超过上限丢旧留新 */
export function appendRoomEvent(
  snapshot: RoomSnapshot,
  event: RoomEvent,
  now: number
): RoomSnapshot {
  const events = [...snapshot.events, event];
  if (events.length > ROOM_EVENT_LIMIT) {
    events.splice(0, events.length - ROOM_EVENT_LIMIT);
  }
  return { ...snapshot, events, seq: snapshot.seq + 1, updatedAt: now };
}

/** 用一份「外部权威状态」刷新快照（成员、世界账本、回合数），seq 只在确有变化时推进 */
export function refreshRoomSnapshot(
  snapshot: RoomSnapshot,
  patch: {
    members?: RoomMember[];
    worldState?: WorldLedger | null;
    turn?: number;
    activeSessionId?: string;
    now: number;
  }
): RoomSnapshot {
  const members = patch.members ?? snapshot.members;
  const worldState = 'worldState' in patch ? (patch.worldState ?? null) : snapshot.worldState;
  const turn = patch.turn ?? snapshot.turn;
  const activeSessionId = patch.activeSessionId ?? snapshot.activeSessionId;
  const changed =
    members !== snapshot.members ||
    worldState !== snapshot.worldState ||
    turn !== snapshot.turn ||
    activeSessionId !== snapshot.activeSessionId;
  if (!changed) return snapshot;
  return {
    ...snapshot,
    members,
    worldState,
    turn,
    activeSessionId,
    seq: snapshot.seq + 1,
    updatedAt: patch.now,
  };
}

// ── 知情过滤 ─────────────────────────────────────────────────────────────────

/** 迷雾消息：guest 只有作为名单内角色（或全场公开）才可见 */
export function isEventVisibleTo(
  event: RoomEvent,
  characterId: string | undefined,
  allCharacterIds: readonly string[]
): boolean {
  if (event.kind !== 'turnEnd') return true;
  const visible = event.visibleToCharacterIds;
  if (!visible || visible.length === 0) return true;
  if (characterId && visible.includes(characterId)) return true;
  // 玩家未绑定角色时按「全场公开」对待，避免新人看不到任何动静
  if (!characterId) return true;
  // 名单里的角色在当前存档中已不存在时，也不对玩家隐藏（防脏数据把人锁在门外）
  const stillExists = visible.some((id) => allCharacterIds.includes(id));
  return !stillExists;
}

// ── 加密封装（格式与 syncBundle 同构，方案字节 3 = 房间） ────────────────────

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

async function compressBytes(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') return raw;
  const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function decompressBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') return compressed;
  const stream = new Blob([compressed as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function sealRoomPayload(value: unknown, keyStr: string): Promise<string> {
  const rawKey = base64UrlToBytes(keyStr);
  if (rawKey.length !== KEY_BYTES) {
    throw new Error('邀请码里的密钥长度不对，可能复制时截断了');
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(value));
  const hasCompression = typeof CompressionStream !== 'undefined';
  const compressed = hasCompression ? await compressBytes(jsonBytes) : jsonBytes;
  const plainWithFlag = new Uint8Array(1 + compressed.length);
  plainWithFlag[0] = hasCompression ? 1 : 0;
  plainWithFlag.set(compressed, 1);

  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = aeadSeal(rawKey, nonce, plainWithFlag);

  const packed = new Uint8Array(1 + NONCE_BYTES + sealed.length);
  packed[0] = SCHEME_ROOM;
  packed.set(nonce, 1);
  packed.set(sealed, 1 + NONCE_BYTES);

  return bytesToBase64Url(packed);
}

/** 解密并返回原始 JSON 对象（不做结构校验，调用方各自 normalize） */
export async function unpackRoomPayload(payload: string, keyStr: string): Promise<unknown> {
  const packed = base64UrlToBytes(payload);
  if (packed.length < 1 + NONCE_BYTES + 16) {
    throw new Error('房间数据包损坏或格式不正确');
  }
  if (packed[0] !== SCHEME_ROOM) {
    throw new Error('房间数据包使用了不支持的加密方案，请升级到最新版本');
  }
  const nonce = packed.subarray(1, 1 + NONCE_BYTES);
  const sealed = packed.subarray(1 + NONCE_BYTES);
  const rawKey = base64UrlToBytes(keyStr);
  if (rawKey.length !== KEY_BYTES) {
    throw new Error('邀请码里的密钥长度不对，可能复制时截断了');
  }
  const plainWithFlag = aeadOpen(rawKey, nonce, sealed);
  if (!plainWithFlag) {
    throw new Error('解密失败：邀请码与房间数据不匹配（密钥被截断或内容被改动）');
  }
  const flag = plainWithFlag[0];
  const body = plainWithFlag.subarray(1);
  const jsonBytes = flag === 1 ? await decompressBytes(body) : body;
  return JSON.parse(new TextDecoder().decode(jsonBytes)) as unknown;
}

// ── 归一化（防御性解析对端数据，避免脏字段让整个房间崩掉） ────────────────────

function normalizeMembers(value: unknown): RoomMember[] {
  if (!Array.isArray(value)) return [];
  const out: RoomMember[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const peerId = typeof rec.peerId === 'string' ? rec.peerId : '';
    if (!peerId || seen.has(peerId)) continue;
    seen.add(peerId);
    out.push({
      peerId,
      name: typeof rec.name === 'string' && rec.name ? rec.name : '无名',
      role: rec.role === 'dm' ? 'dm' : 'player',
      characterId: typeof rec.characterId === 'string' ? rec.characterId : undefined,
      joinedAt: typeof rec.joinedAt === 'number' ? rec.joinedAt : 0,
      lastSeenSeq: typeof rec.lastSeenSeq === 'number' ? rec.lastSeenSeq : 0,
    });
  }
  return out;
}

export function normalizeRoomSnapshot(raw: unknown): RoomSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (
    rec.format !== 'starlore-room-snapshot' ||
    typeof rec.roomId !== 'string' ||
    typeof rec.seq !== 'number'
  ) {
    return null;
  }
  const worldState =
    rec.worldState && typeof rec.worldState === 'object'
      ? (rec.worldState as WorldLedger)
      : null;
  const events = Array.isArray(rec.events)
    ? (rec.events.filter((e): e is RoomEvent => !!e && typeof e === 'object' && typeof (e as { kind?: unknown }).kind === 'string'))
    : [];
  return {
    schemaVersion: ROOM_SCHEMA_VERSION,
    format: 'starlore-room-snapshot',
    roomId: rec.roomId,
    seq: rec.seq,
    hostPeerId: typeof rec.hostPeerId === 'string' ? rec.hostPeerId : '',
    activeSessionId: typeof rec.activeSessionId === 'string' ? rec.activeSessionId : '',
    members: normalizeMembers(rec.members),
    worldState,
    turn: typeof rec.turn === 'number' ? rec.turn : 0,
    events,
    updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : 0,
    closedAt: typeof rec.closedAt === 'number' ? rec.closedAt : undefined,
  };
}

export function normalizeGuestUplink(raw: unknown): GuestUplink | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (rec.format !== 'starlore-room-uplink' || typeof rec.peerId !== 'string' || !rec.peerId) {
    return null;
  }
  const pending =
    rec.pendingDirective && typeof rec.pendingDirective === 'object'
      ? (rec.pendingDirective as RoomDirectiveEvent)
      : null;
  return {
    schemaVersion: ROOM_SCHEMA_VERSION,
    format: 'starlore-room-uplink',
    peerId: rec.peerId,
    name: typeof rec.name === 'string' && rec.name ? rec.name : '无名',
    role: rec.role === 'dm' ? 'dm' : 'player',
    characterId: typeof rec.characterId === 'string' ? rec.characterId : undefined,
    lastSeq: typeof rec.lastSeq === 'number' ? rec.lastSeq : 0,
    at: typeof rec.at === 'number' ? rec.at : 0,
    pendingDirective:
      pending && typeof pending.text === 'string' && typeof pending.directiveId === 'string'
        ? {
            kind: 'directive',
            directiveId: pending.directiveId,
            authorPeerId:
              typeof pending.authorPeerId === 'string' ? pending.authorPeerId : rec.peerId,
            authorName: typeof pending.authorName === 'string' ? pending.authorName : '无名',
            text: pending.text,
            at: typeof pending.at === 'number' ? pending.at : 0,
          }
        : null,
  };
}
