import assert from 'node:assert/strict';
import test from 'node:test';
import type { PersistedState } from '../src/store/useAppStore.ts';
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import {
  computeStateSignature,
  createPairInvitation,
  createPairRecord,
  deviceSyncSlotKey,
  parseDeviceSyncSlotKey,
  parsePairInvitation,
  pullPeerSyncSlots,
  pushDeviceSyncSlot,
} from '../src/utils/autoSyncChannel.ts';
import type { RoomTransport } from '../src/utils/roomTransport.ts';
import { mergePersistedState } from '../src/utils/syncBundle.ts';
import { buildPairShareUrl, extractPairInviteFromUrl } from '../src/utils/syncUrl.ts';

class FakeTransport implements RoomTransport {
  readonly store = new Map<string, string>();
  async put(key: string, payload: string): Promise<void> {
    this.store.set(key, payload);
  }
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async listKeys(prefix: string): Promise<string[]> {
    return Array.from(this.store.keys()).filter((k) => k.startsWith(prefix));
  }
}

test('配对邀请码与配对链接往返解析', () => {
  const { pairId, keyStr, code } = createPairInvitation();
  assert.ok(code.startsWith('SLP-'));
  assert.deepEqual(parsePairInvitation(code), { pairId, keyStr });
  assert.equal(parsePairInvitation('RM-INVALID.123'), null);

  const url = buildPairShareUrl('https://example.com', '/rp/', code, 'https://relay.example.com/');
  assert.ok(url.includes('#pair=SLP-'));
  assert.deepEqual(extractPairInviteFromUrl(url), {
    code,
    relayUrl: 'https://relay.example.com',
  });

  assert.deepEqual(extractPairInviteFromUrl(`${code}@https://relay.example.com/`), {
    code,
    relayUrl: 'https://relay.example.com',
  });
});

test('设备独立槽位键解析与防串房', () => {
  const key = deviceSyncSlotKey('PAIR1234', 'dev_a');
  assert.equal(key, 'RPAIR1234#d/dev_a');
  assert.deepEqual(parseDeviceSyncSlotKey(key), { pairId: 'PAIR1234', deviceId: 'dev_a' });
  assert.equal(parseDeviceSyncSlotKey('RPAIR1234#u/p1'), null);
  assert.equal(parseDeviceSyncSlotKey('RPAIR1234#d/a/b'), null);
});

test('双端一次配对：独立槽位互不覆盖、watermark 幂等且保留各自 API 设置', async () => {
  const transport = new FakeTransport();
  const inv = createPairInvitation();

  const pairA = createPairRecord({ pairId: inv.pairId, keyStr: inv.keyStr, deviceName: '电脑' });
  const pairB = createPairRecord({ pairId: inv.pairId, keyStr: inv.keyStr, deviceName: '手机' });

  const stateA: PersistedState = normalizePersistedState({});
  stateA.apiConfig = { ...stateA.apiConfig, baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'local-pc-secret' };
  stateA.sessions[0] = {
    ...stateA.sessions[0],
    title: '电脑端新进度',
    updatedAt: 2000,
    messages: [
      ...stateA.sessions[0].messages,
      { id: 'msg-from-pc', role: 'user', content: '你好', timestamp: 2000 },
    ],
  };

  // A 推送到自己的槽位（剥离密钥）
  const pushA = await pushDeviceSyncSlot({ pair: pairA, state: stateA, transport, now: 2000 });
  assert.ok(pushA.signature.length > 0);
  assert.ok(transport.store.has(deviceSyncSlotKey(inv.pairId, pairA.deviceId)));

  // B 拉取：拿到 A 的更新并合入，且不覆盖 B 自己的云端 API 配置
  const stateB: PersistedState = normalizePersistedState({});
  stateB.apiConfig = { ...stateB.apiConfig, baseUrl: 'https://api.deepseek.com/v1', apiKey: 'phone-ds-key' };

  const pullB1 = await pullPeerSyncSlots({ pair: pairB, transport });
  assert.equal(pullB1.updates.length, 1);
  assert.equal(pullB1.updates[0].peerDeviceName, '电脑');
  const mergedB = mergePersistedState(stateB, pullB1.updates[0].bundle.state, {
    mode: 'merge',
    keepLocalConfig: true,
  });
  assert.equal(mergedB.apiConfig.apiKey, 'phone-ds-key');
  assert.ok(mergedB.sessions.some((s) => s.messages.some((m) => m.id === 'msg-from-pc')));

  // 更新 watermark 后再次拉取：幂等跳过
  pairB.peerWatermarks[pairA.deviceId] = pullB1.updates[0].updatedAt;
  const pullB2 = await pullPeerSyncSlots({ pair: pairB, transport });
  assert.equal(pullB2.updates.length, 0);

  // B 推送到自己的独立槽位：A 的槽位仍在，互不覆盖
  const sigBefore = computeStateSignature(mergedB);
  mergedB.sessions[0] = {
    ...mergedB.sessions[0],
    updatedAt: 3000,
    messages: [
      ...mergedB.sessions[0].messages,
      { id: 'msg-from-phone', role: 'assistant', content: '手机回复', timestamp: 3000 },
    ],
  };
  assert.notEqual(computeStateSignature(mergedB), sigBefore);
  await pushDeviceSyncSlot({ pair: pairB, state: mergedB, transport, now: 3000 });
  assert.equal(transport.store.size, 2);

  // A 拉取 B 的槽位
  const pullA = await pullPeerSyncSlots({ pair: pairA, transport });
  assert.equal(pullA.updates.length, 1);
  assert.ok(
    pullA.updates[0].bundle.state.sessions.some((s) =>
      s.messages.some((m) => m.id === 'msg-from-phone')
    )
  );
});

test('边界：坏密文、跨组包与伪造 deviceId 槽位静默跳过，不阻塞正常对端', async () => {
  const transport = new FakeTransport();
  const inv = createPairInvitation();
  const otherInv = createPairInvitation();

  const pairA = createPairRecord({ pairId: inv.pairId, keyStr: inv.keyStr, deviceName: 'A' });
  const pairB = createPairRecord({ pairId: inv.pairId, keyStr: inv.keyStr, deviceName: 'B' });
  const stateA = normalizePersistedState({});

  await pushDeviceSyncSlot({ pair: pairA, state: stateA, transport, now: 5000 });
  // 1) 损坏密文
  await transport.put(deviceSyncSlotKey(inv.pairId, 'dev_corrupt'), 'not-valid-base64url');
  // 2) 用别的密钥加密的跨组包
  const foreignPair = createPairRecord({ pairId: otherInv.pairId, keyStr: otherInv.keyStr });
  await transport.put(
    deviceSyncSlotKey(inv.pairId, 'dev_foreign'),
    await (await import('../src/utils/roomProtocol.ts')).sealRoomPayload(
      {
        format: 'starlore-auto-sync-slot',
        version: 1,
        pairId: inv.pairId,
        deviceId: 'dev_foreign',
        deviceName: 'X',
        updatedAt: 9999,
        bundle: { version: 1, exportedAt: 9999, state: stateA },
      },
      otherInv.keyStr
    )
  );
  // 3) 同组密钥但内部 deviceId 与槽位键不一致（伪造槽位）
  await transport.put(
    deviceSyncSlotKey(inv.pairId, 'dev_spoof'),
    await (await import('../src/utils/roomProtocol.ts')).sealRoomPayload(
      {
        format: 'starlore-auto-sync-slot',
        version: 1,
        pairId: inv.pairId,
        deviceId: pairA.deviceId,
        deviceName: 'Spoof',
        updatedAt: 9999,
        bundle: { version: 1, exportedAt: 9999, state: stateA },
      },
      inv.keyStr
    )
  );
  void foreignPair;

  const pulled = await pullPeerSyncSlots({ pair: pairB, transport });
  assert.equal(pulled.updates.length, 1);
  assert.equal(pulled.updates[0].peerDeviceId, pairA.deviceId);
});

test('边界：时钟回拨时 pushedAt 仍单调递增；含图超限时自动降级纯文字同步', async () => {
  const transport = new FakeTransport();
  const inv = createPairInvitation();
  const pair = createPairRecord({
    pairId: inv.pairId,
    keyStr: inv.keyStr,
    includeImages: true,
  });
  pair.lastPushAt = 10000;

  const state = normalizePersistedState({});
  state.sessions[0] = {
    ...state.sessions[0],
    messages: [
      {
        id: 'm-img',
        role: 'assistant',
        content: '带图消息',
        timestamp: 5000,
        image: { url: 'data:image/png;base64,' + 'A'.repeat(2000), prompt: 'test' },
      },
    ],
  };

  // 故意传入比 lastPushAt 更小的 now，并把 maxSealedBytes 设小以触发降级
  const res = await pushDeviceSyncSlot({
    pair,
    state,
    transport,
    now: 5000,
    maxSealedBytes: 400,
  });
  assert.equal(res.pushedAt, 10001);
  assert.equal(res.downgradedNoImages, true);

  const pairB = createPairRecord({ pairId: inv.pairId, keyStr: inv.keyStr });
  const pulled = await pullPeerSyncSlots({ pair: pairB, transport });
  assert.equal(pulled.updates.length, 1);
  assert.equal(pulled.updates[0].bundle.state.sessions[0].messages[0].image, undefined);
});
