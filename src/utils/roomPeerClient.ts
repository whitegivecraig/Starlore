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
  normalizeRoomSnapshot,
  roomChannelKey,
  roomUplinkKey,
  sealRoomPayload,
  unpackRoomPayload,
  type GuestUplink,
  type RoomDirectiveEvent,
  type RoomRole,
  type RoomSnapshot,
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
  /** 连续拉不到快照的次数超过它即判定 host 离线，默认 5 */
  hostAwayAfterFailures?: number;
  onSnapshot?: (snapshot: RoomSnapshot) => void;
  onClosed?: () => void;
  onHostAway?: () => void;
  onError?: (error: Error) => void;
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

  constructor(options: RoomPeerOptions) {
    this.opts = options;
    this.now = options.now || (() => Date.now());
    this.peerId =
      options.peerId.replace(/[^A-Za-z0-9_.@-]/g, '-').slice(0, 48) || uid('p');
  }

  get currentSnapshot(): RoomSnapshot | null {
    return this.snapshot;
  }

  get pendingText(): string | null {
    return this.pendingDirective?.text ?? null;
  }

  /** 加入房间：先立即上行一次（lastSeq=0），再进入轮询循环 */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    await this.putUplink(0);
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
  async sendDirective(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.pendingDirective = {
      kind: 'directive',
      directiveId: uid('dir'),
      authorPeerId: this.peerId,
      authorName: this.opts.name,
      text: trimmed,
      at: this.now(),
    };
    await this.putUplink(this.snapshot?.seq ?? 0);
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
      }
      await this.putUplink(snapshot.seq);
    } catch (e) {
      this.opts.onError?.(e instanceof Error ? e : new Error(String(e)));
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
    };
    const payload = await sealRoomPayload(uplink, this.opts.keyStr);
    await this.opts.transport.put(roomUplinkKey(this.opts.roomId, this.peerId), payload);
  }
}
