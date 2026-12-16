import assert from 'node:assert/strict';
import test from 'node:test';
import { RelayHost } from '../src/utils/relayHost.ts';
import { RoomPeerClient } from '../src/utils/roomPeerClient.ts';
import {
  ROOM_SCHEMA_VERSION,
  deriveMemberKeyStr,
  normalizeRoomControlPayload,
  normalizeRoomFogPayload,
  roomControlKey,
  roomFogKey,
  roomUplinkKey,
  sealRoomPayload,
  unpackRoomPayload,
  type GuestUplink,
  type RoomDirectiveEvent,
  type RoomSnapshot,
  type RoomTurnEndEvent,
} from '../src/utils/roomProtocol.ts';
import type { RoomTransport } from '../src/utils/roomTransport.ts';

/** 内存假传输：与三处中转同语义（put 覆盖、get 读取、listKeys 前缀列举） */
class FakeTransport implements RoomTransport {
  readonly store = new Map<string, string>();
  put(key: string, payload: string): Promise<void> {
    this.store.set(key, payload);
    return Promise.resolve();
  }
  get(key: string): Promise<string | null> {
    return Promise.resolve(this.store.get(key) ?? null);
  }
  listKeys(prefix: string): Promise<string[]> {
    return Promise.resolve([...this.store.keys()].filter((k) => k.startsWith(prefix)));
  }
}

const KEY_STR = (() => {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = 255 - i;
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
})();

const ROOM_ID = 'ROOMTEST';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 轮询等待某个条件成立：并行跑全量测试时 CPU 忙，固定 sleep 容易提前醒来，
 * 这里统一改成「等到条件成立为止」，超时才报错，避免偶发失败。
 * 条件可以是同步断言，也可以是异步读取中转槽位后再判断。
 */
async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
  stepMs = 10
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(stepMs);
  }
  throw new Error('waitFor 超时：条件在预期时间内没有成立');
}

async function guestUplink(
  transport: FakeTransport,
  peerId: string,
  patch: Partial<GuestUplink> = {}
): Promise<void> {
  const uplink: GuestUplink = {
    schemaVersion: ROOM_SCHEMA_VERSION,
    format: 'starlore-room-uplink',
    peerId,
    name: peerId,
    role: 'player',
    lastSeq: 0,
    at: Date.now(),
    pendingDirective: null,
    ...patch,
  };
  await transport.put(roomUplinkKey(ROOM_ID, peerId), await sealRoomPayload(uplink, KEY_STR));
}

test('host 开播：初始快照包含 DM 成员并广播', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: '地下城主',
    activeSessionId: 'sess-1',
    transport,
  });
  await host.start();
  host.stop();

  assert.equal(host.currentSnapshot.members.length, 1);
  assert.equal(host.currentSnapshot.members[0].role, 'dm');
  const raw = transport.store.get(`R${ROOM_ID}`);
  assert.ok(raw, '初始快照应已写入中转');
});

test('host 轮询发现成员、上抛指令、剔除离线', async () => {
  const transport = new FakeTransport();
  const directives: string[] = [];
  const membersSeen: number[] = [];
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    memberTimeoutMs: 140,
    minPublishIntervalMs: 0,
    onDirective: (d) => directives.push(d.text),
    onMembersChange: (m) => membersSeen.push(m.length),
  });
  await host.start();

  // 新成员加入（带一条待处理指令）
  await guestUplink(transport, 'p-guest', {
    pendingDirective: {
      kind: 'directive',
      directiveId: 'dir-1',
      authorPeerId: 'p-guest',
      authorName: 'p-guest',
      text: '我检定侦查',
      at: Date.now(),
    },
  });
  await waitFor(() => directives.length === 1 && membersSeen.includes(2));
  assert.deepEqual(directives, ['我检定侦查']);
  assert.ok(membersSeen.some((n) => n === 2), '成员列表应变为 2 人');

  // 指令只上抛一次；随后该成员停止心跳 → 超时剔除
  await waitFor(
    () => host.currentSnapshot.events.filter((e) => e.kind === 'directive').length === 1
  );
  assert.deepEqual(directives, ['我检定侦查']);

  await waitFor(() => host.currentSnapshot.members.length === 1);
  const finalMembers = host.currentSnapshot.members;
  assert.equal(finalMembers.length, 1, '离线成员应被剔除');
  await host.close();
  assert.ok(host.isClosed);
  assert.ok(host.currentSnapshot.closedAt);
});

test('host pushTurnEnd 记录事件并推进回合', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 50,
    minPublishIntervalMs: 0,
  });
  await host.start();
  await host.pushTurnEnd({
    messageId: 'msg-1',
    sessionId: 'sess-1',
    speakerName: 'AI',
    content: '夜色降临。',
  });
  host.stop();

  assert.equal(host.currentSnapshot.turn, 1);
  const event = host.currentSnapshot.events.at(-1);
  assert.ok(event && event.kind === 'turnEnd');
  assert.equal(event.content, '夜色降临。');
  assert.equal(event.visibleToCharacterIds, undefined);
});

test('host / guest 端到端：加入、指令上行、公开回合事件下发', async () => {
  const transport = new FakeTransport();
  const seenByGuest: RoomSnapshot[] = [];
  let guestDirective: string | null = null;

  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
    onDirective: (d) => {
      guestDirective = d.text;
    },
  });
  await host.start();

  const peer = new RoomPeerClient({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    peerId: 'p-guest',
    name: '旅人',
    transport,
    pollIntervalMs: 20,
    onSnapshot: (snap) => seenByGuest.push(snap),
  });
  await peer.start();

  // guest 应拉到含 DM 的快照
  await waitFor(() => seenByGuest.length >= 1);
  assert.ok(seenByGuest[0].members.some((m) => m.role === 'dm'));

  // guest 发言 → host 收到
  await peer.sendDirective('我推开酒馆的门');
  await waitFor(() => guestDirective === '我推开酒馆的门');
  assert.equal(guestDirective, '我推开酒馆的门');

  // host 回合结束（公开）→ guest 增量收到 turnEnd
  await host.pushTurnEnd({
    messageId: 'msg-9',
    sessionId: 'sess-1',
    speakerName: '旁白',
    content: '门轴吱呀作响。',
  });
  await waitFor(() =>
    seenByGuest.at(-1)?.events.some((e) => e.kind === 'turnEnd' && e.messageId === 'msg-9') ===
    true
  );

  const last = seenByGuest.at(-1);
  assert.ok(last);
  assert.ok(last.seq >= 2);
  const turnEnd = last.events.find((e) => e.kind === 'turnEnd' && e.messageId === 'msg-9');
  assert.ok(turnEnd, 'guest 应看到 host 的公开 turnEnd 事件');
  await waitFor(() => peer.pendingText === null);
  assert.equal(peer.pendingText, null, '指令被 host 认领后 guest 应清除待发');

  // host 关闭 → guest 收到 closed 提示
  await host.close();
  await waitFor(() => seenByGuest.at(-1) !== last);
  const afterClose = seenByGuest.at(-1);
  assert.ok(afterClose?.closedAt, 'guest 应感知房间关闭');

  peer.stop();
});

test('guest 离线检测：host 快照消失后触发 onHostAway', async () => {
  const transport = new FakeTransport();
  let away = false;
  const peer = new RoomPeerClient({
    roomId: 'NOHOST01',
    keyStr: KEY_STR,
    peerId: 'p-guest',
    name: '旅人',
    transport,
    pollIntervalMs: 10,
    hostAwayAfterFailures: 2,
    onHostAway: () => {
      away = true;
    },
  });
  await peer.start();
  await waitFor(() => away);
  assert.equal(away, true);
  peer.stop();
});

// ---------- V0.5.0A 底座：断线恢复 / 在线状态 / 房主管理 ----------

test('断线重连：initialSnapshot 续播保留事件与 seq，且不重复上抛旧指令', async () => {
  const transport = new FakeTransport();
  const received: RoomDirectiveEvent[] = [];
  const base = {
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
    onDirective: (d: RoomDirectiveEvent) => received.push(d),
  };
  const first = new RelayHost(base);
  await first.start();
  await guestUplink(transport, 'p-guest');

  const peer = new RoomPeerClient({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    peerId: 'p-guest',
    name: '旅人',
    transport,
    pollIntervalMs: 20,
  });
  await peer.start();
  await peer.sendDirective('调查墙上的抓痕');
  await waitFor(
    () =>
      received.length === 1 &&
      first.currentSnapshot.events.some((e) => e.kind === 'directive')
  );

  const snap = first.currentSnapshot;
  assert.ok(snap.seq > 0);
  assert.equal(snap.events.filter((e) => e.kind === 'directive').length, 1);
  assert.equal(received.length, 1);
  peer.stop();
  await first.stop();

  let duplicated = 0;
  const second = new RelayHost({
    ...base,
    initialSnapshot: snap,
    onDirective: () => {
      duplicated += 1;
    },
  });
  await second.start();
  // 主动跑一轮：恢复前的指令已标记消费，不应再上抛
  await second.pollOnce();
  // seq 不回退，事件流完整保留
  assert.ok(second.currentSnapshot.seq >= snap.seq);
  assert.equal(second.currentSnapshot.events.length, snap.events.length);
  // 恢复前已消费的指令不会被再上抛一次
  assert.equal(duplicated, 0);
  await second.stop();
});

test('在线状态：心跳变慢先标记 away，超时才移出成员表', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    memberTimeoutMs: 600,
    minPublishIntervalMs: 0,
  });
  await host.start();
  await guestUplink(transport, 'p-guest');
  await waitFor(
    () =>
      host.currentSnapshot.members.find((m) => m.peerId === 'p-guest')?.presence === 'online'
  );
  assert.equal(host.currentSnapshot.members.find((m) => m.peerId === 'p-guest')?.presence, 'online');

  // 模拟浏览器后台降频：超过一半超时窗口没有新上行
  await waitFor(
    () => host.currentSnapshot.members.find((m) => m.peerId === 'p-guest')?.presence === 'away'
  );
  assert.equal(host.currentSnapshot.members.find((m) => m.peerId === 'p-guest')?.presence, 'away');

  // 超过超时窗口后才移出
  await waitFor(() => host.currentSnapshot.members.some((m) => m.peerId === 'p-guest') === false);
  assert.equal(host.currentSnapshot.members.some((m) => m.peerId === 'p-guest'), false);
  await host.stop();
});

test('房主权威角色表、指派与踢人会反映到快照', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();
  await guestUplink(transport, 'p-guest', { characterId: '' });
  await host.pollOnce();

  host.setCharacters([
    { id: 'c1', name: '剑士' },
    { id: 'c2', name: '法师', epithet: '流浪' },
  ]);
  assert.deepEqual(
    host.currentSnapshot.characters.map((c) => c.id),
    ['c1', 'c2']
  );

  // guest 自己声明的角色，被房主的指派覆盖
  await guestUplink(transport, 'p-guest', { characterId: 'c1' });
  await host.pollOnce();
  host.assignMemberCharacter('p-guest', 'c2');
  const member = host.currentSnapshot.members.find((m) => m.peerId === 'p-guest');
  assert.equal(member?.characterId, 'c2');

  host.kickMember('p-guest');
  assert.equal(host.currentSnapshot.members.some((m) => m.peerId === 'p-guest'), false);
  await host.stop();
});

// ---------- V0.5.0B P2：战争迷雾（协议层隔离） ----------

test('战争迷雾：私密回合只投给名单角色，公共流与外人不可见', async () => {
  const transport = new FakeTransport();
  const hostFog: RoomTurnEndEvent[] = [];
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
    onFogEvents: (events) => hostFog.push(...events),
  });
  await host.start();
  host.setCharacters([
    { id: 'c1', name: '剑士' },
    { id: 'c2', name: '法师' },
  ]);

  // 两名成员各自声明专属秘密；房主随后指派角色
  await guestUplink(transport, 'p-g1', { secret: 'secret-g1' });
  await guestUplink(transport, 'p-g2', { secret: 'secret-g2' });
  await waitFor(
    () =>
      host.currentSnapshot.members.some((m) => m.peerId === 'p-g1') &&
      host.currentSnapshot.members.some((m) => m.peerId === 'p-g2')
  );
  host.assignMemberCharacter('p-g1', 'c1');
  host.assignMemberCharacter('p-g2', 'c2');

  const fogByG1: RoomTurnEndEvent[] = [];
  const peer1 = new RoomPeerClient({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    peerId: 'p-g1',
    name: '甲',
    memberSecret: 'secret-g1',
    transport,
    pollIntervalMs: 20,
    onFogEvents: (events) => fogByG1.push(...events),
  });
  await peer1.start();

  // 私密回合：只有 c1（p-g1）可见
  await host.pushTurnEnd({
    messageId: 'msg-fog',
    sessionId: 'sess-1',
    speakerName: '旁白',
    content: '只有剑士知道的密语。',
    visibleToCharacterIds: ['c1'],
  });
  // pushTurnEnd 内部已 await flushFog，投递槽位此时必然写好
  await waitFor(() => transport.store.has(roomFogKey(ROOM_ID, 'p-g1')));

  // 1) 公共快照事件流不含私密事件
  assert.ok(
    !host.currentSnapshot.events.some(
      (e) => e.kind === 'turnEnd' && e.messageId === 'msg-fog'
    ),
    '私密事件不得出现在公共 events'
  );
  // 2) 房主本地回调拿全量（DM 视角）
  assert.ok(hostFog.some((e) => e.messageId === 'msg-fog'), 'host onFogEvents 应收到');
  // 3) g1 槽位存在，且用主密钥直接解不开（隔离外部抓包）
  const rawG1 = transport.store.get(roomFogKey(ROOM_ID, 'p-g1'));
  assert.ok(rawG1, 'g1 应有专属投递槽位');
  await assert.rejects(unpackRoomPayload(rawG1 as string, KEY_STR));
  // 4) 用派生成员密钥可解，内容正确
  const keyG1 = await deriveMemberKeyStr(KEY_STR, 'secret-g1');
  const payloadG1 = normalizeRoomFogPayload(await unpackRoomPayload(rawG1 as string, keyG1));
  assert.ok(payloadG1);
  assert.ok(payloadG1!.events.some((e) => e.messageId === 'msg-fog'));
  // 5) g1 客户端按自己批次收到（pollIntervalMs=20，轮询到回调出现）
  await waitFor(() => fogByG1.some((e) => e.messageId === 'msg-fog'));
  assert.ok(fogByG1.some((e) => e.messageId === 'msg-fog'), 'g1 应收到自己的私密投递');
  // 6) g2 的槽位被清空（不该看到任何私密内容）
  const rawG2 = transport.store.get(roomFogKey(ROOM_ID, 'p-g2'));
  if (rawG2) {
    const keyG2 = await deriveMemberKeyStr(KEY_STR, 'secret-g2');
    const payloadG2 = normalizeRoomFogPayload(await unpackRoomPayload(rawG2, keyG2));
    assert.equal(payloadG2?.events.length ?? 0, 0, 'g2 不在名单内，应无可解密内容');
  }
  // 7) 踢人后其槽位同样清空
  host.kickMember('p-g1');
  // 槽位清空是异步写入，轮询到空批次出现再断言
  await waitFor(async () => {
    const raw = transport.store.get(roomFogKey(ROOM_ID, 'p-g1'));
    if (!raw) return false;
    const payload = normalizeRoomFogPayload(await unpackRoomPayload(raw, keyG1));
    return (payload?.events.length ?? 0) === 0;
  });
  const rawG1AfterKick = transport.store.get(roomFogKey(ROOM_ID, 'p-g1'));
  if (rawG1AfterKick) {
    const payload = normalizeRoomFogPayload(await unpackRoomPayload(rawG1AfterKick, keyG1));
    assert.equal(payload?.events.length ?? 0, 0, '踢出后其投递槽位应清空');
  }

  peer1.stop();
  await host.close();
});

test('战争迷雾并发写入：先捕获的空批次不得晚于新事件落地（flushFog 串行化回归）', async () => {
  // 空封包约 150 字符、含事件约 335；人为把「空批次」的 PUT 拖慢，
  // 模拟两次 flush 快照交错、旧空批次后落地的竞态。
  class SkewedFogTransport extends FakeTransport {
    override put(key: string, payload: string): Promise<void> {
      if (key === roomFogKey(ROOM_ID, 'p-g1')) {
        const delay = payload.length < 220 ? 80 : 0;
        return sleep(delay).then(() => {
          this.store.set(key, payload);
        });
      }
      return super.put(key, payload);
    }
  }
  const transport = new SkewedFogTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();
  host.setCharacters([{ id: 'c1', name: '剑士' }]);
  await guestUplink(transport, 'p-g1', { secret: 'secret-g1' });
  await waitFor(() =>
    (host as unknown as { memberSecrets: Map<string, string> }).memberSecrets.get('p-g1') ===
      'secret-g1'
  );
  host.assignMemberCharacter('p-g1', 'c1');

  const internals = host as unknown as {
    fogBatches: Map<string, RoomTurnEndEvent[]>;
    fogDirty: boolean;
    distributeFogEvent(event: RoomTurnEndEvent): void;
    flushFog(): Promise<void>;
  };
  // 第一次 flush 捕获空批次（慢 PUT）；随后立刻注入私密事件并再 flush（快 PUT）
  internals.fogBatches.set('p-g1', []);
  internals.fogDirty = true;
  const first = internals.flushFog();
  internals.distributeFogEvent({
    kind: 'turnEnd',
    turn: 7,
    messageId: 'msg-fog-race',
    sessionId: 'sess-1',
    speakerName: '旁白',
    content: '只有剑士知道的密语。',
    visibleToCharacterIds: ['c1'],
    at: Date.now(),
  });
  const second = internals.flushFog();
  await Promise.all([first, second]);

  const rawG1 = transport.store.get(roomFogKey(ROOM_ID, 'p-g1'));
  assert.ok(rawG1, 'g1 应有专属投递槽位');
  const keyG1 = await deriveMemberKeyStr(KEY_STR, 'secret-g1');
  const payloadG1 = normalizeRoomFogPayload(await unpackRoomPayload(rawG1 as string, keyG1));
  assert.ok(
    payloadG1!.events.some((e) => e.messageId === 'msg-fog-race'),
    '串行化后第二次写入必须晚于旧空批次落地，私密事件不得被抹掉'
  );

  await host.stop();
});

test('战争迷雾补发：中途入房的角色也能收到此前的私密事件', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();
  host.setCharacters([{ id: 'c1', name: '剑士' }]);

  // 先产生一条私密事件（此时尚无接收者）
  await host.pushTurnEnd({
    messageId: 'msg-early-fog',
    sessionId: 'sess-1',
    speakerName: '旁白',
    content: '旧日密语。',
    visibleToCharacterIds: ['c1'],
  });

  // 新成员带秘密与绑定角色加入 → host 学到秘密后补发历史可见事件
  await guestUplink(transport, 'p-late', { secret: 'late-secret', characterId: 'c1' });
  await waitFor(() => transport.store.has(roomFogKey(ROOM_ID, 'p-late')));

  const rawLate = transport.store.get(roomFogKey(ROOM_ID, 'p-late'));
  assert.ok(rawLate, '新成员应收到历史补发块');
  const keyLate = await deriveMemberKeyStr(KEY_STR, 'late-secret');
  const payload = normalizeRoomFogPayload(await unpackRoomPayload(rawLate as string, keyLate));
  assert.ok(payload?.events.some((e) => e.messageId === 'msg-early-fog'));
  await host.stop();
});

// ---------- V0.5.0B P2：房主移交 ----------

test('房主移交：写控制帧后停止广播，帧只有房主密钥能读', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();
  await guestUplink(transport, 'p-g1', { secret: 'secret-g1' });
  await waitFor(() => host.currentSnapshot.members.some((m) => m.peerId === 'p-g1'));
  const seqBefore = host.currentSnapshot.seq;

  await host.handoverTo('p-g1');
  // stop() 后残留 tick 的 publish 已被守卫丢弃，快照不会再被原 host 推进
  assert.equal(host.currentSnapshot.seq, seqBefore, '移交后原 host 不得再推进快照');

  const raw = transport.store.get(roomControlKey(ROOM_ID));
  assert.ok(raw, '控制帧应写入 #ctl 槽位');
  const payload = normalizeRoomControlPayload(await unpackRoomPayload(raw as string, KEY_STR));
  assert.ok(payload);
  assert.equal(payload!.roomId, ROOM_ID);
  assert.equal(payload!.newHostPeerId, 'p-g1');

  // 成员派生密钥解不开控制帧（私密投递密钥无权读房主控制信道）
  const memberKey = await deriveMemberKeyStr(KEY_STR, 'secret-g1');
  await assert.rejects(unpackRoomPayload(raw as string, memberKey));

  // 缺少目标直接报错，不写帧
  await assert.rejects(() => host.handoverTo(''), /缺少移交目标/);
});

test('房主移交端到端：guest 收到控制帧接管，seq 续推且事件流保留', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();
  await guestUplink(transport, 'p-g1', { secret: 'secret-g1' });
  await waitFor(() => host.currentSnapshot.members.some((m) => m.peerId === 'p-g1'));

  let handoverAt = 0;
  const peer = new RoomPeerClient({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    peerId: 'p-g1',
    name: '甲',
    memberSecret: 'secret-g1',
    transport,
    pollIntervalMs: 20,
    onHandover: (p) => {
      handoverAt = p.at;
    },
  });
  await peer.start();

  await host.pushTurnEnd({
    messageId: 'msg-before',
    sessionId: 'sess-1',
    speakerName: '旁白',
    content: '移交前的一幕。',
  });
  assert.ok(handoverAt === 0, '移交前不应触发接管回调');
  await waitFor(() => peer.currentSnapshot !== null && peer.currentSnapshot.seq > 0);
  const seqBefore = peer.currentSnapshot!.seq;
  const prevSnap = peer.currentSnapshot!;

  await host.handoverTo('p-g1');
  await waitFor(() => handoverAt > 0);
  assert.ok(handoverAt > 0, 'guest 应收到指向自己的移交控制帧');

  // 用旧快照（hostPeerId 换成自己）新建 RelayHost 接管
  const newHost = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-g1',
    hostName: '甲',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
    initialSnapshot: { ...prevSnap, hostPeerId: 'p-g1', closedAt: undefined },
  });
  peer.stop();
  await newHost.start();
  await newHost.pushTurnEnd({
    messageId: 'msg-after',
    sessionId: 'sess-1',
    speakerName: '旁白',
    content: '移交后的发展。',
  });

  assert.ok(newHost.currentSnapshot.seq > seqBefore, '新 host 必须继续推进 seq，不能回退');
  const turnIds = newHost.currentSnapshot.events
    .filter((e) => e.kind === 'turnEnd')
    .map((e) => (e as RoomTurnEndEvent).messageId);
  assert.ok(turnIds.includes('msg-before'), '旧事件流应完整保留');
  assert.ok(turnIds.includes('msg-after'), '新事件应追加在旧事件之后');

  // 接管后自己遗留的 #u/p-g1 上行不算成员，避免房主重复出现
  const selfEntries = newHost.currentSnapshot.members.filter((m) => m.peerId === 'p-g1');
  assert.equal(selfEntries.length, 1);
  assert.equal(selfEntries[0].role, 'dm');
  await newHost.close();
});

// ---------- V0.5.0B P2：稳定性与幂等 ----------

test('心跳抖动：短暂丢包先标暂离，恢复心跳后回到在线且不丢成员', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    memberTimeoutMs: 200,
    minPublishIntervalMs: 0,
  });
  await host.start();
  await guestUplink(transport, 'p-g1');
  await waitFor(
    () =>
      host.currentSnapshot.members.find((m) => m.peerId === 'p-g1')?.presence === 'online'
  );
  assert.equal(
    host.currentSnapshot.members.find((m) => m.peerId === 'p-g1')?.presence,
    'online'
  );

  // 浏览器后台标签页降频：不再写上行，心跳变慢应先标暂离
  await waitFor(
    () =>
      host.currentSnapshot.members.find((m) => m.peerId === 'p-g1')?.presence === 'away'
  );
  assert.equal(
    host.currentSnapshot.members.find((m) => m.peerId === 'p-g1')?.presence,
    'away',
    '心跳变慢应先标暂离'
  );
  assert.ok(
    host.currentSnapshot.members.some((m) => m.peerId === 'p-g1'),
    '抖动期间不得直接踢人'
  );

  // 心跳恢复
  await guestUplink(transport, 'p-g1');
  await waitFor(
    () =>
      host.currentSnapshot.members.find((m) => m.peerId === 'p-g1')?.presence === 'online'
  );
  assert.equal(
    host.currentSnapshot.members.find((m) => m.peerId === 'p-g1')?.presence,
    'online',
    '恢复心跳后应回到在线'
  );
  await host.stop();
});

test('并发指令队列幂等：相同 directiveId 重复投递只上抛一次', async () => {
  const transport = new FakeTransport();
  const seen: string[] = [];
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
    onDirective: (d) => seen.push(d.directiveId),
  });
  await host.start();

  // 两个成员的上行槽位带同一个 directiveId（网络重传 / 多端补发场景）
  const dir = {
    kind: 'directive',
    directiveId: 'dir-dup',
    authorPeerId: 'p-a',
    authorName: '甲',
    text: '同一句话',
    at: Date.now(),
  } as const;
  await guestUplink(transport, 'p-a', { pendingDirective: { ...dir } });
  await guestUplink(transport, 'p-b', {
    pendingDirective: { ...dir, authorPeerId: 'p-b', authorName: '乙' },
  });
  await waitFor(
    () =>
      seen.length === 1 &&
      host.currentSnapshot.events.filter((e) => e.kind === 'directive').length === 1
  );

  assert.deepEqual(seen, ['dir-dup'], '同一指令只应上抛一次');
  assert.equal(
    host.currentSnapshot.events.filter((e) => e.kind === 'directive').length,
    1,
    '事件流里也只应出现一条'
  );
  await host.stop();
});

test('guest 断线重连：从 initialLastSeq 续读，历史事件与回合不丢', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();
  await host.pushTurnEnd({
    messageId: 'msg-h1',
    sessionId: 'sess-1',
    speakerName: '旁白',
    content: '第一幕。',
  });

  const first = new RoomPeerClient({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    peerId: 'p-g1',
    name: '旅人',
    transport,
    pollIntervalMs: 20,
  });
  await first.start();
  await waitFor(() => first.currentSnapshot !== null);
  const seqAtLeave = first.currentSnapshot!.seq;
  assert.ok(seqAtLeave > 0);
  first.stop();

  // 断线期间 host 又推进了一条
  await host.pushTurnEnd({
    messageId: 'msg-h2',
    sessionId: 'sess-1',
    speakerName: '旁白',
    content: '第二幕。',
  });

  // 刷新重连：同一 peerId + lastSeq 续读位置
  const second = new RoomPeerClient({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    peerId: 'p-g1',
    name: '旅人',
    transport,
    pollIntervalMs: 20,
    initialLastSeq: seqAtLeave,
  });
  await second.start();
  await waitFor(
    () => second.currentSnapshot !== null && second.currentSnapshot.seq > seqAtLeave
  );
  const snap = second.currentSnapshot!;
  assert.ok(snap.seq > seqAtLeave, '重连后应拉到断线期间的新快照');
  const ids = snap.events.filter((e) => e.kind === 'turnEnd').map((e) => (e as RoomTurnEndEvent).messageId);
  assert.ok(ids.includes('msg-h1') && ids.includes('msg-h2'), '历史与新增事件都保留');
  second.stop();
  await host.close();
});

// ---------- Step 1（P0）：大厅 / 角色认领 / 踢人黑名单 ----------

test('大厅：认领先到先得、房主改派覆盖、lobby → playing 流转', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();

  host.setWorldIntro({ title: '雾都夜行', summary: '浓雾中的连环失踪。', ruleset: 'coc' });
  host.setPlayableRoles([
    { id: 'c1', name: '剑士' },
    { id: 'c2', name: '法师' },
  ]);
  assert.equal(host.currentSnapshot.roomPhase, 'lobby');
  assert.deepEqual(
    host.currentSnapshot.playableRoles.map((r) => r.claimedByPeerId),
    [undefined, undefined]
  );

  // 先到者认领 c1；后到者申请同一角色应被忽略（互斥）
  await guestUplink(transport, 'p-g1', { requestedRoleId: 'c1', ready: true });
  await waitFor(
    () =>
      host.currentSnapshot.playableRoles.find((r) => r.id === 'c1')?.claimedByPeerId ===
        'p-g1' &&
      host.currentSnapshot.members.find((m) => m.peerId === 'p-g1')?.characterId === 'c1'
  );
  let snap = host.currentSnapshot;
  assert.equal(snap.playableRoles.find((r) => r.id === 'c1')?.claimedByPeerId, 'p-g1');
  assert.equal(snap.members.find((m) => m.peerId === 'p-g1')?.characterId, 'c1');

  await guestUplink(transport, 'p-g2', { requestedRoleId: 'c1', ready: false });
  await waitFor(() => host.currentSnapshot.members.some((m) => m.peerId === 'p-g2'));
  snap = host.currentSnapshot;
  assert.equal(snap.playableRoles.find((r) => r.id === 'c1')?.claimedByPeerId, 'p-g1');
  assert.equal(snap.members.find((m) => m.peerId === 'p-g2')?.characterId, undefined);

  // 房主改派：c1 从 g1 改给 g2，原占用者自动释放
  host.assignMemberRole('p-g2', 'c1');
  snap = host.currentSnapshot;
  assert.equal(snap.playableRoles.find((r) => r.id === 'c1')?.claimedByPeerId, 'p-g2');
  assert.equal(snap.members.find((m) => m.peerId === 'p-g1')?.characterId, undefined);
  assert.equal(snap.members.find((m) => m.peerId === 'p-g2')?.characterId, 'c1');

  // 阶段推进后简介与角色表保留
  host.setRoomPhase('playing');
  snap = host.currentSnapshot;
  assert.equal(snap.roomPhase, 'playing');
  assert.equal(snap.worldIntro?.title, '雾都夜行');
  assert.equal(snap.worldIntro?.ruleset, 'coc');
  assert.deepEqual(
    snap.playableRoles.map((r) => r.id),
    ['c1', 'c2']
  );
  await host.stop();
});

test('未绑定角色拿不到私密投递：无角色即无可见批次', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();
  host.setCharacters([{ id: 'c1', name: '剑士' }]);
  // 未绑定任何角色且未认领的成员
  await guestUplink(transport, 'p-lurker', { secret: 'secret-lurker' });
  await waitFor(() => host.currentSnapshot.members.some((m) => m.peerId === 'p-lurker'));

  await host.pushTurnEnd({
    messageId: 'msg-fog-unbound',
    sessionId: 'sess-1',
    speakerName: '旁白',
    content: '只有剑士知道的密语。',
    visibleToCharacterIds: ['c1'],
  });

  const raw = transport.store.get(roomFogKey(ROOM_ID, 'p-lurker'));
  if (raw) {
    const key = await deriveMemberKeyStr(KEY_STR, 'secret-lurker');
    const payload = normalizeRoomFogPayload(await unpackRoomPayload(raw, key));
    assert.equal(payload?.events.length ?? 0, 0, '未绑定角色不应收到任何私密事件');
  } else {
    assert.ok(true, '没有批次也符合预期');
  }
  // 公共事件流里同样没有这条私密事件
  assert.ok(
    !host.currentSnapshot.events.some(
      (e) => e.kind === 'turnEnd' && e.messageId === 'msg-fog-unbound'
    )
  );
  await host.stop();
});

test('踢人黑名单：踢出后即使继续心跳也不再回到成员表', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    memberTimeoutMs: 500,
    minPublishIntervalMs: 0,
  });
  await host.start();
  await guestUplink(transport, 'p-g1');
  await waitFor(() => host.currentSnapshot.members.some((m) => m.peerId === 'p-g1'));
  assert.ok(host.currentSnapshot.members.some((m) => m.peerId === 'p-g1'));

  host.kickMember('p-g1');
  assert.equal(host.currentSnapshot.members.some((m) => m.peerId === 'p-g1'), false);

  // 旧上行槽位仍可写（对方不知道已被踢），但黑名单会拒绝接纳
  await guestUplink(transport, 'p-g1');
  await host.pollOnce();
  assert.equal(
    host.currentSnapshot.members.some((m) => m.peerId === 'p-g1'),
    false,
    '黑名单成员不得重新进入 members'
  );
  await host.stop();
});

test('放弃认领：角色回到空位，他人可接手；改选先释放旧角色', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();
  host.setPlayableRoles([
    { id: 'c1', name: '剑士' },
    { id: 'c2', name: '法师' },
  ]);

  await guestUplink(transport, 'p-g1', { requestedRoleId: 'c1', ready: true });
  await host.pollOnce();
  let snap = host.currentSnapshot;
  assert.equal(snap.playableRoles.find((r) => r.id === 'c1')?.claimedByPeerId, 'p-g1');

  // 改选 c2：c1 自动释放
  await guestUplink(transport, 'p-g1', { requestedRoleId: 'c2', ready: true });
  await host.pollOnce();
  snap = host.currentSnapshot;
  assert.equal(snap.playableRoles.find((r) => r.id === 'c1')?.claimedByPeerId, undefined);
  assert.equal(snap.playableRoles.find((r) => r.id === 'c2')?.claimedByPeerId, 'p-g1');
  assert.equal(snap.members.find((m) => m.peerId === 'p-g1')?.characterId, 'c2');

  // 放弃认领（requestRole(null)）：c2 回到空位
  await guestUplink(transport, 'p-g1', { requestedRoleId: null, ready: false });
  await host.pollOnce();
  snap = host.currentSnapshot;
  assert.equal(snap.playableRoles.find((r) => r.id === 'c2')?.claimedByPeerId, undefined);
  assert.equal(snap.members.find((m) => m.peerId === 'p-g1')?.characterId, undefined);

  // 空出的角色可被其他玩家接手
  await guestUplink(transport, 'p-g2', { requestedRoleId: 'c2', ready: true });
  await waitFor(
    () => host.currentSnapshot.playableRoles.find((r) => r.id === 'c2')?.claimedByPeerId === 'p-g2'
  );
  snap = host.currentSnapshot;
  assert.equal(snap.playableRoles.find((r) => r.id === 'c2')?.claimedByPeerId, 'p-g2');
  await host.stop();
});

test('超时离线释放角色占用，新成员可接手空位', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    memberTimeoutMs: 300,
    minPublishIntervalMs: 0,
  });
  await host.start();
  host.setPlayableRoles([{ id: 'c1', name: '剑士' }]);

  await guestUplink(transport, 'p-gone', { secret: 'secret-gone', requestedRoleId: 'c1' });
  await waitFor(
    () => host.currentSnapshot.playableRoles[0].claimedByPeerId === 'p-gone'
  );
  assert.equal(host.currentSnapshot.playableRoles[0].claimedByPeerId, 'p-gone');

  // 心跳停止超过 memberTimeoutMs → 剔除并释放占用
  await waitFor(() => !host.currentSnapshot.members.some((m) => m.peerId === 'p-gone'));
  let snap = host.currentSnapshot;
  assert.equal(snap.members.some((m) => m.peerId === 'p-gone'), false);
  assert.equal(snap.playableRoles[0].claimedByPeerId, undefined, '超时后角色必须释放');

  // 换个新身份（刷新换 peerId）可以立刻接手该角色
  await guestUplink(transport, 'p-new', { secret: 'secret-new', requestedRoleId: 'c1' });
  await waitFor(
    () => host.currentSnapshot.playableRoles[0].claimedByPeerId === 'p-new'
  );
  snap = host.currentSnapshot;
  assert.equal(snap.playableRoles[0].claimedByPeerId, 'p-new');
  await host.stop();
});

test('playing 阶段冻结认领：玩家请求一律忽略，房主改派仍生效', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();
  host.setPlayableRoles([
    { id: 'c1', name: '剑士' },
    { id: 'c2', name: '法师' },
  ]);

  await guestUplink(transport, 'p-g1', { requestedRoleId: 'c1', ready: true });
  await guestUplink(transport, 'p-g2', { requestedRoleId: 'c2', ready: true });
  await waitFor(
    () =>
      host.currentSnapshot.playableRoles.find((r) => r.id === 'c1')?.claimedByPeerId ===
        'p-g1' &&
      host.currentSnapshot.playableRoles.find((r) => r.id === 'c2')?.claimedByPeerId ===
        'p-g2'
  );
  host.setRoomPhase('playing');

  // playing 中：抢别人角色、改选、放弃都应被忽略
  await guestUplink(transport, 'p-g1', { requestedRoleId: 'c2', ready: false });
  await guestUplink(transport, 'p-g2', { requestedRoleId: null, ready: false });
  await host.pollOnce();
  let snap = host.currentSnapshot;
  assert.equal(snap.playableRoles.find((r) => r.id === 'c1')?.claimedByPeerId, 'p-g1');
  assert.equal(snap.playableRoles.find((r) => r.id === 'c2')?.claimedByPeerId, 'p-g2');
  assert.equal(snap.roomPhase, 'playing');

  // 只有房主能改派
  host.assignMemberRole('p-g2', 'c1');
  snap = host.currentSnapshot;
  assert.equal(snap.playableRoles.find((r) => r.id === 'c1')?.claimedByPeerId, 'p-g2');
  assert.equal(snap.playableRoles.find((r) => r.id === 'c2')?.claimedByPeerId, undefined);
  await host.stop();
});

test('踢人黑名单：同 memberSecret 换 peerId 重连也被拒绝，全新会话不受影响', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();

  await guestUplink(transport, 'p-kicked', { secret: 'secret-kicked', name: '捣乱者' });
  await waitFor(() => host.currentSnapshot.members.some((m) => m.peerId === 'p-kicked'));
  host.kickMember('p-kicked');

  // 同一浏览器复用 sessionStorage（同 secret）但换了 peerId：仍应被拦
  await guestUplink(transport, 'p-kicked-reborn', { secret: 'secret-kicked', name: '捣乱者' });
  await host.pollOnce();
  assert.equal(
    host.currentSnapshot.members.some((m) => m.peerId === 'p-kicked-reborn'),
    false,
    '同秘密重连不得进入 members'
  );

  // 全新会话（新 secret）没有历史凭证，黑名单无法识别——如实保留边界
  await guestUplink(transport, 'p-fresh', { secret: 'secret-fresh', name: '路人乙' });
  await waitFor(() => host.currentSnapshot.members.some((m) => m.peerId === 'p-fresh'));
  assert.equal(host.currentSnapshot.members.some((m) => m.peerId === 'p-fresh'), true);
  await host.stop();
});

test('断线重连 / 移交接管：initialSnapshot 保留已有角色认领与房主指派', async () => {
  const transport = new FakeTransport();
  const prevSnap: RoomSnapshot = {
    schemaVersion: ROOM_SCHEMA_VERSION,
    format: 'starlore-room-snapshot',
    roomId: ROOM_ID,
    seq: 5,
    hostPeerId: 'p-old-host',
    activeSessionId: 'sess-1',
    roomPhase: 'playing',
    playableRoles: [
      { id: 'c1', name: '剑士', claimedByPeerId: 'p-g1' },
      { id: 'c2', name: '法师' },
    ],
    characters: [
      { id: 'c1', name: '剑士' },
      { id: 'c2', name: '法师' },
    ],
    members: [
      { peerId: 'p-old-host', name: '旧DM', role: 'dm', joinedAt: 1, lastSeenSeq: 5 },
      { peerId: 'p-g1', name: '玩家一', role: 'player', characterId: 'c1', joinedAt: 2, lastSeenSeq: 5 },
      { peerId: 'p-g2', name: '玩家二', role: 'player', characterId: 'c2', joinedAt: 3, lastSeenSeq: 5 },
    ],
    worldState: null,
    turn: 2,
    events: [],
    updatedAt: Date.now(),
  };

  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-new-host',
    hostName: '新DM',
    activeSessionId: 'sess-1',
    transport,
    initialSnapshot: { ...prevSnap, hostPeerId: 'p-new-host' },
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
  });
  await host.start();
  await guestUplink(transport, 'p-g1');
  await guestUplink(transport, 'p-g2');
  // 等 tick 把两名成员 ingest 进 uplinks，buildMembers 才会带上他们及其已恢复的角色绑定
  await waitFor(
    () =>
      host.currentSnapshot.members.some((m) => m.peerId === 'p-g1') &&
      host.currentSnapshot.members.some((m) => m.peerId === 'p-g2')
  );

  // 触发一次角色表更新，验证不会把 initialSnapshot 的已有认领/指派清空
  host.setPlayableRoles([
    { id: 'c1', name: '剑士' },
    { id: 'c2', name: '法师' },
  ]);
  assert.equal(host.currentSnapshot.playableRoles.find((r) => r.id === 'c1')?.claimedByPeerId, 'p-g1');
  assert.equal(host.currentSnapshot.members.find((m) => m.peerId === 'p-g1')?.characterId, 'c1');
  assert.equal(host.currentSnapshot.members.find((m) => m.peerId === 'p-g2')?.characterId, 'c2');
  await host.stop();
});

test('跨端时钟偏差：guest 时钟落后 host 60 秒仍保持 online，不会误踢', async () => {
  const transport = new FakeTransport();
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    memberTimeoutMs: 150,
    minPublishIntervalMs: 0,
  });
  await host.start();

  // guest 时钟比 host 慢 60 秒
  const skewedNow = Date.now() - 60_000;
  await transport.put(
    roomUplinkKey(ROOM_ID, 'p-skewed'),
    await sealRoomPayload(
      {
        schemaVersion: ROOM_SCHEMA_VERSION,
        format: 'starlore-room-uplink',
        peerId: 'p-skewed',
        name: '时差玩家',
        role: 'player',
        lastSeq: 0,
        at: skewedNow,
        pendingDirective: null,
      } satisfies GuestUplink,
      KEY_STR
    )
  );
  await waitFor(() => host.currentSnapshot.members.some((m) => m.peerId === 'p-skewed'));
  const member = host.currentSnapshot.members.find((m) => m.peerId === 'p-skewed');
  assert.ok(member, '时钟偏差不应导致被拒或误踢');
  assert.equal(member.presence, 'online');
  await host.stop();
});

test('RoomPeerClient：首次上行失败时重置 running，允许后续重试 start()', async () => {
  let failOnce = true;
  const base = new FakeTransport();
  const flaky: RoomTransport = {
    async put(key, payload) {
      if (failOnce) {
        failOnce = false;
        throw new Error('network glitch');
      }
      return base.put(key, payload);
    },
    get: (k) => base.get(k),
    listKeys: (p) => base.listKeys(p),
  };
  const peer = new RoomPeerClient({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    peerId: 'p-retry',
    name: '重试者',
    transport: flaky,
    pollIntervalMs: 50,
  });
  await assert.rejects(() => peer.start(), /network glitch/);
  await peer.start();
  await waitFor(() => base.store.has(roomUplinkKey(ROOM_ID, 'p-retry')));
  assert.ok(base.store.has(roomUplinkKey(ROOM_ID, 'p-retry')));
  peer.stop();
});
