import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ROOM_EVENT_LIMIT,
  ROOM_INVITATION_PREFIX,
  ROOM_UPLINK_PREFIX,
  appendRoomEvent,
  createRoomInvitation,
  createRoomSnapshot,
  isEventVisibleTo,
  normalizeGuestUplink,
  normalizeRoomSnapshot,
  parseRoomChannelKey,
  parseRoomInvitation,
  refreshRoomSnapshot,
  roomChannelKey,
  roomUplinkKey,
  sealRoomPayload,
  unpackRoomPayload,
  type RoomSnapshot,
} from '../src/utils/roomProtocol.ts';

const fixedKey = (() => {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i;
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
})();

function makeSnapshot(): RoomSnapshot {
  return createRoomSnapshot({
    roomId: 'ABCD2345',
    hostPeerId: 'p-host',
    activeSessionId: 'sess-1',
    now: 1000,
  });
}

test('邀请码生成与解析往返', () => {
  const invitation = createRoomInvitation();
  assert.ok(invitation.code.startsWith(ROOM_INVITATION_PREFIX));
  const parsed = parseRoomInvitation(invitation.code);
  assert.ok(parsed);
  assert.equal(parsed.roomId, invitation.roomId);
  assert.equal(parsed.keyStr, invitation.keyStr);

  assert.equal(parseRoomInvitation('RM-ABCD'), null);
  assert.equal(parseRoomInvitation('SL-ABCD2345.' + invitation.keyStr), null);
  assert.equal(parseRoomInvitation(`RM-${'A'.repeat(3)}.${invitation.keyStr}`), null);
  assert.equal(parseRoomInvitation('RM-ABCD2345.short'), null);
});

test('通道键命名与解析', () => {
  assert.equal(roomChannelKey('ABCD2345'), 'RABCD2345');
  assert.equal(
    roomUplinkKey('ABCD2345', 'p-guest'),
    `RABCD2345${ROOM_UPLINK_PREFIX}p-guest`
  );

  assert.deepEqual(parseRoomChannelKey('RABCD2345'), { roomId: 'ABCD2345' });
  assert.deepEqual(parseRoomChannelKey(`RABCD2345${ROOM_UPLINK_PREFIX}p-guest`), {
    roomId: 'ABCD2345',
    peerId: 'p-guest',
  });
  assert.equal(parseRoomChannelKey('XABCD2345'), null);
  assert.equal(parseRoomChannelKey(`RABC${ROOM_UPLINK_PREFIX}p-guest`), null); // roomId 太短
  assert.equal(parseRoomChannelKey(`RABCD2345${ROOM_UPLINK_PREFIX}a/b`), null);
});

test('appendRoomEvent 推进 seq 并限长丢旧留新', () => {
  let snap = makeSnapshot();
  for (let i = 0; i < ROOM_EVENT_LIMIT + 5; i++) {
    snap = appendRoomEvent(snap, { kind: 'beat', beat: 'daily' }, 1000 + i);
  }
  assert.equal(snap.events.length, ROOM_EVENT_LIMIT);
  assert.equal(snap.seq, ROOM_EVENT_LIMIT + 5);
});

test('refreshRoomSnapshot 无变化时保持引用与 seq', () => {
  const snap = makeSnapshot();
  const same = refreshRoomSnapshot(snap, { now: 2000 });
  assert.equal(same, snap);

  const members = [{ peerId: 'p1', name: '甲', role: 'player' as const, joinedAt: 1, lastSeenSeq: 0 }];
  const next = refreshRoomSnapshot(snap, { members, now: 2000 });
  assert.notEqual(next, snap);
  assert.equal(next.seq, snap.seq + 1);
  assert.equal(next.members, members);
});

test('知情过滤：迷雾只对名单外角色隐藏', () => {
  const event = {
    kind: 'turnEnd' as const,
    turn: 1,
    messageId: 'm1',
    sessionId: 's1',
    content: '密语',
    visibleToCharacterIds: ['c1'],
  };
  assert.equal(isEventVisibleTo(event, 'c1', ['c1', 'c2']), true);
  assert.equal(isEventVisibleTo(event, 'c2', ['c1', 'c2']), false);
  // 未绑定角色与「名单角色已不存在」都按公开处理，避免把人锁在门外
  assert.equal(isEventVisibleTo(event, undefined, ['c1']), true);
  assert.equal(isEventVisibleTo(event, 'c2', []), true);
  assert.equal(isEventVisibleTo({ kind: 'beat', beat: 'daily' }, 'c2', []), true);
});

test('快照 / 上行归一化容忍脏字段', () => {
  assert.equal(normalizeRoomSnapshot(null), null);
  assert.equal(normalizeRoomSnapshot({ format: 'other' }), null);
  const snap = normalizeRoomSnapshot({
    format: 'starlore-room-snapshot',
    roomId: 'ABCD2345',
    seq: 3,
    members: [
      { peerId: 'p1', name: '', role: 'wizard', lastSeenSeq: 'x' },
      { peerId: 'p1', name: '重复', role: 'player' },
      { nope: true },
    ],
    events: [{ kind: 'beat', beat: 'climax' }, { kind: 7 }, null],
    extra: '忽略我',
  });
  assert.ok(snap);
  assert.equal(snap.seq, 3);
  assert.equal(snap.members.length, 1);
  assert.equal(snap.members[0].name, '无名');
  assert.equal(snap.members[0].role, 'player');
  assert.equal(snap.events.length, 1);

  assert.equal(normalizeGuestUplink({ format: 'nope' }), null);
  const uplink = normalizeGuestUplink({
    format: 'starlore-room-uplink',
    peerId: 'p1',
    name: '甲',
    pendingDirective: { directiveId: 'd1', text: '前进' },
  });
  assert.ok(uplink);
  assert.equal(uplink.pendingDirective?.authorPeerId, 'p1');
  assert.equal(uplink.role, 'player');
});

test('封版 / 解版使用邀请码固定密钥，且互不通用', async () => {
  const snap = appendRoomEvent(makeSnapshot(), { kind: 'beat', beat: 'foreshadow' }, 1234);
  const sealed = await sealRoomPayload(snap, fixedKey);
  const opened = normalizeRoomSnapshot(await unpackRoomPayload(sealed, fixedKey));
  assert.ok(opened);
  assert.equal(opened.seq, snap.seq);
  assert.equal(opened.events.length, 1);

  // 换一把密钥解不开
  const otherKey = fixedKey.slice(0, -2) + (fixedKey.endsWith('AA') ? 'BB' : 'AA');
  await assert.rejects(() => unpackRoomPayload(sealed, otherKey));

  // 截断的包直接报错
  await assert.rejects(() => unpackRoomPayload(sealed.slice(0, 8), fixedKey));
});
