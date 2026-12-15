import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRoomCrossAppToken, buildRoomShareUrl, extractRoomInviteFromUrl } from '../src/utils/syncUrl.ts';
import {
  ROOM_CONTROL_SUFFIX,
  ROOM_EVENT_LIMIT,
  ROOM_FOG_PREFIX,
  ROOM_INVITATION_PREFIX,
  ROOM_UPLINK_PREFIX,
  appendRoomEvent,
  buildWorldPatch,
  createMemberSecret,
  createRoomInvitation,
  createRoomSnapshot,
  deriveMemberKeyStr,
  isEventVisibleTo,
  normalizeGuestUplink,
  normalizeRoomControlPayload,
  normalizeRoomFogPayload,
  normalizeRoomSnapshot,
  parseRoomChannelKey,
  parseRoomInvitation,
  refreshRoomSnapshot,
  roomChannelKey,
  roomControlKey,
  roomFogKey,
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

test('知情过滤：未绑定角色只看公开，名单内角色可见私密', () => {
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
  // 未绑定角色：不再默认放开，私密事件一律不可见
  assert.equal(isEventVisibleTo(event, undefined, ['c1']), false);
  // 「名单角色已不存在」时按公开处理，避免把人锁在门外
  assert.equal(isEventVisibleTo(event, 'c2', []), true);
  // 全场公开事件对未绑定角色也可看
  const publicEvent = {
    kind: 'turnEnd' as const,
    turn: 2,
    messageId: 'm2',
    sessionId: 's1',
    content: '公开',
  };
  assert.equal(isEventVisibleTo(publicEvent, undefined, ['c1']), true);
  assert.equal(isEventVisibleTo({ kind: 'beat', beat: 'daily' }, 'c2', []), true);
});

test('快照归一化：角色表与 presence 容忍脏字段', () => {
  const snap = normalizeRoomSnapshot({
    format: 'starlore-room-snapshot',
    roomId: 'ABCD2345',
    seq: 1,
    members: [
      { peerId: 'p1', name: '甲', role: 'player', characterId: '', joinedAt: 1, lastSeenSeq: 0, presence: 'away' },
      { peerId: 'p2', name: '乙', role: 'dm', joinedAt: 2, lastSeenSeq: 0, presence: 'sleeping' },
    ],
    characters: [
      { id: 'c1', name: '剑士', epithet: '流浪' },
      { id: 'c1', name: '重复', epithet: '忽略' },
      { nope: true },
      { id: '', name: '空 id' },
    ],
  });
  assert.ok(snap);
  assert.deepEqual(
    snap.members.map((m) => [m.peerId, m.presence]),
    [
      ['p1', 'away'],
      ['p2', 'online'],
    ]
  );
  assert.deepEqual(snap.characters, [{ id: 'c1', name: '剑士', epithet: '流浪' }]);

  // 缺 characters 字段时补空数组，前端选角不会崩
  const bare = normalizeRoomSnapshot({
    format: 'starlore-room-snapshot',
    roomId: 'ABCD2345',
    seq: 0,
    members: [],
    events: [],
  });
  assert.ok(bare);
  assert.deepEqual(bare.characters, []);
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

test('世界账本增量：只带变化字段，无变化返回 null', () => {
  const prev = {
    timeLabel: '黄昏',
    location: '酒馆',
    weather: '晴',
    presentCharacterIds: ['c1', 'c2'],
  };
  // 完全没变 → 不产生事件
  assert.equal(buildWorldPatch(prev, { ...prev }), null);
  // 空 → 空也不产生事件
  assert.equal(buildWorldPatch(null, null), null);

  const patch = buildWorldPatch(prev, {
    timeLabel: '黄昏',
    location: '码头',
    weather: '晴',
    presentCharacterIds: ['c1', 'c3'],
  });
  assert.ok(patch);
  assert.equal(patch.kind, 'worldPatch');
  assert.equal(patch.location, '码头');
  assert.equal(patch.weather, undefined); // 没变不带
  assert.deepEqual(patch.presentCharacterIds, ['c1', 'c3']);

  // 地点被清空：显式置 undefined（JSON 里即删除）
  const cleared = buildWorldPatch(prev, { ...prev, location: '   ' });
  assert.ok(cleared);
  assert.equal('location' in cleared, true);
  assert.equal(cleared.location, undefined);

  // 在场清空：undefined 表示变空
  const emptied = buildWorldPatch(prev, { ...prev, presentCharacterIds: [] });
  assert.ok(emptied);
  assert.equal(emptied.presentCharacterIds, undefined);

  // 时间标签不在增量协议里（场景条直接读快照 worldState）
  const timeOnly = buildWorldPatch(prev, { ...prev, timeLabel: '第2天' });
  assert.equal(timeOnly, null);
});

test('快照归一化：turnEnd 清洗 speakerId / at', () => {
  const snap = normalizeRoomSnapshot({
    format: 'starlore-room-snapshot',
    roomId: 'r1',
    seq: 1,
    events: [
      { kind: 'turnEnd', turn: 1, content: 'x', speakerId: 42, at: '999' },
      { kind: 'turnEnd', turn: 2, content: 'y', speakerId: 'c1', at: 1234.9 },
    ],
  });
  assert.ok(snap);
  const [a, b] = snap.events as Array<Record<string, unknown>>;
  assert.equal(a.speakerId, undefined); // 非字符串丢弃
  assert.equal(a.at, undefined); // 非数字丢弃
  assert.equal(b.at, 1234.9); // 合法时间戳原样保留
  assert.equal(b.speakerId, 'c1'); // 合法值保留
});

test('通道键：私密投递槽位 #f/<peerId> 与成员密钥派生', async () => {
  const fogKey = roomFogKey('ROOMTEST', 'p-g1');
  assert.equal(fogKey, `RROOMTEST${ROOM_FOG_PREFIX}p-g1`);
  assert.equal(ROOM_FOG_PREFIX, '#f/');

  const parsedFog = parseRoomChannelKey(fogKey);
  assert.deepEqual(parsedFog, { roomId: 'ROOMTEST', peerId: 'p-g1' });
  const parsedUplink = parseRoomChannelKey(roomUplinkKey('ROOMTEST', 'p-g1'));
  assert.deepEqual(parsedUplink, { roomId: 'ROOMTEST', peerId: 'p-g1' });
  assert.deepEqual(parseRoomChannelKey(roomChannelKey('ROOMTEST')), { roomId: 'ROOMTEST' });

  // 秘密随机且非空
  const secretA = createMemberSecret();
  const secretB = createMemberSecret();
  assert.ok(secretA && secretB && secretA !== secretB);

  // 派生密钥确定性、可复现（刷新重连靠它解旧块）
  const key1a = await deriveMemberKeyStr(fixedKey, secretA);
  const key1b = await deriveMemberKeyStr(fixedKey, secretA);
  assert.equal(key1a, key1b);
  // 不同秘密 → 不同密钥；主密钥不同 → 也不同
  assert.notEqual(key1a, await deriveMemberKeyStr(fixedKey, secretB));
  assert.notEqual(key1a, await deriveMemberKeyStr(secretA /* 仍合法 base64url */, secretA));
});

test('私密投递块归一化：过滤缺字段 / 重复 messageId', () => {
  const payload = normalizeRoomFogPayload({
    format: 'starlore-room-fog',
    roomId: 'ROOMTEST',
    events: [
      { kind: 'turnEnd', turn: 3, messageId: 'm1', content: '密语', at: 5 },
      { kind: 'turnEnd', turn: 4, messageId: 'm1', content: '重复的密语' }, // 重复 id 丢弃
      { kind: 'turnEnd', turn: 5, messageId: 'm2' }, // 缺 content 丢弃
      { kind: 'worldPatch', location: '酒馆' }, // 非 turnEnd 丢弃
    ],
  });
  assert.ok(payload);
  assert.equal(payload!.roomId, 'ROOMTEST');
  assert.equal(payload!.events.length, 1);
  assert.equal(payload!.events[0].messageId, 'm1');

  // 格式 / 房间号不对一律 null
  assert.equal(normalizeRoomFogPayload({ format: 'starlore-room-snapshot' }), null);
  assert.equal(
    normalizeRoomFogPayload({ format: 'starlore-room-fog', roomId: 42, events: [] }),
    null
  );
});

test('控制帧：移交槽位 #ctl 解析与载荷归一化', async () => {
  const ctlKey = roomControlKey('ROOMTEST');
  assert.equal(ctlKey, `RROOMTEST${ROOM_CONTROL_SUFFIX}`);
  assert.equal(ROOM_CONTROL_SUFFIX, '#ctl');
  // 控制帧没有 peerId
  assert.deepEqual(parseRoomChannelKey(ctlKey), { roomId: 'ROOMTEST' });
  // 脏数据 / 非本房间前缀照样拒绝
  assert.equal(parseRoomChannelKey(`RABC${ROOM_CONTROL_SUFFIX}`), null);

  // 主密钥密封的移交帧可被解析，且内容原样保留
  const sealed = await sealRoomPayload(
    {
      format: 'starlore-room-control',
      kind: 'handover',
      roomId: 'ROOMTEST',
      newHostPeerId: 'p-g1',
      at: 1700000000000,
    },
    fixedKey
  );
  const payload = normalizeRoomControlPayload(await unpackRoomPayload(sealed, fixedKey));
  assert.ok(payload);
  assert.equal(payload!.kind, 'handover');
  assert.equal(payload!.newHostPeerId, 'p-g1');
  assert.equal(payload!.at, 1700000000000);

  // 缺字段 / 错 kind / 非数字时间戳一律 null
  assert.equal(
    normalizeRoomControlPayload({
      format: 'starlore-room-control',
      kind: 'handover',
      roomId: 'ROOMTEST',
      newHostPeerId: '',
      at: 1,
    }),
    null
  );
  assert.equal(
    normalizeRoomControlPayload({
      format: 'starlore-room-control',
      kind: 'kick',
      roomId: 'ROOMTEST',
      newHostPeerId: 'p-g1',
      at: 1,
    }),
    null
  );
  assert.equal(
    normalizeRoomControlPayload({
      format: 'starlore-room-control',
      kind: 'handover',
      roomId: 'ROOMTEST',
      newHostPeerId: 'p-g1',
      at: '999',
    }),
    null
  );
});

// ---------- Step 1（P0）：大厅阶段 / 世界观 / 角色认领 ----------

test('快照默认值：新房间为 lobby，无简介、无开放角色', () => {
  const snap = makeSnapshot();
  assert.equal(snap.roomPhase, 'lobby');
  assert.equal(snap.worldIntro, undefined);
  assert.deepEqual(snap.playableRoles, []);
});

test('快照归一化：房间阶段 / 世界观简介 / 开放角色容忍脏字段', () => {
  const snap = makeSnapshot();
  const dirty = normalizeRoomSnapshot({
    ...snap,
    // @ts-expect-error 故意喂脏值
    roomPhase: 'bogus',
    worldIntro: { title: '   ', summary: '', ruleset: 'xyz' },
    playableRoles: [
      { id: 'c1', name: '剑士', claimedByPeerId: 'p1' },
      { id: 'c1', name: '重复的剑士', claimedByPeerId: 'p2' },
      { id: 'c2', name: '', title: '流浪', claimedByPeerId: '' },
      { id: 'c3', name: '法师', claimedByPeerId: 42 },
    ],
  });
  assert.ok(dirty);
  assert.equal(dirty!.roomPhase, 'lobby', '非法阶段退回 lobby');
  assert.equal(dirty!.worldIntro, undefined, '标题与摘要都空视为未提供');
  assert.deepEqual(
    dirty!.playableRoles.map((r) => [r.id, r.name, r.claimedByPeerId]),
    [
      ['c1', '剑士', 'p1'],
      ['c2', '未知角色', undefined],
      ['c3', '法师', undefined],
    ]
  );

  const valid = normalizeRoomSnapshot({
    ...snap,
    roomPhase: 'playing',
    worldIntro: { title: '雾都夜行', summary: '前提', ruleset: 'coc' },
  });
  assert.ok(valid);
  assert.equal(valid!.roomPhase, 'playing');
  assert.equal(valid!.worldIntro!.ruleset, 'coc');
});

test('refreshRoomSnapshot：阶段 / 简介 / 角色表变化会推进 seq', () => {
  const snap = makeSnapshot();
  const samePhase = refreshRoomSnapshot(snap, { roomPhase: 'lobby', now: 2000 });
  assert.equal(samePhase, snap, '同值 patch 不应产生新快照');

  const playing = refreshRoomSnapshot(snap, { roomPhase: 'playing', now: 2000 });
  assert.notEqual(playing, snap);
  assert.equal(playing.seq, snap.seq + 1);

  const withIntro = refreshRoomSnapshot(snap, {
    worldIntro: { title: '新剧本', summary: '', ruleset: 'dnd' },
    now: 2000,
  });
  assert.equal(withIntro.worldIntro!.title, '新剧本');
  assert.equal(withIntro.worldIntro!.ruleset, 'dnd');

  const cleared = refreshRoomSnapshot(withIntro, { worldIntro: undefined, now: 2100 });
  assert.equal(cleared.worldIntro, undefined);

  const roles = refreshRoomSnapshot(snap, {
    playableRoles: [{ id: 'c1', name: '剑士', claimedByPeerId: 'p1' }],
    now: 2000,
  });
  assert.deepEqual(roles.playableRoles, [
    { id: 'c1', name: '剑士', claimedByPeerId: 'p1' },
  ]);
});

test('上行归一化：requestedRoleId / ready 容忍缺失与脏值', () => {
  const base = {
    format: 'starlore-room-uplink',
    peerId: 'p1',
    name: '甲',
    role: 'player',
    lastSeq: 0,
    at: 1,
    pendingDirective: null,
  } as const;

  const empty = normalizeGuestUplink(base);
  assert.ok(empty);
  assert.equal(empty!.requestedRoleId, null);
  assert.equal(empty!.ready, false);

  const dirty = normalizeGuestUplink({
    ...base,
    requestedRoleId: 42,
    ready: 'yes',
  });
  assert.equal(dirty!.requestedRoleId, null);
  assert.equal(dirty!.ready, false);

  const filled = normalizeGuestUplink({ ...base, requestedRoleId: 'c1', ready: true });
  assert.equal(filled!.requestedRoleId, 'c1');
  assert.equal(filled!.ready, true);
});


test('房间一键邀请链接：fragment 携带邀请码与可选自建中转往返，拒绝非 http 中转', () => {
  const { code } = createRoomInvitation();
  const url = buildRoomShareUrl('https://example.com', '/rp/', code, 'https://relay.example.com/sync-relay/');
  assert.ok(url.includes('#'));
  assert.ok(!url.includes('?room='), '密钥应只放 fragment，不走 query');
  assert.deepEqual(extractRoomInviteFromUrl(url), {
    code,
    relayUrl: 'https://relay.example.com/sync-relay',
  });

  const urlNoRelay = buildRoomShareUrl('https://example.com', '/', code);
  assert.deepEqual(extractRoomInviteFromUrl(urlNoRelay), {
    code,
    relayUrl: undefined,
  });

  assert.deepEqual(
    extractRoomInviteFromUrl(`https://example.com/#room=${encodeURIComponent(code)}&relay=javascript:alert(1)`),
    { code, relayUrl: undefined }
  );
  assert.equal(extractRoomInviteFromUrl('https://example.com/#room=INVALID'), null);
});

test('跨端房间口令：RM-...@relay 往返解析并过滤 tauri.localhost', () => {
  const { code } = createRoomInvitation();
  const token = buildRoomCrossAppToken(code, 'https://relay.example.com/sync-relay/');
  assert.equal(token, `${code}@https://relay.example.com/sync-relay`);
  assert.deepEqual(extractRoomInviteFromUrl(token), {
    code,
    relayUrl: 'https://relay.example.com/sync-relay',
  });
  assert.equal(buildRoomCrossAppToken(code, 'http://tauri.localhost/sync-relay'), code);
});

test('裸邀请码：RM-... 不带中转也能解析（与 SLP- 配对码行为对齐）', () => {
  const { code } = createRoomInvitation();
  // 之前这里返回 null，靠 RoomModal 的兜底才没炸；其它入口直接依赖就会静默失败。
  assert.deepEqual(extractRoomInviteFromUrl(code), { code });
  assert.deepEqual(extractRoomInviteFromUrl(`  ${code}  `), { code });
  // 粘贴时常带上说明文字或换行：取第一个片段
  assert.deepEqual(extractRoomInviteFromUrl(`${code}\n（复制这段发给我）`), { code });
  // 前缀对但格式不对的输入仍然拒绝
  assert.equal(extractRoomInviteFromUrl('RM-'), null);
  assert.equal(extractRoomInviteFromUrl('RM-xxx@not-a-url'), null);
});

test('deriveMemberKeyStr：无 crypto.subtle（http 内网）回退纯 JS SHA-256，与 WebCrypto 输出完全一致', async () => {
  const { keyStr } = createRoomInvitation();
  const secret = createMemberSecret();
  const webCryptoKey = await deriveMemberKeyStr(keyStr, secret);

  const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const origCrypto = globalThis.crypto;
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { getRandomValues: origCrypto.getRandomValues.bind(origCrypto) },
  });
  try {
    const fallbackKey = await deriveMemberKeyStr(keyStr, secret);
    assert.equal(fallbackKey, webCryptoKey);
  } finally {
    if (origDesc) Object.defineProperty(globalThis, 'crypto', origDesc);
  }
});
