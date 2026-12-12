/**
 * 联机房间 · guest 侧客户端
 *
 * guest 不掌握世界状态，只做三件事：
 * - 轮询 host 快照（seq 只增不减，乱序/重复直接忽略）；
 * - 把「身份 + 已读位置 + 待处理指令」写进自己的上行槽位，host 用 /index 发现；
 * - 提供 sendDirective 让玩家的发言先进入队列，随下一次心跳带给 host。
 */

import {
  ROOM_SCHEMA_VERSION,
  createMemberSecret,
  deriveMemberKeyStr,
  normalizeRoomControlPayload,
  normalizeRoomFogPayload,
  normalizeRoomSnapshot,
  roomChannelKey,
  roomControlKey,
  roomFogKey,
  roomUplinkKey,
  sealRoomPayload,
  unpackRoomPayload,
  type GuestUplink,
  type RoomControlPayload,
  type RoomDirectiveEvent,
  type RoomRole,
  type RoomSnapshot,
  type RoomTurnEndEvent,
} from './roomProtocol.ts';
import type { RoomTransport } from './roomTransport.ts';
import { uid } from './id.ts';

export interface RoomPeerOptions {
  roomId: string;
  keyStr: string;
  peerId: string;
  name: string;
  role?: RoomRole;
  characterId?: string;
  transport: RoomTransport;
  now?: () => number;
  /** 轮询间隔，默认 2000ms */
  pollIntervalMs?: number;
  /** 断线重连恢复：从该 seq 续读（配合 sessionStorage 里的 lastSeq） */
  initialLastSeq?: number;
  /** 连续拉不到快照的次数超过它即判定 host 离线，默认 5 */
  hostAwayAfterFailures?: number;
  onSnapshot?: (snapshot: RoomSnapshot) => void;
  onClosed?: () => void;
  onHostAway?: () => void;
  /** 曾在成员表里、这次拉到的快照里已没有自己：被房主移出（或房间重建） */
  onRemoved?: () => void;
  onError?: (error: Error) => void;
  /**
   * 该成员的私密投递秘密；不传则本地随机生成。刷新重连务必复用同一个，
   * 否则 host 派生出的槽位密钥会变，旧剧情块解不开。
   */
  memberSecret?: string;
  /** 战争迷雾：该成员可见的私密 turnEnd（由 host 写入其 `#f/<peerId>` 槽位） */
  onFogEvents?: (events: RoomTurnEndEvent[]) => void;
  /**
   * 房主移交：控制帧指定自己成为新 host 时触发一次。
   * 回调里通常用当前快照新建 RelayHost 接管，随后停止本客户端。
   */
  onHandover?: (payload: RoomControlPayload) => void;
}

export class RoomPeerClient {
  private readonly opts: RoomPeerOptions;
  private readonly now: () => number;
  /** 槽位键允许的字符集有限，构造时统一清洗 */
  private readonly peerId: string;
  private snapshot: RoomSnapshot | null = null;
  private pendingDirective: RoomDirectiveEvent | null = null;
  private failures = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopped = false;
  /** 曾出现在成员表：用于识别「被房主移出」而不再名单里的情况 */
  private wasMember = false;
  private removedNotified = false;
  /** 私密投递秘密：随每次上行带给 host，用于派生本成员的专属槽位密钥 */
  private readonly memberSecret: string;
  private memberKeyPromise: Promise<string> | null = null;
  /** 已消费到的私密批次签名（messageId 串），避免重复上抛 */
  private lastFogSignature = '';
  /** 已处理的移交控制帧时间戳，避免同一帧重复触发接管 */
  private readonly seenControlAts = new Set<number>();
  private handoverNotified = false;

  constructor(options: RoomPeerOptions) {
    this.opts = options;
    this.now = options.now || (() => Date.now());
    this.peerId =
      options.peerId.replace(/[^A-Za-z0-9_.@-]/g, '-').slice(0, 48) || uid('p');
    this.memberSecret = options.memberSecret || createMemberSecret();
  }

  get currentSnapshot(): RoomSnapshot | null {
    return this.snapshot;
  }

  get pendingText(): string | null {
    return this.pendingDirective?.text ?? null;
  }

  /** 加入房间：先立即上行一次（lastSeq 续读位置），再进入轮询循环 */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    await this.putUplink(this.opts.initialLastSeq ?? 0);
    const interval = this.opts.pollIntervalMs ?? 2000;
    this.timer = setInterval(() => {
      void this.tick();
    }, interval);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * 玩家发言：先留在本地上行槽位里，等下一次心跳（或立即补一次）带给 host。
   * 不做本地消息落库——剧情由 host 权威推进，guest 只在事件流里看结果。
   */
  /** 发送指令：返回 directiveId，guest UI 可据此跟踪「已送达 / 已进入动态流」 */
  async sendDirective(text: string): Promise<string | null> {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const directiveId = uid('dir');
    this.pendingDirective = {
      kind: 'directive',
      directiveId,
      authorPeerId: this.peerId,
      authorName: this.opts.name,
      text: trimmed,
      at: this.now(),
    };
    await this.putUplink(this.snapshot?.seq ?? 0);
    return directiveId;
  }

  // ── 内部 ─────────────────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    if (!this.running) return;
    try {
      const raw = await this.opts.transport.get(roomChannelKey(this.opts.roomId));
      if (!raw) {
        this.failures += 1;
        const limit = this.opts.hostAwayAfterFailures ?? 5;
        if (this.failures >= limit) {
          this.opts.onHostAway?.();
        }
        return;
      }
      this.failures = 0;

      let snapshot: RoomSnapshot | null = null;
      try {
        snapshot = normalizeRoomSnapshot(await unpackRoomPayload(raw, this.opts.keyStr));
      } catch {
        // 包损坏或密钥不符：保留旧快照，等待下一次轮询
        return;
      }
      if (!snapshot) return;

      if (snapshot.closedAt && !this.stopped) {
        this.stopped = true;
        this.snapshot = snapshot;
        this.opts.onSnapshot?.(snapshot);
        this.opts.onClosed?.();
        this.stop();
        return;
      }

      if (!this.snapshot || snapshot.seq > this.snapshot.seq) {
        this.snapshot = snapshot;
        this.opts.onSnapshot?.(snapshot);
        this.clearAcknowledgedDirective(snapshot);
        // 被房主移出：曾在名单里、新快照里已没有自己（且房间未关闭）
        const isMember = snapshot.members.some((m) => m.peerId === this.peerId);
        if (isMember) {
          this.wasMember = true;
        } else if (this.wasMember && !this.removedNotified && !snapshot.closedAt) {
          this.removedNotified = true;
          this.opts.onRemoved?.();
        }
      }
      await this.putUplink(snapshot.seq);
      // 私密投递与公共快照各自独立：即使 seq 没变也要拉自己的 #f/ 槽位
      await this.fetchFog();
      // 房主移交控制帧：指向自己时触发一次接管回调
      await this.fetchControl();
    } catch (e) {
      this.opts.onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  }

  /**
   * 拉取并解密本成员的私密投递块（host 用「主密钥 + 我的秘密」派生的密钥密封）。
   * 内容按 messageId 去重后上抛；解不开（旧版本 host / 已被清空）就静默跳过。
   */
  private async fetchFog(): Promise<void> {
    let raw: string | null = null;
    try {
      raw = await this.opts.transport.get(roomFogKey(this.opts.roomId, this.peerId));
    } catch {
      return; // 中转抖动不影响公共流
    }
    if (!raw) return;
    try {
      if (!this.memberKeyPromise) {
        this.memberKeyPromise = deriveMemberKeyStr(this.opts.keyStr, this.memberSecret);
      }
      const keyStr = await this.memberKeyPromise;
      const payload = normalizeRoomFogPayload(await unpackRoomPayload(raw, keyStr));
      if (!payload || payload.roomId !== this.opts.roomId) return;
      const signature = payload.events.map((e) => e.messageId).join('|');
      if (signature === this.lastFogSignature) return;
      this.lastFogSignature = signature;
      if (payload.events.length > 0) this.opts.onFogEvents?.(payload.events);
    } catch {
      // 不是本成员密钥能解的块（例如房主换人后旧槽位）：忽略，等下一轮
    }
  }

  /**
   * 拉取房主移交控制帧（`R<roomId>#ctl`，主密钥密封）。
   * 只有 `newHostPeerId` 指向自己时才触发一次 onHandover；其余帧静默忽略。
   */
  private async fetchControl(): Promise<void> {
    let raw: string | null = null;
    try {
      raw = await this.opts.transport.get(roomControlKey(this.opts.roomId));
    } catch {
      return; // 中转抖动不影响公共流
    }
    if (!raw) return;
    try {
      const payload = normalizeRoomControlPayload(
        await unpackRoomPayload(raw, this.opts.keyStr)
      );
      if (!payload || payload.roomId !== this.opts.roomId) return;
      if (this.seenControlAts.has(payload.at)) return;
      this.seenControlAts.add(payload.at);
      if (this.seenControlAts.size > 50) {
        const oldest = this.seenControlAts.values().next().value;
        if (oldest !== undefined) this.seenControlAts.delete(oldest);
      }
      if (payload.newHostPeerId === this.peerId && !this.handoverNotified) {
        this.handoverNotified = true;
        this.opts.onHandover?.(payload);
      }
    } catch {
      // 不是本房间密钥能解的帧：忽略，等下一轮
    }
  }

  /** host 把指令写进事件流后，guest 下次拉到快照即可清除本地待发 */
  private clearAcknowledgedDirective(snapshot: RoomSnapshot): void {
    const pending = this.pendingDirective;
    if (!pending) return;
    const echoed = snapshot.events.some(
      (event) => event.kind === 'directive' && event.directiveId === pending.directiveId
    );
    if (echoed) {
      this.pendingDirective = null;
    }
  }

  private async putUplink(lastSeq: number): Promise<void> {
    const uplink: GuestUplink = {
      schemaVersion: ROOM_SCHEMA_VERSION,
      format: 'starlore-room-uplink',
      peerId: this.peerId,
      name: this.opts.name,
      role: 'player',
      characterId: this.opts.characterId,
      lastSeq,
      at: this.now(),
      pendingDirective: this.pendingDirective,
      secret: this.memberSecret,
    };
    const payload = await sealRoomPayload(uplink, this.opts.keyStr);
    await this.opts.transport.put(roomUplinkKey(this.opts.roomId, this.peerId), payload);
  }
}
