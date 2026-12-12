/**
 * 联机房间 · host 侧状态机
 *
 * host 持有邀请码密钥与权威世界状态，负责：
 * - 周期性列举成员上行槽位，维护成员列表（at 超时即视为离线）；
 * - 把 guest 的 pendingDirective 上抛给 UI（onDirective），同时写入事件流供全场可见；
 * - 把本地回合结束 / 世界账本变化 / 导演节拍封版成加密快照，覆盖写到 `R<roomId>`。
 *
 * 不做的事：不渲染、不碰 store。React 侧由 useRoomChannel 把它接进聊天流。
 */

import type { WorldLedger } from '../types/index.ts';
import {
  ROOM_UPLINK_PREFIX,
  appendRoomEvent,
  createRoomSnapshot,
  normalizeGuestUplink,
  parseRoomChannelKey,
  refreshRoomSnapshot,
  roomChannelKey,
  sealRoomPayload,
  unpackRoomPayload,
  type GuestUplink,
  type RoomBeatEvent,
  type RoomDirectiveEvent,
  type RoomMember,
  type RoomSnapshot,
} from './roomProtocol.ts';
import type { RoomTransport } from './roomTransport.ts';

export interface RelayHostTurnEndInput {
  messageId: string;
  sessionId: string;
  speakerName?: string;
  content: string;
  /** 战争迷雾：为空表示全场公开 */
  visibleToCharacterIds?: string[];
}

export interface RelayHostOptions {
  roomId: string;
  /** 邀请码里的固定密钥（base64url，32 字节），每次封版都用它 */
  keyStr: string;
  hostPeerId: string;
  hostName: string;
  activeSessionId: string;
  transport: RoomTransport;
  now?: () => number;
  /** 轮询 + 发布间隔，默认 2000ms */
  tickIntervalMs?: number;
  /** 上行 at 超过该毫秒数视为离线，默认 2 个 tick */
  memberTimeoutMs?: number;
  /** 两次主动发布之间的最小间隔，防止连续事件把中转打爆 */
  minPublishIntervalMs?: number;
  onSnapshot?: (snapshot: RoomSnapshot) => void;
  onMembersChange?: (members: RoomMember[]) => void;
  onDirective?: (directive: RoomDirectiveEvent, from: GuestUplink) => void;
  onError?: (error: Error) => void;
}

/** 已消费指令 id 的留存上限，超出丢旧防内存膨胀 */
const CONSUMED_DIRECTIVE_LIMIT = 200;

export class RelayHost {
  private readonly opts: RelayHostOptions;
  private readonly now: () => number;
  private snapshot: RoomSnapshot;
  private readonly uplinks = new Map<string, GuestUplink>();
  private readonly firstSeen = new Map<string, number>();
  private readonly consumedDirectives = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private publishChain: Promise<void> = Promise.resolve();
  private dirty = false;
  private lastPublishAt = 0;
  private running = false;
  private closed = false;
  private hostJoinedAt = 0;

  constructor(options: RelayHostOptions) {
    this.opts = options;
    this.now = options.now || (() => Date.now());
    this.snapshot = createRoomSnapshot({
      roomId: options.roomId,
      hostPeerId: options.hostPeerId,
      activeSessionId: options.activeSessionId,
      now: this.now(),
    });
  }

  get currentSnapshot(): RoomSnapshot {
    return this.snapshot;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** 开播：写入初始成员并立即广播一次，随后进入轮询循环 */
  async start(): Promise<void> {
    if (this.running || this.closed) return;
    this.running = true;
    const now = this.now();
    this.hostJoinedAt = now;
    this.snapshot = refreshRoomSnapshot(this.snapshot, {
      members: [
        {
          peerId: this.opts.hostPeerId,
          name: this.opts.hostName,
          role: 'dm',
          joinedAt: now,
          lastSeenSeq: 0,
        },
      ],
      now,
    });
    // 首次广播单独发出：中转不可用时立刻失败，避免「面板显示已开播、快照其实没写出去」
    try {
      await this.publishNow();
    } catch (e) {
      this.running = false;
      throw e;
    }
    const interval = this.opts.tickIntervalMs ?? 2000;
    this.timer = setInterval(() => {
      void this.tick();
    }, interval);
  }

  /** 停止轮询（房间仍可再开播；close 会顺带停止） */
  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** 关闭房间：打上 closedAt 再广播一次，guest 看到后会停止轮询 */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.stop();
    this.snapshot = { ...this.snapshot, closedAt: this.now() };
    await this.publish();
  }

  /** 本地一轮 AI 回复结束：追加 turnEnd 事件并推进回合数 */
  async pushTurnEnd(input: RelayHostTurnEndInput): Promise<void> {
    const now = this.now();
    const turn = this.snapshot.turn + 1;
    let next = refreshRoomSnapshot(this.snapshot, { turn, now });
    next = appendRoomEvent(
      next,
      {
        kind: 'turnEnd',
        turn,
        messageId: input.messageId,
        sessionId: input.sessionId,
        speakerName: input.speakerName,
        content: input.content,
        visibleToCharacterIds: input.visibleToCharacterIds,
      },
      now
    );
    this.snapshot = next;
    await this.publishSoon();
  }

  /** 世界账本 / 回合数由外部权威状态刷新（seq 仅在确有变化时推进） */
  setWorldState(worldState: WorldLedger | null, turn?: number): void {
    const next = refreshRoomSnapshot(this.snapshot, {
      worldState,
      turn,
      now: this.now(),
    });
    if (next !== this.snapshot) {
      this.snapshot = next;
      this.dirty = true;
    }
    void this.publishSoon();
  }

  setActiveSession(activeSessionId: string): void {
    const next = refreshRoomSnapshot(this.snapshot, {
      activeSessionId,
      now: this.now(),
    });
    if (next !== this.snapshot) {
      this.snapshot = next;
      this.dirty = true;
    }
    void this.publishSoon();
  }

  /** 导演节拍（daily / foreshadow / conflict / climax）广播 */
  async pushBeat(beat: RoomBeatEvent['beat']): Promise<void> {
    this.snapshot = appendRoomEvent(this.snapshot, { kind: 'beat', beat }, this.now());
    await this.publishSoon();
  }

  // ── 内部 ─────────────────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    if (!this.running || this.closed) return;
    try {
      const now = this.now();
      const prefix = `${roomChannelKey(this.opts.roomId)}${ROOM_UPLINK_PREFIX}`;
      const keys = await this.opts.transport.listKeys(prefix);
      let membersChanged = false;
      for (const key of keys) {
        const parsed = parseRoomChannelKey(key);
        if (!parsed || parsed.roomId !== this.opts.roomId || !parsed.peerId) continue;
        const raw = await this.opts.transport.get(key);
        if (!raw) continue;
        let uplink: GuestUplink | null;
        try {
          uplink = normalizeGuestUplink(await unpackRoomPayload(raw, this.opts.keyStr));
        } catch {
          continue; // 不是本房间的包 / 已损坏，跳过即可
        }
        if (!uplink || uplink.peerId !== parsed.peerId) continue;
        if (!this.uplinks.has(uplink.peerId)) {
          this.firstSeen.set(uplink.peerId, now);
          membersChanged = true;
        }
        this.uplinks.set(uplink.peerId, uplink);

        const directive = uplink.pendingDirective;
        if (directive && !this.consumedDirectives.has(directive.directiveId)) {
          this.consumedDirectives.add(directive.directiveId);
          this.pruneConsumed();
          // 指令同时进入事件流：所有端都能看到，guest 据此清除本地待发
          this.snapshot = appendRoomEvent(this.snapshot, { ...directive }, now);
          this.dirty = true;
          try {
            this.opts.onDirective?.(directive, uplink);
          } catch (e) {
            this.opts.onError?.(e instanceof Error ? e : new Error(String(e)));
          }
        }
      }

      const timeout = this.opts.memberTimeoutMs ?? 2 * (this.opts.tickIntervalMs ?? 2000);
      for (const [peerId, uplink] of [...this.uplinks.entries()]) {
        if (now - uplink.at > timeout) {
          this.uplinks.delete(peerId);
          this.firstSeen.delete(peerId);
          membersChanged = true;
        }
      }
      if (membersChanged) {
        const next = refreshRoomSnapshot(this.snapshot, {
          members: this.buildMembers(now),
          now,
        });
        if (next !== this.snapshot) {
          this.snapshot = next;
          this.dirty = true;
        }
        this.opts.onMembersChange?.(this.snapshot.members);
      }

      if (this.dirty) {
        await this.publish();
      }
    } catch (e) {
      this.opts.onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  }

  private buildMembers(now: number): RoomMember[] {
    const members: RoomMember[] = [
      {
        peerId: this.opts.hostPeerId,
        name: this.opts.hostName,
        role: 'dm',
        joinedAt: this.hostJoinedAt || this.snapshot.updatedAt,
        lastSeenSeq: this.snapshot.seq,
      },
    ];
    for (const [peerId, uplink] of this.uplinks) {
      members.push({
        peerId,
        name: uplink.name || '无名',
        role: 'player',
        characterId: uplink.characterId,
        joinedAt: this.firstSeen.get(peerId) ?? now,
        lastSeenSeq: uplink.lastSeq,
      });
    }
    return members.sort((a, b) => a.joinedAt - b.joinedAt);
  }

  private pruneConsumed(): void {
    if (this.consumedDirectives.size <= CONSUMED_DIRECTIVE_LIMIT) return;
    const iterator = this.consumedDirectives.values();
    while (this.consumedDirectives.size > CONSUMED_DIRECTIVE_LIMIT) {
      const oldest = iterator.next();
      if (oldest.done) break;
      this.consumedDirectives.delete(oldest.value);
    }
  }

  /** 主动发布：距上次不足最小间隔就留给下一轮 tick */
  private async publishSoon(): Promise<void> {
    if (this.closed) return;
    const minInterval = this.opts.minPublishIntervalMs ?? 800;
    if (this.now() - this.lastPublishAt < minInterval) {
      this.dirty = true;
      return;
    }
    await this.publish();
  }

  /** 封版并写入中转（不吞错，供首次开播与主动发布复用） */
  private async publishNow(): Promise<void> {
    const payload = await sealRoomPayload(this.snapshot, this.opts.keyStr);
    await this.opts.transport.put(roomChannelKey(this.opts.roomId), payload);
    this.dirty = false;
    this.lastPublishAt = this.now();
    this.opts.onSnapshot?.(this.snapshot);
  }

  private publish(): Promise<void> {
    // 串行化：tick 与事件触发可能同时想发布，排队避免互相覆盖；
    // 周期发布失败只上报不抛出，房间保持存活等下一轮重试
    this.publishChain = this.publishChain
      .then(() => this.publishNow())
      .catch((e: unknown) => {
        this.opts.onError?.(e instanceof Error ? e : new Error(String(e)));
      });
    return this.publishChain;
  }
}
