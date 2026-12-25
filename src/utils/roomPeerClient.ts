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
  type RoomRollEvent,
  type RoomSnapshot,
  type RoomTurnEndEvent,
} from './roomProtocol.ts';
import { rollDiceExpression } from './trpgEngine.ts';
import type { RoomTransport } from './roomTransport.ts';
import { OutboundCommandQueue, nextReconnectDelayMs } from './roomReconnect.ts';
import { uid } from './id.ts';

export interface RoomPeerOptions {
  roomId: string;
  keyStr: string;
  peerId: string;
  name: string;
  role?: RoomRole;
  characterId?: string;
  /** 想认领的角色 id（可由 sessionStorage 恢复）；null 表示放弃认领 */
  requestedRoleId?: string | null;
  /** 大厅准备状态 */
  ready?: boolean;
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
  /** 离线/连续发送指令时的幂等排队缓冲（重连或前一条回执后按序补发） */
  private readonly directiveQueue = new OutboundCommandQueue<RoomDirectiveEvent>();
  /** 待处理的掷骰事件：单槽位，host 回执进快照后清空 */
  private pendingRoll: RoomRollEvent | null = null;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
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
  /** 想认领的角色：随每次上行带给 host，重连时复用 sessionStorage 恢复值 */
  private requestedRoleId: string | null;
  private ready: boolean;

  constructor(options: RoomPeerOptions) {
    this.opts = options;
    this.now = options.now || (() => Date.now());
    this.peerId =
      options.peerId.replace(/[^A-Za-z0-9_.@-]/g, '-').slice(0, 48) || uid('p');
    this.memberSecret = options.memberSecret || createMemberSecret();
    this.requestedRoleId = options.requestedRoleId ?? null;
    this.ready = options.ready === true;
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
    try {
      await this.putUplink(this.opts.initialLastSeq ?? 0);
    } catch (e) {
      this.running = false;
      throw e;
    }
    this.scheduleNextTick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** 根据连续失败次数计算退避间隔（正常时使用 pollIntervalMs，故障时指数退避封顶） */
  private scheduleNextTick(): void {
    if (!this.running) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const baseInterval = this.opts.pollIntervalMs ?? 2000;
    const delay =
      this.failures > 0
        ? Math.max(
            baseInterval,
            nextReconnectDelayMs(this.failures - 1, { maxAttempts: 0 }) ?? baseInterval
          )
        : baseInterval;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick().finally(() => this.scheduleNextTick());
    }, delay);
  }

  /**
   * 发送指令：ic（默认）进 DM 收集箱；ooc 只进房间动态流，不进 DM。
   * 返回 directiveId，guest UI 可据此跟踪「已送达 / 已进入动态流」。
   */
  async sendDirective(
    text: string,
    options?: { mode?: 'ic' | 'ooc'; characterId?: string; characterName?: string }
  ): Promise<string | null> {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const directiveId = uid('dir');
    const directive: RoomDirectiveEvent = {
      kind: 'directive',
      directiveId,
      authorPeerId: this.peerId,
      authorName: this.opts.name,
      text: trimmed,
      mode: options?.mode ?? 'ic',
      characterId: options?.characterId,
      characterName: options?.characterName,
      at: this.now(),
    };
    if (this.pendingDirective) {
      this.directiveQueue.enqueue(directiveId, directive, directive.at);
    } else {
      this.pendingDirective = directive;
    }
    await this.putUplink(this.snapshot?.seq ?? 0);
    return directiveId;
  }

  /**
   * 联机掷骰：本地用 trpgEngine 计算结果，随上行带给 host 写进事件流。
   * secretToDm = true 时只有房主与本人可见。表达式非法返回 null。
   */
  async sendRoll(expression: string, secretToDm: boolean): Promise<string | null> {
    const result = rollDiceExpression(expression);
    if (!result) return null;
    const rollId = uid('roll');
    this.pendingRoll = {
      kind: 'roll',
      rollId,
      peerId: this.peerId,
      authorName: this.opts.name,
      expression: result.expression,
      total: result.total,
      summaryText: result.summaryText,
      secretToDm: secretToDm === true,
      at: this.now(),
    };
    await this.putUplink(this.snapshot?.seq ?? 0);
    return rollId;
  }

  /**
   * 认领 / 放弃角色：更新本地意图并立即上行，host 先到先得（已被占用则忽略）。
   * 传 null 表示放弃当前认领。
   */
  async requestRole(roleId: string | null): Promise<void> {
    this.requestedRoleId = roleId && roleId.trim() ? roleId : null;
    await this.putUplink(this.snapshot?.seq ?? 0);
  }

  /** 大厅准备状态：随下一次心跳带给 host */
  async setReady(ready: boolean): Promise<void> {
    this.ready = ready === true;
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
        this.clearAcknowledgedRoll(snapshot);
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
      this.failures += 1;
      const limit = this.opts.hostAwayAfterFailures ?? 5;
      if (this.failures >= limit) {
        this.opts.onHostAway?.();
      }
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
      this.directiveQueue.ack(pending.directiveId);
      const drained = this.directiveQueue.drain();
      this.pendingDirective = drained[0]?.payload ?? null;
      for (let i = 1; i < drained.length; i += 1) {
        this.directiveQueue.ack(drained[i].id);
        this.directiveQueue.enqueue(drained[i].id, drained[i].payload, drained[i].queuedAt);
      }
    }
  }

  /** host 把掷骰写进事件流后，guest 下次拉到快照即可清除本地待发 */
  private clearAcknowledgedRoll(snapshot: RoomSnapshot): void {
    const pending = this.pendingRoll;
    if (!pending) return;
    const echoed = snapshot.events.some(
      (event) => event.kind === 'roll' && event.rollId === pending.rollId
    );
    if (echoed) {
      this.pendingRoll = null;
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
      pendingRoll: this.pendingRoll,
      requestedRoleId: this.requestedRoleId ?? null,
      ready: this.ready,
      secret: this.memberSecret,
    };
    const payload = await sealRoomPayload(uplink, this.opts.keyStr);
    await this.opts.transport.put(roomUplinkKey(this.opts.roomId, this.peerId), payload);
  }
}
