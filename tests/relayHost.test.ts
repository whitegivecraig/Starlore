import assert from 'node:assert/strict';
import test from 'node:test';
import { RelayHost } from '../src/utils/relayHost.ts';
import { RoomPeerClient } from '../src/utils/roomPeerClient.ts';
import {
  ROOM_SCHEMA_VERSION,
  roomUplinkKey,
  sealRoomPayload,
  type GuestUplink,
  type RoomSnapshot,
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
    memberTimeoutMs: 60,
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
  await sleep(60);

  assert.deepEqual(directives, ['我检定侦查']);
  assert.ok(membersSeen.some((n) => n === 2), '成员列表应变为 2 人');

  // 指令只上抛一次；随后该成员停止心跳 → 超时剔除
  await sleep(60);
  assert.deepEqual(directives, ['我检定侦查']);

  await sleep(120);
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

test('host / guest 端到端：加入、指令上行、回合事件下发', async () => {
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
  await sleep(80);
  assert.ok(seenByGuest.length >= 1);
  assert.ok(seenByGuest[0].members.some((m) => m.role === 'dm'));

  // guest 发言 → host 收到
  await peer.sendDirective('我推开酒馆的门');
  await sleep(80);
  assert.equal(guestDirective, '我推开酒馆的门');

  // host 回合结束 → guest 增量收到 turnEnd
  await host.pushTurnEnd({
    messageId: 'msg-9',
    sessionId: 'sess-1',
    speakerName: '旁白',
    content: '门轴吱呀作响。',
    visibleToCharacterIds: ['c-narrator'],
  });
  await sleep(100);

  const last = seenByGuest.at(-1);
  assert.ok(last);
  assert.ok(last.seq >= 2);
  const turnEnd = last.events.find((e) => e.kind === 'turnEnd' && e.messageId === 'msg-9');
  assert.ok(turnEnd, 'guest 应看到 host 的 turnEnd 事件');
  assert.equal(peer.pendingText, null, '指令被 host 认领后 guest 应清除待发');

  // host 关闭 → guest 收到 closed 提示
  await host.close();
  await sleep(80);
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
  await sleep(60);
  assert.equal(away, true);
  peer.stop();
});
