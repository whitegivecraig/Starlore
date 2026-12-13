/**
 * 联机同房跑团 · 房间协议（纯逻辑层，可单测）
 *
 * 传输模型：房间不引入 WebSocket，复用既有的「密文中转 + 覆盖写」通道。
 * - host 周期性把加密房间快照 PUT 到 `/sync/<roomId>`（同 id 覆盖，天然续期）；
 * - guest 轮询 `GET /sync/<roomId>` 拉取快照，并把上行槽位 PUT 到 `/sync/<roomId>#u/<peerId>`；
 * - host 用 `GET /index/<roomId>#u/` 前缀列举发现成员（三处中转都已支持）；
 * - 战争迷雾：带 visibleToCharacterIds 的私密 turnEnd 不进公共快照 events，
 *   host 改用成员专属密钥写进各自的私密投递槽 `#f/<peerId>`，guest 各自拉取解密。
 *
 * 加密格式与 syncBundle 同构（[方案字节][nonce][密文||tag]，base64url），
 * 只是方案字节用 3，解包后按房间格式校验，绝不与同步包互相解析。
 *
 * 威胁模型说明：成员密钥由「主密钥 + guest 随机秘密」派生，而 guest 秘密本身
 * 随心跳上行（主密钥加密）。因此本方案能挡住外部抓包者与只有邀请码的外人，
 * 但挡不住蓄意读取他人上行槽位的恶意室友——这与自建中转不做服务端密钥隔离的
 * 既有边界一致，后续如需可再升级为 host 代持的非对称密钥对。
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
/** 私密投递（战争迷雾）槽位前缀：`R<roomId>#f/<peerId>`，用成员专属派生密钥密封 */
export const ROOM_FOG_PREFIX = '#f/';
/** 房主移交控制帧后缀：`R<roomId>#ctl`（主密钥密封，guest 轮询感知） */
export const ROOM_CONTROL_SUFFIX = '#ctl';
export const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const SCHEME_ROOM = 3;

// ── 类型 ─────────────────────────────────────────────────────────────────────

export type RoomRole = 'dm' | 'player';

/**
 * 房间阶段：lobby 大厅准备（选角 / 指派 / 等待开场）→ playing 跑团进行中。
 * 老快照没有该字段时一律按 lobby 处理（防御性默认，不让旧房直接开跑）。
 */
export type RoomPhase = 'lobby' | 'playing';

/** 房主公开的规则模式：自由叙事 / CoC(d100) / DND(d20) */
export type RoomRuleset = 'free' | 'coc' | 'dnd';

/** 房主下发与世界观简介：标题 + 摘要 + 规则标签，guest 在大厅与场景中展示 */
export interface RoomWorldIntro {
  title: string;
  summary: string;
  ruleset: RoomRuleset;
}

/**
 * 房主开放给玩家认领的角色槽位。claimedByPeerId 由 host 维护：
 * 先到先得，房主可覆盖改派；两个玩家同时申请同一角色时只有一个能占用。
 */
export interface RoomPlayableRole {
  id: string;
  name: string;
  /** 一句话身份 / 特征 */
  title?: string;
  claimedByPeerId?: string;
}

export interface RoomMember {
  peerId: string;
  name: string;
  role: RoomRole;
  /** player 分配到的角色 id（DM 为空） */
  characterId?: string;
  joinedAt: number;
  /** 该成员已确认消费到的快照 seq */
  lastSeenSeq: number;
  /** 在线状态：心跳新鲜为 online，超过一半超时窗口未心跳为 away，超时后移出列表 */
  presence?: 'online' | 'away';
}

/**
 * 公开角色摘要：由 host 从其权威存档下发，guest 选角只认这份列表，
 * 不再依赖 guest 本地存档（避免客机没有房主卡时只能看到「未知角色」）。
 */
export interface RoomCharacterSummary {
  id: string;
  name: string;
  /** 一句话身份 / 特征，可空 */
  epithet?: string;
}

/** 回合结束事件：携带正文，guest 据此渲染「房间动态」流 */
export interface RoomTurnEndEvent {
  kind: 'turnEnd';
  turn: number;
  messageId: string;
  sessionId: string;
  speakerName?: string;
  /** 发言角色 id（用于头像 / 着色；旁白为空） */
  speakerId?: string;
  content: string;
  /** 战争迷雾：为空表示全场公开；否则只有名单内角色可见 */
  visibleToCharacterIds?: string[];
  /** 简化时间戳（ms），老事件可能没有 */
  at?: number;
}

/** 世界账本增量事件：地点 / 天气 / 在场角色变化时广播 */
export interface RoomWorldPatchEvent {
  kind: 'worldPatch';
  location?: string;
  weather?: string;
  presentCharacterIds?: string[];
  /** 简化时间戳（ms），用于与私密事件合并排序；老事件可能没有 */
  at?: number;
}

/** DM 编排节拍（复用导演引擎语义：daily → foreshadow → conflict → climax） */
export interface RoomBeatEvent {
  kind: 'beat';
  beat: 'daily' | 'foreshadow' | 'conflict' | 'climax';
  /** 简化时间戳（ms），用于与私密事件合并排序；老事件可能没有 */
  at?: number;
}

/**
 * 玩家发言（DM 认领后按自己节奏执行）。
 * mode 分流：ic = 角色扮演行动，进 DM 待处理队列；ooc = 场外聊天，只进房间动态流。
 * 老上行缺 mode 时按 ic 处理（normalize 兜底），保持向后兼容。
 */
export interface RoomDirectiveEvent {
  kind: 'directive';
  directiveId: string;
  authorPeerId: string;
  authorName: string;
  text: string;
  /** ic = 进 DM 收集箱；ooc = 只进房间动态。缺省视为 ic */
  mode?: 'ic' | 'ooc';
  /** 发言角色 id / 名字（来自 host 成员表绑定，guest 本地解析） */
  characterId?: string;
  characterName?: string;
  /** 附带的检定结果摘要（如掷骰 summaryText），可空 */
  rollSummary?: string;
  at: number;
}

/** 联机掷骰事件：公开骰进房间动态流；secretToDm 只有房主与掷骰人可见 */
export interface RoomRollEvent {
  kind: 'roll';
  rollId: string;
  peerId: string;
  authorName: string;
  characterName?: string;
  expression: string;
  total: number;
  summaryText: string;
  /** 暗骰：仅房主与掷骰本人可见（公开快照里携带，但知情过滤会拦下他人） */
  secretToDm?: boolean;
  at: number;
}

export type RoomEvent =
  | RoomTurnEndEvent
  | RoomWorldPatchEvent
  | RoomBeatEvent
  | RoomDirectiveEvent
  | RoomRollEvent;

export interface RoomSnapshot {
  schemaVersion: typeof ROOM_SCHEMA_VERSION;
  format: 'starlore-room-snapshot';
  roomId: string;
  /** 单调递增；guest 只处理比本地大的 seq */
  seq: number;
  hostPeerId: string;
  activeSessionId: string;
  members: RoomMember[];
  /** host 权威下发的公开角色列表（成员徽标与名字都以它为准） */
  characters: RoomCharacterSummary[];
  /** 大厅 / 跑团阶段；老快照缺省按 lobby */
  roomPhase: RoomPhase;
  /** 房主公开的世界观简介（标题 / 摘要 / 规则模式），可空 */
  worldIntro?: RoomWorldIntro;
  /** 房主开放认领的角色槽位（含占用者），guest 只能从这里认领 */
  playableRoles: RoomPlayableRole[];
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
  /**
   * 待处理指令（ic 进 DM 收集箱，ooc 只进动态流）。
   * 单槽位 last-write-wins：host 从快照事件里看到回执后本地清空。
   */
  pendingDirective: RoomDirectiveEvent | null;
  /** 待处理的掷骰结果（玩家本地算好后随心跳带给 host，单槽位） */
  pendingRoll?: RoomRollEvent | null;
  /**
   * 进房后申请认领 / 切换的角色 id（来自 host 下发的 playableRoles）；
   * null / undefined 表示没有申请。host 按先到先得处理，房主可覆盖。
   */
  requestedRoleId?: string | null;
  /** 玩家是否已准备就绪（大厅阶段展示用） */
  ready?: boolean;
  /**
   * 成员私密投递密钥的随机秘密（guest 本地生成）。host 用它派生该成员的专属
   * 密封密钥；经主密钥加密的槽位传输，仅持邀请码的外人无法还原。
   */
  secret?: string;
}

/**
 * 私密投递载荷：只装 turnEnd 事件，由 host 写入每个合格成员的 `#f/<peerId>` 槽位。
 * 绝不放公共快照——外部抓包者即使拿到邀请码也解不开别人的块。
 */
export interface RoomFogPayload {
  format: 'starlore-room-fog';
  roomId: string;
  events: RoomTurnEndEvent[];
}

/**
 * 房主移交控制帧：原 host 写下后停止发布，目标 guest 轮询到指向自己的帧
 * 即用当前快照（hostPeerId 换成自己）新建 RelayHost 接管 seq 与写入权。
 */
export interface RoomControlPayload {
  format: 'starlore-room-control';
  kind: 'handover';
  roomId: string;
  newHostPeerId: string;
  at: number;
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

/** 私密投递槽位键：`R<roomId>#f/<peerId>`（战争迷雾，成员专属密钥密封） */
export function roomFogKey(roomId: string, peerId: string): string {
  return `${roomChannelKey(roomId)}${ROOM_FOG_PREFIX}${peerId}`;
}

/** 房主移交控制帧键：`R<roomId>#ctl` */
export function roomControlKey(roomId: string): string {
  return `${roomChannelKey(roomId)}${ROOM_CONTROL_SUFFIX}`;
}

/**
 * 把完整通道键解析回 roomId / peerId；普通快照键没有 peerId。
 * 同时识别 `#u/`（上行）与 `#f/`（私密投递）两种标记。
 * 非法键返回 null（列举结果里可能混进别的房间或脏数据）。
 */
export function parseRoomChannelKey(
  key: string
): { roomId: string; peerId?: string } | null {
  if (!key.startsWith('R')) return null;
  // 控制帧没有 peerId：单独识别为 { roomId }
  if (key.endsWith(ROOM_CONTROL_SUFFIX)) {
    const rid = key.slice(1, -ROOM_CONTROL_SUFFIX.length);
    return /^[A-Z0-9]{4,32}$/.test(rid) ? { roomId: rid } : null;
  }
  const markers = [key.indexOf(ROOM_UPLINK_PREFIX), key.indexOf(ROOM_FOG_PREFIX)].filter(
    (i) => i !== -1
  );
  const markerIdx = markers.length ? Math.min(...markers) : -1;
  const roomId = markerIdx === -1 ? key.slice(1) : key.slice(1, markerIdx);
  if (!/^[A-Z0-9]{4,32}$/.test(roomId)) return null;
  if (markerIdx === -1) return { roomId };
  const peerId = key.slice(markerIdx + ROOM_UPLINK_PREFIX.length);
  if (!peerId || peerId.includes('/')) return null;
  return { roomId, peerId };
}

// ── 成员专属密钥（战争迷雾投递） ─────────────────────────────────────────────

/** guest 本地生成的随机秘密：用于派生该成员专属的私密投递密钥 */
export function createMemberSecret(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(24)));
}

/**
 * 纯 JS SHA-256（FIPS 180-4），用于在非 HTTPS 的 http:// 内网/IP 站点
 * （浏览器禁用 crypto.subtle）下与 HTTPS/桌面端派生完全一致的成员密钥。
 */
function sha256Fallback(data: Uint8Array): Uint8Array {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, H[i], false);
  return out;
}

/**
 * 由主密钥 + 成员秘密派生该成员的专属密封密钥（SHA-256 → 32 字节 base64url）。
 * 主密钥永不直接用于私密块；同一 guest 换设备 / 重进房间会得到不同密钥，
 * 旧槽位自然失效。非 HTTPS 环境无 crypto.subtle 时自动回退到纯 JS SHA-256。
 */
export async function deriveMemberKeyStr(
  masterKeyStr: string,
  memberSecret: string
): Promise<string> {
  if (typeof memberSecret !== 'string' || !memberSecret) {
    throw new Error('缺少成员私密凭证，无法派生私密密钥');
  }
  const material = new TextEncoder().encode(
    `starlore-room-member:${masterKeyStr}:${memberSecret}`
  );
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', material);
    return bytesToBase64Url(new Uint8Array(digest));
  }
  return bytesToBase64Url(sha256Fallback(material));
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
    characters: [],
    roomPhase: 'lobby',
    playableRoles: [],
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
    characters?: RoomCharacterSummary[];
    roomPhase?: RoomPhase;
    worldIntro?: RoomWorldIntro;
    playableRoles?: RoomPlayableRole[];
    worldState?: WorldLedger | null;
    turn?: number;
    activeSessionId?: string;
    now: number;
  }
): RoomSnapshot {
  const members = patch.members ?? snapshot.members;
  const characters = patch.characters ?? snapshot.characters;
  const roomPhase = patch.roomPhase ?? snapshot.roomPhase;
  const worldIntro =
    'worldIntro' in patch ? patch.worldIntro : snapshot.worldIntro;
  const playableRoles = patch.playableRoles ?? snapshot.playableRoles;
  const worldState = 'worldState' in patch ? (patch.worldState ?? null) : snapshot.worldState;
  const turn = patch.turn ?? snapshot.turn;
  const activeSessionId = patch.activeSessionId ?? snapshot.activeSessionId;
  const changed =
    members !== snapshot.members ||
    characters !== snapshot.characters ||
    roomPhase !== snapshot.roomPhase ||
    worldIntro !== snapshot.worldIntro ||
    playableRoles !== snapshot.playableRoles ||
    worldState !== snapshot.worldState ||
    turn !== snapshot.turn ||
    activeSessionId !== snapshot.activeSessionId;
  if (!changed) return snapshot;
  return {
    ...snapshot,
    members,
    characters,
    roomPhase,
    worldIntro,
    playableRoles,
    worldState,
    turn,
    activeSessionId,
    seq: snapshot.seq + 1,
    updatedAt: patch.now,
  };
}

// ── 知情过滤 ─────────────────────────────────────────────────────────────────

/**
 * 迷雾消息：guest 只有作为名单内角色（或全场公开）才可见。
 * 未绑定角色的玩家只保留全场公开事件——私密事件一律不可见。
 *
 * 掷骰另有一层：secretToDm 暗骰只有房主与掷骰本人可见；
 * viewerPeerId 传自己的 peerId（guest 调用时），host 不过滤由调用方保证。
 */
export function isEventVisibleTo(
  event: RoomEvent,
  characterId: string | undefined,
  allCharacterIds: readonly string[],
  viewerPeerId?: string
): boolean {
  if (event.kind === 'roll') {
    if (!event.secretToDm) return true;
    return !!viewerPeerId && event.peerId === viewerPeerId;
  }
  if (event.kind !== 'turnEnd') return true;
  const visible = event.visibleToCharacterIds;
  if (!visible || visible.length === 0) return true;
  if (characterId && visible.includes(characterId)) return true;
  // 未绑定角色：不享受任何私密事件（公开事件已在上方返回 true）
  if (!characterId) return false;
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

/**
 * 世界账本增量：只带真正变化的字段（location / weather / presentCharacterIds）。
 * 返回 null 表示没有可广播的变化。删除语义用 undefined 表达（恢复到「无信息」）。
 */
export function buildWorldPatch(
  prev: WorldLedger | null,
  next: WorldLedger | null
): RoomWorldPatchEvent | null {
  const prevLocation = prev?.location?.trim() || '';
  const nextLocation = next?.location?.trim() || '';
  const prevWeather = prev?.weather?.trim() || '';
  const nextWeather = next?.weather?.trim() || '';
  const prevPresent = (prev?.presentCharacterIds ?? []).join(',');
  const nextPresent = (next?.presentCharacterIds ?? []).join(',');
  const patch: RoomWorldPatchEvent = { kind: 'worldPatch' };
  if (prevLocation !== nextLocation) patch.location = nextLocation || undefined;
  if (prevWeather !== nextWeather) patch.weather = nextWeather || undefined;
  if (prevPresent !== nextPresent) patch.presentCharacterIds = next?.presentCharacterIds?.length
    ? [...next.presentCharacterIds]
    : undefined;
  return Object.keys(patch).length > 1 ? patch : null;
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
      presence: rec.presence === 'away' ? 'away' : 'online',
    });
  }
  return out;
}

function normalizeCharacterSummaries(value: unknown): RoomCharacterSummary[] {
  if (!Array.isArray(value)) return [];
  const out: RoomCharacterSummary[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: typeof rec.name === 'string' && rec.name ? rec.name : '未知角色',
      epithet: typeof rec.epithet === 'string' ? rec.epithet : undefined,
    });
  }
  return out;
}

/** 阶段：只认 playing，其余（含缺失 / 脏值）一律 lobby */
function normalizeRoomPhase(value: unknown): RoomPhase {
  return value === 'playing' ? 'playing' : 'lobby';
}

function normalizeRuleset(value: unknown): RoomRuleset {
  return value === 'coc' || value === 'dnd' ? value : 'free';
}

/** 世界观简介：标题与摘要都空时视为未提供；规则模式非法退回 free */
function normalizeWorldIntro(value: unknown): RoomWorldIntro | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const rec = value as Record<string, unknown>;
  const title = typeof rec.title === 'string' ? rec.title : '';
  const summary = typeof rec.summary === 'string' ? rec.summary : '';
  if (!title.trim() && !summary.trim()) return undefined;
  return { title, summary, ruleset: normalizeRuleset(rec.ruleset) };
}

/**
 * 开放认领角色表：按 id 去重；占用者必须是字符串 peerId 才保留。
 * 老快照没有该字段时补空数组，前端大厅不会崩。
 */
function normalizePlayableRoles(value: unknown): RoomPlayableRole[] {
  if (!Array.isArray(value)) return [];
  const out: RoomPlayableRole[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof rec.name === 'string' && rec.name ? rec.name : '未知角色';
    const title = typeof rec.title === 'string' ? rec.title : undefined;
    const claimedByPeerId =
      typeof rec.claimedByPeerId === 'string' && rec.claimedByPeerId
        ? rec.claimedByPeerId
        : undefined;
    out.push({ id, name, title, claimedByPeerId });
  }
  return out;
}

/** 指令分流模式：只有显式 'ooc' 才算场外，其余（含老数据缺省）一律按 ic */
export function normalizeDirectiveMode(value: unknown): 'ic' | 'ooc' {
  return value === 'ooc' ? 'ooc' : 'ic';
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/** 指令防御性归一：补默认 mode、清洗可空字段；结构完整则原样返回 */
function sanitizeDirective(event: RoomDirectiveEvent): RoomDirectiveEvent {
  const mode = normalizeDirectiveMode(event.mode);
  const characterId = optionalString(event.characterId);
  const characterName = optionalString(event.characterName);
  const rollSummary = optionalString(event.rollSummary);
  if (
    mode === event.mode &&
    characterId === event.characterId &&
    characterName === event.characterName &&
    rollSummary === event.rollSummary
  ) {
    return event;
  }
  return { ...event, mode, characterId, characterName, rollSummary };
}

/** 掷骰事件归一：缺关键字段视为脏数据丢弃（返回 null） */
function sanitizeRoll(event: Record<string, unknown>): RoomRollEvent | null {
  if (typeof event.rollId !== 'string' || !event.rollId) return null;
  if (typeof event.peerId !== 'string' || !event.peerId) return null;
  if (typeof event.expression !== 'string' || !event.expression) return null;
  if (typeof event.total !== 'number' || !Number.isFinite(event.total)) return null;
  return {
    kind: 'roll',
    rollId: event.rollId,
    peerId: event.peerId,
    authorName: typeof event.authorName === 'string' && event.authorName ? event.authorName : '未知成员',
    characterName: optionalString(event.characterName),
    expression: event.expression,
    total: event.total,
    summaryText: typeof event.summaryText === 'string' ? event.summaryText : '',
    secretToDm: event.secretToDm === true,
    at: typeof event.at === 'number' && Number.isFinite(event.at) ? event.at : 0,
  };
}

/**
 * DM 一键汇总：把收集箱里的 IC 行动按提交顺序格式化为「[角色名] 行动内容」。
 * 纯函数放协议层，便于单测覆盖。
 */
export function formatDirectiveBatch(directives: readonly RoomDirectiveEvent[]): string {
  return directives
    .map((d) => {
      const who = d.characterName?.trim() || d.authorName?.trim() || '玩家';
      return `[${who}] ${d.text}`;
    })
    .join('\n');
}

function sanitizeTurnEnd(event: RoomTurnEndEvent): RoomTurnEndEvent {
  const speakerId = typeof event.speakerId === 'string' && event.speakerId ? event.speakerId : undefined;
  const at = typeof event.at === 'number' && Number.isFinite(event.at) ? event.at : undefined;
  if (speakerId === event.speakerId && at === event.at) return event;
  return { ...event, speakerId, at };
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
    ? rec.events
        .filter(
          (e): e is RoomEvent =>
            !!e && typeof e === 'object' && typeof (e as { kind?: unknown }).kind === 'string'
        )
        .flatMap((e): RoomEvent[] => {
          if (e.kind === 'turnEnd') return [sanitizeTurnEnd(e)];
          if (e.kind === 'directive') return [sanitizeDirective(e)];
          if (e.kind === 'roll') {
            const roll = sanitizeRoll(e as unknown as Record<string, unknown>);
            return roll ? [roll] : [];
          }
          return [e];
        })
    : [];
  return {
    schemaVersion: ROOM_SCHEMA_VERSION,
    format: 'starlore-room-snapshot',
    roomId: rec.roomId,
    seq: rec.seq,
    hostPeerId: typeof rec.hostPeerId === 'string' ? rec.hostPeerId : '',
    activeSessionId: typeof rec.activeSessionId === 'string' ? rec.activeSessionId : '',
    members: normalizeMembers(rec.members),
    characters: normalizeCharacterSummaries(rec.characters),
    roomPhase: normalizeRoomPhase(rec.roomPhase),
    worldIntro: normalizeWorldIntro(rec.worldIntro),
    playableRoles: normalizePlayableRoles(rec.playableRoles),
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
    secret: typeof rec.secret === 'string' && rec.secret ? rec.secret : undefined,
    requestedRoleId:
      typeof rec.requestedRoleId === 'string' && rec.requestedRoleId
        ? rec.requestedRoleId
        : null,
    ready: rec.ready === true,
    pendingDirective:
      pending && typeof pending.text === 'string' && typeof pending.directiveId === 'string'
        ? sanitizeDirective({
            kind: 'directive',
            directiveId: pending.directiveId,
            authorPeerId:
              typeof pending.authorPeerId === 'string' ? pending.authorPeerId : rec.peerId,
            authorName: typeof pending.authorName === 'string' ? pending.authorName : '无名',
            text: pending.text,
            mode: normalizeDirectiveMode((pending as { mode?: unknown }).mode),
            characterId: optionalString((pending as { characterId?: unknown }).characterId),
            characterName: optionalString((pending as { characterName?: unknown }).characterName),
            rollSummary: optionalString((pending as { rollSummary?: unknown }).rollSummary),
            at: typeof pending.at === 'number' ? pending.at : 0,
          })
        : null,
    pendingRoll: (() => {
      const roll = rec.pendingRoll;
      if (!roll || typeof roll !== 'object') return null;
      return sanitizeRoll(roll as Record<string, unknown>);
    })(),
  };
}

/** 解析私密投递块：结构不对 / 事件缺字段一律丢弃，宁可不播也不崩房 */
export function normalizeRoomFogPayload(raw: unknown): RoomFogPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (
    rec.format !== 'starlore-room-fog' ||
    typeof rec.roomId !== 'string' ||
    !Array.isArray(rec.events)
  ) {
    return null;
  }
  const events: RoomTurnEndEvent[] = [];
  const seen = new Set<string>();
  for (const item of rec.events) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Partial<RoomTurnEndEvent>;
    if (
      e.kind !== 'turnEnd' ||
      typeof e.messageId !== 'string' ||
      typeof e.content !== 'string' ||
      seen.has(e.messageId)
    ) {
      continue;
    }
    seen.add(e.messageId);
    events.push(sanitizeTurnEnd({ ...(e as RoomTurnEndEvent), kind: 'turnEnd' }));
  }
  return { format: 'starlore-room-fog', roomId: rec.roomId, events };
}

/** 解析房主移交控制帧：只认 handover，且必须有合法目标与时间戳 */
export function normalizeRoomControlPayload(raw: unknown): RoomControlPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (
    rec.format !== 'starlore-room-control' ||
    rec.kind !== 'handover' ||
    typeof rec.roomId !== 'string' ||
    typeof rec.newHostPeerId !== 'string' ||
    !rec.newHostPeerId ||
    typeof rec.at !== 'number'
  ) {
    return null;
  }
  return {
    format: 'starlore-room-control',
    kind: 'handover',
    roomId: rec.roomId,
    newHostPeerId: rec.newHostPeerId,
    at: rec.at,
  };
}
