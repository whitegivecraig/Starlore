import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RoomPeerClient } from '../src/utils/roomPeerClient.ts';
import {
  ROOM_SCHEMA_VERSION,
  roomChannelKey,
  roomUplinkKey,
  sealRoomPayload,
  unpackRoomPayload,
  type GuestUplink,
  type RoomSnapshot,
} from '../src/utils/roomProtocol.ts';
import { bytesToBase64Url } from '../src/utils/roomShared.ts';
import type { RoomTransport } from '../src/utils/roomTransport.ts';

function createMockTransport() {
  const store = new Map<string, string>();
  const transport: RoomTransport = {
    async put(key, payload) {
      store.set(key, payload);
    },
    async get(key) {
      return store.get(key) ?? null;
    },
    async listKeys(prefix) {
      return [...store.keys()].filter((k) => k.startsWith(prefix));
    },
  };
  return { store, transport };
}

test('RoomPeerClient: 连续发送 3 条指令时经 OutboundCommandQueue 按序补发，不覆盖不丢包', async () => {
  const roomId = 'RQUEUE01';
  const keyStr = bytesToBase64Url(new Uint8Array(32).fill(7));
  const peerId = 'guest-1';
  const { store, transport } = createMockTransport();

  const client = new RoomPeerClient({
    roomId,
    keyStr,
    peerId,
    name: '旅人',
    transport,
    pollIntervalMs: 60_000,
  });

  try {
    await client.start();
    const d1 = await client.sendDirective('第一条指令');
    const d2 = await client.sendDirective('第二条指令');
    const d3 = await client.sendDirective('第三条指令');
    assert.ok(d1 && d2 && d3);

    const readPending = async () => {
      const raw = store.get(roomUplinkKey(roomId, peerId));
      assert.ok(raw);
      const uplink = (await unpackRoomPayload(raw, keyStr)) as GuestUplink;
      return uplink.pendingDirective;
    };

    assert.equal((await readPending())?.directiveId, d1, '队首应保持第一条指令');

    const writeSnapshot = async (seq: number, echoedIds: string[]) => {
      const snap: RoomSnapshot = {
        schemaVersion: ROOM_SCHEMA_VERSION,
        format: 'starlore-room-snapshot',
        roomId,
        seq,
        updatedAt: Date.now(),
        sessionTitle: '测试房',
        dmName: 'DM',
        members: [{ peerId, name: '旅人', role: 'player', lastSeenAt: Date.now() }],
        events: echoedIds.map((id) => ({
          kind: 'directive' as const,
          directiveId: id,
          authorPeerId: peerId,
          authorName: '旅人',
          text: id,
          mode: 'ic' as const,
          at: Date.now(),
        })),
      };
      store.set(roomChannelKey(roomId), await sealRoomPayload(snap, keyStr));
    };

    // 回执 d1 后应晋升 d2
    await writeSnapshot(1, [d1]);
    await (client as unknown as { tick(): Promise<void> }).tick();
    assert.equal((await readPending())?.directiveId, d2, '回执 d1 后应晋升 d2');

    // 回执 d2 后应晋升 d3（验证队列中第 2..N 条没有丢失）
    await writeSnapshot(2, [d1, d2]);
    await (client as unknown as { tick(): Promise<void> }).tick();
    assert.equal((await readPending())?.directiveId, d3, '回执 d2 后应晋升 d3');

    // 回执 d3 后待发清空
    await writeSnapshot(3, [d1, d2, d3]);
    await (client as unknown as { tick(): Promise<void> }).tick();
    assert.equal(await readPending(), null, '全部回执后 pendingDirective 应清空');
  } finally {
    client.stop();
  }
});
