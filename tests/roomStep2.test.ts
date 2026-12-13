import assert from 'node:assert/strict';
import test from 'node:test';
import { RelayHost } from '../src/utils/relayHost.ts';
import {
  ROOM_SCHEMA_VERSION,
  formatDirectiveBatch,
  isEventVisibleTo,
  normalizeDirectiveMode,
  normalizeGuestUplink,
  normalizeRoomSnapshot,
  roomUplinkKey,
  sealRoomPayload,
  type GuestUplink,
  type RoomDirectiveEvent,
  type RoomRollEvent,
} from '../src/utils/roomProtocol.ts';
import type { RoomTransport } from '../src/utils/roomTransport.ts';

/** 内存假传输：与三处中转同语义 */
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

const ROOM_ID = 'ROOMSTEP2';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function makeDirective(id: string, text: string, mode?: 'ic' | 'ooc'): RoomDirectiveEvent {
  return {
    kind: 'directive',
    directiveId: id,
    authorPeerId: 'p-guest',
    authorName: '玩家甲',
    text,
    mode,
    characterId: 'c-1',
    characterName: '调查员',
    at: Date.now(),
  };
}

function makeRoll(id: string, secretToDm: boolean): RoomRollEvent {
  return {
    kind: 'roll',
    rollId: id,
    peerId: 'p-guest',
    authorName: '玩家甲',
    expression: '1d20',
    total: 17,
    summaryText: '🎲 【掷骰】1d20 = [17] = 17',
    secretToDm,
    at: Date.now(),
  };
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

test('IC 指令进 DM 收集箱；OOC 只进动态流不上抛', async () => {
  const transport = new FakeTransport();
  const inbox: RoomDirectiveEvent[] = [];
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
    onDirective: (d) => inbox.push(d),
  });
  await host.start();
  await guestUplink(transport, 'p-guest', {
    pendingDirective: makeDirective('dir-ic', '我踹开门', 'ic'),
  });
  await sleep(60);
  await guestUplink(transport, 'p-guest', {
    pendingDirective: makeDirective('dir-ooc', '这boss设计得真坑', 'ooc'),
  });
  await sleep(60);
  host.stop();

  assert.deepEqual(inbox.map((d) => d.directiveId), ['dir-ic'], '只有 IC 进 DM 收件箱');
  const kinds = host.currentSnapshot.events.filter((e) => e.kind === 'directive');
  assert.equal(kinds.length, 2, '两条指令都要进公开事件流');
});

test('指令按 directiveId 去重：同一槽位重复上行只消费一次', async () => {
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
  // 同一个 directiveId 连续写三次（模拟心跳重发）
  for (let i = 0; i < 3; i++) {
    await guestUplink(transport, 'p-guest', {
      pendingDirective: makeDirective('dir-dup', '我调查脚印', 'ic'),
    });
    await sleep(40);
  }
  host.stop();
  assert.deepEqual(seen, ['dir-dup']);
});

test('掷骰经 pendingRoll 单槽位去重进事件流，rollId 唯一消费', async () => {
  const transport = new FakeTransport();
  const rolls: RoomRollEvent[] = [];
  const host = new RelayHost({
    roomId: ROOM_ID,
    keyStr: KEY_STR,
    hostPeerId: 'p-host',
    hostName: 'DM',
    activeSessionId: 'sess-1',
    transport,
    tickIntervalMs: 20,
    minPublishIntervalMs: 0,
    onRoll: (r) => rolls.push(r),
  });
  await host.start();
  await guestUplink(transport, 'p-guest', {
    pendingRoll: { ...makeRoll('roll-1', true), characterName: '调查员' },
  });
  await sleep(40);
  await guestUplink(transport, 'p-guest', {
    pendingRoll: { ...makeRoll('roll-1', true), characterName: '调查员' },
  });
  await sleep(40);
  host.stop();

  assert.deepEqual(rolls.map((r) => r.rollId), ['roll-1']);
  const rollEvents = host.currentSnapshot.events.filter((e) => e.kind === 'roll');
  assert.equal(rollEvents.length, 1, '重复上行不应产生第二条掷骰事件');
  assert.equal((rollEvents[0] as RoomRollEvent).secretToDm, true);
});

test('暗骰可见性隔离：仅房主快照全量、其他玩家过滤掉 secretToDm', () => {
  const secret = makeRoll('roll-s', true);
  const open = makeRoll('roll-o', false);
  // 别的玩家看不到暗骰
  assert.equal(isEventVisibleTo(secret, 'c-1', ['c-1'], 'p-other'), false);
  // 掷骰本人可见
  assert.equal(isEventVisibleTo(secret, 'c-1', ['c-1'], 'p-guest'), true);
  // 明骰所有人可见
  assert.equal(isEventVisibleTo(open, 'c-1', ['c-1'], 'p-other'), true);
  // viewerPeerId 缺省（老调用方）时暗骰不可见，避免泄漏
  assert.equal(isEventVisibleTo(secret, 'c-1', ['c-1']), false);
});

test('formatDirectiveBatch：优先角色名，缺省回退作者名', () => {
  const batch = formatDirectiveBatch([
    makeDirective('a', '我搜查房间', 'ic'),
    { ...makeDirective('b', '我等大家', 'ic'), characterName: undefined },
  ]);
  assert.equal(batch, '[调查员] 我搜查房间\n[玩家甲] 我等大家');
});

test('normalize 兜底：脏 roll 被丢弃、mode 非法退回 ic、pendingRoll 解析保留', () => {
  assert.equal(normalizeDirectiveMode('ooc'), 'ooc');
  assert.equal(normalizeDirectiveMode('weird'), 'ic');
  assert.equal(normalizeDirectiveMode(undefined), 'ic');

  const snap = normalizeRoomSnapshot({
    format: 'starlore-room-snapshot',
    roomId: 'R',
    seq: 1,
    events: [
      { kind: 'roll', rollId: 'r1', peerId: 'p', authorName: 'n', expression: '1d20', total: 5, summaryText: 'x' },
      { kind: 'roll', rollId: 'r2', peerId: 'p' }, // 缺字段 → 丢弃
      { kind: 'directive', directiveId: 'd1', authorPeerId: 'p', authorName: 'n', text: 't', mode: 'strange' },
    ],
  });
  assert.ok(snap);
  assert.equal(snap.events.length, 2, '缺关键字段的 roll 应被丢弃');
  const roll = snap.events.find((e) => e.kind === 'roll') as RoomRollEvent;
  assert.equal(roll.secretToDm, false);
  const dir = snap.events.find((e) => e.kind === 'directive') as RoomDirectiveEvent;
  assert.equal(dir.mode, 'ic');

  const uplink = normalizeGuestUplink({
    format: 'starlore-room-uplink',
    peerId: 'p1',
    name: 'n',
    pendingDirective: { kind: 'directive', directiveId: 'd', authorPeerId: 'p1', authorName: 'n', text: 't', mode: 'ooc' },
    pendingRoll: { kind: 'roll', rollId: 'r', peerId: 'p1', authorName: 'n', expression: '2d6', total: 9, summaryText: 's', secretToDm: true },
  });
  assert.ok(uplink);
  assert.equal(uplink.pendingDirective?.mode, 'ooc');
  assert.equal(uplink.pendingRoll?.rollId, 'r');
  assert.equal(uplink.pendingRoll?.secretToDm, true);

  const dirty = normalizeGuestUplink({
    format: 'starlore-room-uplink',
    peerId: 'p1',
    name: 'n',
    pendingRoll: { kind: 'roll', rollId: 42 },
  });
  assert.ok(dirty);
  assert.equal(dirty.pendingRoll, null);
});
