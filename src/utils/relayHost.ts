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
  ROOM_EVENT_LIMIT,
  appendRoomEvent,
  buildWorldPatch,
  createRoomSnapshot,
  deriveMemberKeyStr,
  normalizeDirectiveMode,
  normalizeGuestUplink,
  parseRoomChannelKey,
  refreshRoomSnapshot,
  roomChannelKey,
  roomControlKey,
  roomFogKey,
  sealRoomPayload,
  unpackRoomPayload,
  type GuestUplink,
  type RoomBeatEvent,
  type RoomCharacterSummary,
  type RoomPhase,
  type RoomPlayableRole,
  type RoomWorldIntro,
  type RoomWorldPatchEvent,
  type RoomDirectiveEvent,
  type RoomRollEvent,
  type RoomControlPayload,
  type RoomFogPayload,
  type RoomMember,
  type RoomSnapshot,
  type RoomTurnEndEvent,
} from './roomProtocol.ts';
import type { RoomTransport } from './roomTransport.ts';

export interface RelayHostTurnEndInput {
  messageId: string;
  sessionId: string;
  speakerName?: string;
  /** 发言角色 id（动态流头像 / 着色用） */
  speakerId?: string;
  content: string;
  /** 战争迷雾：为空表示全场公开 */
  visibleToCharacterIds?: string[];
  /** 简化时间戳；缺省用 host 当前时钟 */
  at?: number;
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
  /**
   * 上行 at 超过该毫秒数视为离线并移出成员列表。
   * 默认 15000：浏览器后台会降频 setInterval，4s 的老默认会把正常玩家误踢。
   */
  memberTimeoutMs?: number;
  /** 两次主动发布之间的最小间隔，防止连续事件把中转打爆 */
  minPublishIntervalMs?: number;
  /**
   * 断线重连恢复：host 刷新页面后从上次的快照继续（seq / 事件流 / 成员历史都保留），
   * 避免 guest 端 seq 倒退后再也拉不到新快照。roomId 不匹配时忽略。
   */
  initialSnapshot?: RoomSnapshot;
  onSnapshot?: (snapshot: RoomSnapshot) => void;
  onMembersChange?: (members: RoomMember[]) => void;
  onDirective?: (directive: RoomDirectiveEvent, from: GuestUplink) => void;
  /** 掷骰结果上抛（host 侧可用于提示/记录；事件本身已进公开快照） */
  onRoll?: (roll: RoomRollEvent, from: GuestUplink) => void;
  /**
   * 战争迷雾：私密 turnEnd 的全量副本（房主本地视角，DM 自己全都能看），
   * 每次投递分发后回调；不进公共 events。
   */
  onFogEvents?: (events: RoomTurnEndEvent[]) => void;
  onError?: (error: Error) => void;
}

/** 已消费指令 id 的留存上限，超出丢旧防内存膨胀 */
const CONSUMED_DIRECTIVE_LIMIT = 200;
/** 已消费掷骰 id 的留存上限 */
const CONSUMED_ROLL_LIMIT = 200;

export class RelayHost {
  private readonly opts: RelayHostOptions;
  private readonly now: () => number;
  private snapshot: RoomSnapshot;
  private readonly uplinks = new Map<string, GuestUplink>();
  private readonly firstSeen = new Map<string, number>();
  private readonly consumedDirectives = new Set<string>();
  private readonly consumedRolls = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private publishChain: Promise<void> = Promise.resolve();
  private dirty = false;
  private lastPublishAt = 0;
  private running = false;
  private closed = false;
  private hostJoinedAt = 0;
  /** 房主对玩家角色的指派（覆盖 guest 自己声明的 characterId） */
  private readonly characterAssignments = new Map<string, string>();
  /** 指派来源：'claim' = 玩家在大厅认领；'assign' = 房主改派。超时/踢人时清理 */
  private readonly roleSources = new Map<string, 'claim' | 'assign'>();
  /** 被踢出的 peerId 黑名单：再次出现的上行直接忽略，不能靠清槽位阻止其回来 */
  private readonly kickedPeers = new Set<string>();
  /** 被踢成员声明的派生秘密：同一浏览器重连（换 peerId 但复用 sessionStorage）也拒绝 */
  private readonly kickedSecrets = new Set<string>();
  /** 上一次 syncWorldState 的世界账本，用于生成增量事件 */
  private prevWorldForPatch: WorldLedger | null = null;
  /** 各成员 #f/ 槽位的待写批次（peerId → 该成员可见的私密事件） */
  private readonly fogBatches = new Map<string, RoomTurnEndEvent[]>();
  /** 各成员上行声明过的派生秘密（kick / 超时后清空） */
  private readonly memberSecrets = new Map<string, string>();
  /** 房主本地全量私密事件（含全部接收者），供 DM 面板渲染与补发 */
  private readonly hostFogEvents: RoomTurnEndEvent[] = [];
  private fogDirty = false;
  /** 以 host 本机时钟记录每个 peerId 最近一次收到新心跳的时间，避免跨端时钟偏差导致误踢 */
  private readonly lastSeenAt = new Map<string, number>();
  /** 已超时移除的成员最后一次上行的 at，防止中转残留旧文件在下一轮被重新复活 */
  private readonly expiredUplinkAt = new Map<string, number>();

  constructor(options: RelayHostOptions) {
    this.opts = options;
    this.now = options.now || (() => Date.now());
    const base = createRoomSnapshot({
      roomId: options.roomId,
      hostPeerId: options.hostPeerId,
      activeSessionId: options.activeSessionId,
      now: this.now(),
    });
    const resumed =
      options.initialSnapshot && options.initialSnapshot.roomId === options.roomId
        ? { ...options.initialSnapshot, closedAt: undefined }
        : null;
    this.snapshot = resumed ?? base;
    if (resumed) {
      // 续播时把已有指令标记为已消费，避免恢复瞬间重复上抛
      for (const event of resumed.events) {
        if (event.kind === 'directive') this.consumedDirectives.add(event.directiveId);
        if (event.kind === 'roll') this.consumedRolls.add(event.rollId);
      }
      this.pruneConsumed();
      this.pruneConsumedRolls();
      // 续播 / 房主移交接管时恢复已有角色占用与指派，避免首次 applyRoleState 清空现有绑定
      for (const role of resumed.playableRoles) {
        if (role.claimedByPeerId && role.claimedByPeerId !== options.hostPeerId) {
          this.characterAssignments.set(role.claimedByPeerId, role.id);
          this.roleSources.set(role.claimedByPeerId, 'claim');
        }
      }
      for (const m of resumed.members) {
        if (m.peerId !== options.hostPeerId && m.characterId && !this.characterAssignments.has(m.peerId)) {
          this.characterAssignments.set(m.peerId, m.characterId);
          this.roleSources.set(m.peerId, 'assign');
        }
      }
    }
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

  /**
   * 测试 / 调试：立即驱动一轮轮询。
   * 生产走 setInterval，单测用它把「等 sleep 碰运气」换成确定性推进。
   */
  async pollOnce(): Promise<void> {
    if (!this.running || this.closed) return;
    await this.tick();
  }

  /** 关闭房间：打上 closedAt 再广播一次，guest 看到后会停止轮询 */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.stop();
    this.snapshot = { ...this.snapshot, closedAt: this.now() };
    await this.publish();
  }

  /**
   * 房主移交：把权威权转交给指定成员。
   *
   * 做法是把一条加密控制帧写到 `R<roomId>#ctl`，随后自己停止轮询降级为普通 guest；
   * 目标 guest 轮询到 `newHostPeerId` 指向自己的帧后，用当前快照（hostPeerId 换成自己）
   * 新建 RelayHost 接管 `R<roomId>` 的写入与 seq 推进。
   */
  async handoverTo(newHostPeerId: string): Promise<void> {
    if (this.closed) throw new Error('房间已关闭');
    if (!newHostPeerId) throw new Error('缺少移交目标');
    // 先把未发布的权威状态推出去，保证接手方拿到的是最新 seq / 事件流
    if (this.dirty) await this.publish();
    await this.flushFog();
    const payload: RoomControlPayload = {
      format: 'starlore-room-control',
      kind: 'handover',
      roomId: this.opts.roomId,
      newHostPeerId,
      at: this.now(),
    };
    await this.opts.transport.put(
      roomControlKey(this.opts.roomId),
      await sealRoomPayload(payload, this.opts.keyStr)
    );
    this.stop();
  }

  /** 本地一轮 AI 回复结束：追加 turnEnd 事件并推进回合数 */
  async pushTurnEnd(input: RelayHostTurnEndInput): Promise<void> {
    const now = this.now();
    const turn = this.snapshot.turn + 1;
    const event: RoomTurnEndEvent = {
      kind: 'turnEnd',
      turn,
      messageId: input.messageId,
      sessionId: input.sessionId,
      speakerName: input.speakerName,
      speakerId: input.speakerId,
      content: input.content,
      visibleToCharacterIds: input.visibleToCharacterIds,
      at: input.at ?? now,
    };
    // 回合数推进对所有端可见（即使内容是私密的），seq 照常前进
    this.snapshot = refreshRoomSnapshot(this.snapshot, { turn, now });
    if (event.visibleToCharacterIds && event.visibleToCharacterIds.length > 0) {
      // 战争迷雾：私密事件绝不进公共 events，改走成员专属加密槽位
      this.hostFogEvents.push(event);
      if (this.hostFogEvents.length > ROOM_EVENT_LIMIT) {
        this.hostFogEvents.splice(0, this.hostFogEvents.length - ROOM_EVENT_LIMIT);
      }
      this.distributeFogEvent(event);
      this.opts.onFogEvents?.([...this.hostFogEvents]);
      await this.publishSoon();
      await this.flushFog();
      return;
    }
    this.snapshot = appendRoomEvent(this.snapshot, event, now);
    await this.publishSoon();
  }

  /** 把一条私密事件分发到各合格成员的批次（绑定角色在名单内且已声明秘密） */
  private distributeFogEvent(event: RoomTurnEndEvent): void {
    const visible = new Set(event.visibleToCharacterIds ?? []);
    for (const [peerId, uplink] of this.uplinks) {
      const char = this.characterAssignments.get(peerId) ?? uplink.characterId;
      if (!char || !visible.has(char) || !uplink.secret) continue;
      const batch = [...(this.fogBatches.get(peerId) ?? []), event];
      if (batch.length > ROOM_EVENT_LIMIT) {
        batch.splice(0, batch.length - ROOM_EVENT_LIMIT);
      }
      this.fogBatches.set(peerId, batch);
    }
    this.fogDirty = true;
  }

  /**
   * 把待写批次封版 PUT 到各成员的 `#f/<peerId>` 槽位；
   * 没有成员的旧槽位覆写成空块，避免残留上一段剧情。
   */
  private async flushFog(): Promise<void> {
    if (!this.fogDirty) return;
    const writes: Promise<void>[] = [];
    for (const [peerId, events] of this.fogBatches) {
      const secret = this.memberSecrets.get(peerId);
      if (!secret) continue;
      writes.push(this.writeFogBlock(peerId, secret, events));
    }
    for (const [peerId, secret] of this.memberSecrets) {
      if (!this.fogBatches.has(peerId)) {
        writes.push(this.writeFogBlock(peerId, secret, []));
      }
    }
    await Promise.all(writes);
    this.fogDirty = false;
  }

  private async writeFogBlock(
    peerId: string,
    memberSecret: string,
    events: RoomTurnEndEvent[]
  ): Promise<void> {
    try {
      const keyStr = await deriveMemberKeyStr(this.opts.keyStr, memberSecret);
      const payload: RoomFogPayload = {
        format: 'starlore-room-fog',
        roomId: this.opts.roomId,
        events,
      };
      await this.opts.transport.put(
        roomFogKey(this.opts.roomId, peerId),
        await sealRoomPayload(payload, keyStr)
      );
    } catch (e) {
      this.opts.onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  }

  /** 成员被移出 / 离线：清空其派生秘密与槽位内容 */
  private clearFogFor(peerId: string): void {
    const secret = this.memberSecrets.get(peerId);
    if (secret) void this.writeFogBlock(peerId, secret, []);
    this.memberSecrets.delete(peerId);
    this.fogBatches.delete(peerId);
  }

  /**
   * 用当前权威角色表重建某成员的批次：用于补发历史私密事件（新加入成员）
   * 或房主改派角色后重算可见性。
   */
  private rebuildFogBatch(peerId: string): void {
    const uplink = this.uplinks.get(peerId);
    if (!uplink?.secret) return;
    const char = this.characterAssignments.get(peerId) ?? uplink.characterId;
    if (!char) return;
    const events = this.hostFogEvents.filter((e) =>
      e.visibleToCharacterIds?.includes(char)
    );
    if (events.length > ROOM_EVENT_LIMIT) {
      events.splice(0, events.length - ROOM_EVENT_LIMIT);
    }
    this.fogBatches.set(peerId, events);
    this.fogDirty = true;
  }

  /** 世界账本增量事件（由调用方用 buildWorldPatch 算好） */
  async pushWorldPatch(patch: RoomWorldPatchEvent): Promise<void> {
    this.snapshot = appendRoomEvent(
      this.snapshot,
      { ...patch, at: patch.at ?? this.now() },
      this.now()
    );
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

  /**
   * host 权威世界账本的唯一入口：内部记住上一次值，
   * 只有 location / weather / 在场角色确有变化时才广播 worldPatch。
   */
  syncWorldState(worldState: WorldLedger | null): void {
    const patch = buildWorldPatch(this.prevWorldForPatch, worldState);
    this.prevWorldForPatch = worldState;
    this.setWorldState(worldState);
    if (patch) void this.pushWorldPatch(patch);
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
    this.snapshot = appendRoomEvent(
      this.snapshot,
      { kind: 'beat', beat, at: this.now() },
      this.now()
    );
    await this.publishSoon();
  }

  /** host 权威角色表：guest 选角与成员徽标都以这份列表为准 */
  setCharacters(characters: RoomCharacterSummary[]): void {
    const next = refreshRoomSnapshot(this.snapshot, { characters, now: this.now() });
    if (next !== this.snapshot) {
      this.snapshot = next;
      this.dirty = true;
    }
    void this.publishSoon();
  }

  /** 大厅 / 跑团阶段切换（lobby → playing） */
  setRoomPhase(phase: RoomPhase): void {
    const next = refreshRoomSnapshot(this.snapshot, { roomPhase: phase, now: this.now() });
    if (next !== this.snapshot) {
      this.snapshot = next;
      this.dirty = true;
    }
    void this.publishSoon();
  }

  /**
   * 房主自己（DM）发出的指令：直接进事件流，guest 端可见；
   * 不进 consumedDirectives（那是 guest 上行去重用），也不回调 onDirective。
   */
  appendDirective(directive: RoomDirectiveEvent): void {
    const at = this.now();
    this.snapshot = appendRoomEvent(this.snapshot, { ...directive, at }, at);
    this.dirty = true;
    void this.publishSoon();
  }

  /** 房主下发世界观简介（标题 / 摘要 / 规则模式）；传 undefined 清除 */
  setWorldIntro(intro: RoomWorldIntro | undefined): void {
    const next = refreshRoomSnapshot(this.snapshot, { worldIntro: intro, now: this.now() });
    if (next !== this.snapshot) {
      this.snapshot = next;
      this.dirty = true;
    }
    void this.publishSoon();
  }

  /**
   * 房主设置开放认领的角色槽位。已有占用关系按角色 id 保留；
   * 被移除的角色，其占用与指派一并清理。
   */
  setPlayableRoles(roles: Array<{ id: string; name: string; title?: string }>): void {
    const keptIds = new Set(roles.map((r) => r.id));
    for (const [peerId, charId] of [...this.characterAssignments.entries()]) {
      if (!keptIds.has(charId)) {
        this.characterAssignments.delete(peerId);
        this.roleSources.delete(peerId);
      }
    }
    this.applyRoleState(roles.map((r) => ({ ...r })));
  }

  /** 某角色当前被哪个成员占用（房主改派与玩家认领共用一张表） */
  private findClaimant(roleId: string): string | undefined {
    for (const [peerId, charId] of this.characterAssignments) {
      if (charId === roleId) return peerId;
    }
    return undefined;
  }

  /**
   * 处理玩家上行里的 requestedRoleId。
   * - playing 阶段只允许房主改派，忽略玩家请求；
   * - null / ''：放弃自己认领的角色（仅动 'claim' 来源，不碰房主指派）；
   * - 认领先到先得；改选时先释放自己原有的认领。
   */
  private handleRoleRequest(peerId: string, roleId: string | null): void {
    if (peerId === this.opts.hostPeerId) return;
    const requested = typeof roleId === 'string' ? roleId : '';
    // 跑团中冻结认领：只能由房主 assignMemberRole 调整
    if (this.snapshot.roomPhase !== 'lobby') return;

    const source = this.roleSources.get(peerId);
    const current = this.characterAssignments.get(peerId);

    if (!requested) {
      // 放弃认领：只释放玩家自己认领的角色
      if (source !== 'claim' || !current) return;
      this.characterAssignments.delete(peerId);
      this.roleSources.delete(peerId);
      this.rebuildFogBatch(peerId);
      this.applyRoleState();
      return;
    }
    if (current === requested) return;
    if (!this.snapshot.playableRoles.some((r) => r.id === requested)) return;
    const claimant = this.findClaimant(requested);
    if (claimant && claimant !== peerId) return;
    // 改选：先释放自己原来认领的角色
    if (source === 'claim' && current) {
      this.characterAssignments.delete(peerId);
      this.rebuildFogBatch(peerId);
    }
    this.characterAssignments.set(peerId, requested);
    this.roleSources.set(peerId, 'claim');
    this.rebuildFogBatch(peerId);
    this.applyRoleState();
  }

  /** 重算 playableRoles 的占用标记与成员表绑定，一次性广播 */
  private applyRoleState(overrideRoles?: RoomPlayableRole[]): void {
    const base =
      overrideRoles ??
      this.snapshot.playableRoles.map((role) => ({ ...role, claimedByPeerId: undefined }));
    const nextRoles = base.map((role) => {
      const claimedByPeerId = this.findClaimant(role.id);
      return claimedByPeerId
        ? { ...role, claimedByPeerId }
        : { ...role, claimedByPeerId: undefined };
    });
    const next = refreshRoomSnapshot(this.snapshot, {
      playableRoles: nextRoles,
      members: this.buildMembers(this.now()),
      now: this.now(),
    });
    if (next !== this.snapshot) {
      this.snapshot = next;
      this.dirty = true;
    }
    this.opts.onMembersChange?.(this.snapshot.members);
    void this.publishSoon();
  }

  /** 房主指派 / 改派某个玩家的角色（覆盖 guest 自己声明的绑定） */
  assignMemberCharacter(peerId: string, characterId: string | undefined): void {
    if (characterId) {
      // 互斥：同一角色只能被一个成员占用，改派先释放原占用者
      const previous = this.findClaimant(characterId);
      if (previous && previous !== peerId) {
        this.characterAssignments.delete(previous);
        this.roleSources.delete(previous);
        this.rebuildFogBatch(previous);
      }
      this.characterAssignments.set(peerId, characterId);
      this.roleSources.set(peerId, 'assign');
    } else {
      this.characterAssignments.delete(peerId);
      this.roleSources.delete(peerId);
    }
    // 改派会改变私密事件的可见性：按新角色重建该成员的投递批次
    this.rebuildFogBatch(peerId);
    this.applyRoleState();
  }

  /** 语义别名：协议层把「指派角色」叫作 assignMemberRole，二者行为一致 */
  assignMemberRole(peerId: string, characterId?: string): void {
    this.assignMemberCharacter(peerId, characterId);
  }

  /** 房主把玩家移出房间：加入黑名单并立刻从成员表剔除，之后其上行不再被接纳 */
  kickMember(peerId: string): void {
    this.kickedPeers.add(peerId);
    // 同一浏览器（复用 sessionStorage 的 memberSecret）换新 peerId 重连也一并拦下；
    // 全新会话没有历史凭证，仍可能换昵称重新加入——UI 已如实提示房主
    const secret = this.uplinks.get(peerId)?.secret;
    if (secret) this.kickedSecrets.add(secret);
    if (!this.uplinks.has(peerId)) return;
    this.clearFogFor(peerId);
    this.uplinks.delete(peerId);
    this.firstSeen.delete(peerId);
    this.lastSeenAt.delete(peerId);
    this.expiredUplinkAt.delete(peerId);
    this.memberSecrets.delete(peerId);
    this.characterAssignments.delete(peerId);
    this.roleSources.delete(peerId);
    this.applyRoleState();
  }

  // ── 内部 ─────────────────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    if (!this.running || this.closed) return;
    try {
      const now = this.now();
      const prefix = `${roomChannelKey(this.opts.roomId)}${ROOM_UPLINK_PREFIX}`;
      const keys = await this.opts.transport.listKeys(prefix);
      const timeout = this.opts.memberTimeoutMs ?? 15000;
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
        // 黑名单：被房主踢出的 peerId / 同浏览器秘密直接拒绝进入成员列表（其旧槽位也已清空）
        if (this.kickedPeers.has(uplink.peerId) || (uplink.secret && this.kickedSecrets.has(uplink.secret))) {
          continue;
        }
        // 同一份已超时的残留上行不再复活，直到对方写出新的心跳时间戳
        if (this.expiredUplinkAt.get(uplink.peerId) === uplink.at) continue;
        const prevUplink = this.uplinks.get(uplink.peerId);
        if (!prevUplink) {
          this.firstSeen.set(uplink.peerId, now);
          this.lastSeenAt.set(uplink.peerId, now);
          this.expiredUplinkAt.delete(uplink.peerId);
          membersChanged = true;
        } else if (prevUplink.at !== uplink.at) {
          this.lastSeenAt.set(uplink.peerId, now);
          this.expiredUplinkAt.delete(uplink.peerId);
        }
        this.uplinks.set(uplink.peerId, uplink);
        // 玩家角色请求：认领 / 改选 / 放弃统一走这里（playing 阶段会被忽略）
        this.handleRoleRequest(uplink.peerId, uplink.requestedRoleId ?? null);
        // 学到（或轮换）成员秘密：用最新上行重建其私密批次并补发历史可见事件
        // （自己遗留的槽位不算成员，跳过以免产生无意义批次）
        if (
          uplink.secret &&
          uplink.peerId !== this.opts.hostPeerId &&
          this.memberSecrets.get(uplink.peerId) !== uplink.secret
        ) {
          this.memberSecrets.set(uplink.peerId, uplink.secret);
          this.rebuildFogBatch(uplink.peerId);
        }

        const directive = uplink.pendingDirective;
        if (directive && !this.consumedDirectives.has(directive.directiveId)) {
          this.consumedDirectives.add(directive.directiveId);
          this.pruneConsumed();
          // 指令同时进入事件流：所有端都能看到，guest 据此清除本地待发
          this.snapshot = appendRoomEvent(this.snapshot, { ...directive }, now);
          this.dirty = true;
          // 只有 IC 进 DM 收集箱；OOC 只进房间动态，不惊动 DM
          if (normalizeDirectiveMode(directive.mode) !== 'ooc') {
            try {
              this.opts.onDirective?.(directive, uplink);
            } catch (e) {
              this.opts.onError?.(e instanceof Error ? e : new Error(String(e)));
            }
          }
        }

        const roll = uplink.pendingRoll;
        if (roll && !this.consumedRolls.has(roll.rollId)) {
          this.consumedRolls.add(roll.rollId);
          this.pruneConsumedRolls();
          this.snapshot = appendRoomEvent(this.snapshot, { ...roll }, now);
          this.dirty = true;
          try {
            this.opts.onRoll?.(roll, uplink);
          } catch (e) {
            this.opts.onError?.(e instanceof Error ? e : new Error(String(e)));
          }
        }
      }

      let releasedRole = false;
      for (const [peerId, uplink] of [...this.uplinks.entries()]) {
        const seenAt = this.lastSeenAt.get(peerId) ?? now;
        if (now - seenAt > timeout) {
          this.clearFogFor(peerId);
          this.uplinks.delete(peerId);
          this.firstSeen.delete(peerId);
          this.lastSeenAt.delete(peerId);
          this.expiredUplinkAt.set(peerId, uplink.at);
          this.memberSecrets.delete(peerId);
          // 超时离线释放其角色占用与认领来源，避免旧角色被卡死
          if (this.characterAssignments.delete(peerId)) {
            this.roleSources.delete(peerId);
            releasedRole = true;
          }
          membersChanged = true;
        }
      }
      // 角色占用变化要重算 playableRoles.claimedByPeerId（members 重建在下方统一进行）
      if (releasedRole) this.applyRoleState();
      // 成员变化（加入/剔除）或在线状态翻转（online↔away）都要重算并广播，
      // 否则「暂离」标记永远不会刷新
      const nextMembers = this.buildMembers(now);
      const prevMembers = this.snapshot.members;
      const presenceChanged =
        membersChanged ||
        nextMembers.length !== prevMembers.length ||
        nextMembers.some((m, i) => {
          const prev = prevMembers[i];
          return !prev || prev.presence !== m.presence || prev.characterId !== m.characterId;
        });
      if (presenceChanged) {
        const next = refreshRoomSnapshot(this.snapshot, {
          members: nextMembers,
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
      // 私密投递独立于公共快照发布节流，自己走一轮
      await this.flushFog();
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
      // 接管后自己遗留的上行槽位不再算成员，否则房主会重复出现两次
      if (peerId === this.opts.hostPeerId) continue;
      const timeout = this.opts.memberTimeoutMs ?? 15000;
      const seenAt = this.lastSeenAt.get(peerId) ?? now;
      const stale = now - seenAt > timeout * 0.5;
      members.push({
        peerId,
        name: uplink.name || '无名',
        role: 'player',
        characterId: this.characterAssignments.get(peerId) ?? uplink.characterId,
        joinedAt: this.firstSeen.get(peerId) ?? now,
        lastSeenSeq: uplink.lastSeq,
        presence: stale ? 'away' : 'online',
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

  private pruneConsumedRolls(): void {
    if (this.consumedRolls.size <= CONSUMED_ROLL_LIMIT) return;
    const iterator = this.consumedRolls.values();
    while (this.consumedRolls.size > CONSUMED_ROLL_LIMIT) {
      const oldest = iterator.next();
      if (oldest.done) break;
      this.consumedRolls.delete(oldest.value);
    }
  }

  /** 主动发布：距上次不足最小间隔就留给下一轮 tick */
  private async publishSoon(): Promise<void> {
    // stop() / handoverTo() 之后，在途的 tick 不得再写快照（异步清理竞态）
    if (!this.running || this.closed) return;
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
    // 已停止且未关闭（stop 后残留的 tick）直接丢弃本次发布；
    // close() 走的是 closed=true 分支，仍会写出最后一帧。
    if (!this.running && !this.closed) return Promise.resolve();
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
