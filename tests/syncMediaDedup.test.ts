import assert from 'node:assert/strict';
import test from 'node:test';
import type { PersistedState } from '../src/store/useAppStore.ts';
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import { aeadOpen, aeadSeal } from '../src/utils/chacha.ts';
import { MEDIA_REF_PREFIX, hashMediaValue } from '../src/utils/mediaVault.ts';
import {
  createPairInvitation,
  createPairRecord,
  deviceSyncSlotKey,
  pullPeerSyncSlots,
  pushDeviceSyncSlot,
  type AutoSyncEnvelope,
} from '../src/utils/autoSyncChannel.ts';
import { sealRoomPayload, unpackRoomPayload } from '../src/utils/roomProtocol.ts';
import { buildSyncBundle } from '../src/utils/syncBundle.ts';
import { applySyncDelta, buildSyncManifest, computeSyncDelta } from '../src/utils/syncDelta.ts';
import { dedupeSyncBundleMedia } from '../src/utils/syncMediaDedup.ts';
import type { RoomTransport } from '../src/utils/roomTransport.ts';
import { aeadOpenAsync, aeadSealAsync } from '../src/utils/workerBridge.ts';

const DATA_A = `data:image/png;base64,${'A'.repeat(5000)}`;
const DATA_B = `data:image/png;base64,${'B'.repeat(5000)}`;
const HASH_A = hashMediaValue(DATA_A);
const HASH_B = hashMediaValue(DATA_B);
const REF_A = `${MEDIA_REF_PREFIX}${HASH_A}`;
const REF_B = `${MEDIA_REF_PREFIX}${HASH_B}`;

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

/** 原始 data URL 版本：角色头像 + 消息配图都是大 data URL（未沉降） */
function stateWithRawMedia(): PersistedState {
  const state = normalizePersistedState({});
  state.characters = [{ ...state.characters[0], id: 'c-media', name: '媒体角色', avatar: DATA_A }];
  state.sessions = [
    {
      ...state.sessions[0],
      id: 's-media',
      title: '带图存档',
      updatedAt: 1,
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          content: '看图',
          timestamp: 1,
          image: { url: DATA_B, prompt: '测试' },
        },
      ],
    },
  ];
  return state;
}

/** 引用版本：本机 OPFS 已沉降，存档里存的是 media:// 引用 */
function stateWithRefs(): PersistedState {
  const state = stateWithRawMedia();
  state.characters = [{ ...state.characters[0], avatar: REF_A }];
  state.sessions = [
    {
      ...state.sessions[0],
      messages: [{ ...state.sessions[0].messages[0], image: { url: REF_B, prompt: '测试' } }],
    },
  ];
  return state;
}

/** 让增量非空：改一下会话内容并更新时间戳 */
function touchSession(state: PersistedState): PersistedState {
  const session = state.sessions[0];
  return {
    ...state,
    sessions: [
      {
        ...session,
        updatedAt: (session.updatedAt || 0) + 1,
        messages: [...session.messages, { id: 'm2', role: 'user', content: '改动', timestamp: 2 }],
      },
    ],
  };
}

test('媒体去重: 对端已持有全部哈希时只发引用，原始 data URL 零冗余传输', async () => {
  const base = stateWithRawMedia();
  const manifest = await buildSyncManifest(base);
  const next = touchSession({
    ...base,
    characters: [{ ...base.characters[0], name: '媒体角色·改名' }],
  });

  // 增量链路：会话与角色都变更，但对端两个哈希都有
  const { delta } = await computeSyncDelta(
    next,
    { ...manifest, mediaHashes: [HASH_A, HASH_B] },
    true,
    { localMediaPool: {} }
  );
  const json = JSON.stringify(delta);
  assert.ok(!json.includes(DATA_A.slice(0, 40)), '已持有头像不应再内嵌原始 data URL');
  assert.ok(!json.includes(DATA_B.slice(0, 40)), '已持有配图不应再内嵌原始 data URL');
  assert.ok(json.includes(REF_A));
  assert.ok(json.includes(REF_B));
  assert.equal(delta.mediaPool, undefined, '无缺失分片时不该出现 mediaPool');

  // 全量包链路同样生效
  const bundle = buildSyncBundle(next, true, { remoteMediaHashes: new Set([HASH_A, HASH_B]) });
  assert.equal(bundle.state.characters[0].avatar, REF_A);
  assert.equal(bundle.state.sessions[0].messages[0].image?.url, REF_B);
  assert.equal(bundle.mediaPool, undefined);
});

test('媒体去重: 对端只持有部分哈希时，mediaPool 仅补传缺失的那一片', async () => {
  const base = stateWithRefs();
  const manifest = await buildSyncManifest(base);
  const next = touchSession(base);

  // 对端只有 A；B 需要本机池补传
  const { delta } = await computeSyncDelta(
    next,
    { ...manifest, mediaHashes: [HASH_A] },
    true,
    { localMediaPool: { [HASH_B]: DATA_B } }
  );
  assert.deepEqual(Object.keys(delta.mediaPool ?? {}), [HASH_B], '只补传缺失的 B');
  assert.equal(delta.mediaPool?.[HASH_B], DATA_B);
  assert.ok(!JSON.stringify(delta.mediaPool).includes(HASH_A), '对端已有的 A 不该出现在补传池');

  // 没有本机池且无 OPFS 时：保留引用、不编造分片
  const bare = await computeSyncDelta(next, { ...manifest, mediaHashes: [HASH_A] }, true);
  assert.equal(bare.delta.mediaPool, undefined);
  assert.ok(JSON.stringify(bare.delta).includes(REF_B));
});

test('dedupeSyncBundleMedia: 注入读取器时只补传对端缺失的引用分片', async () => {
  const base = buildSyncBundle(stateWithRefs());
  const out = await dedupeSyncBundleMedia(
    base,
    new Set([HASH_A]),
    async (hashes) => (hashes.includes(HASH_B) ? { [HASH_B]: DATA_B } : {})
  );
  assert.equal(out.state.characters[0].avatar, REF_A);
  assert.equal(out.state.sessions[0].messages[0].image?.url, REF_B);
  assert.deepEqual(Object.keys(out.mediaPool ?? {}), [HASH_B]);
});

test('媒体去重: 接收端还原补传分片，本机已有哈希保留引用复用', () => {
  const delta = {
    schemaVersion: 2,
    format: 'starlore-sync-delta',
    exportedAt: 1,
    baseCreatedAt: null,
    includesImages: true,
    sessions: stateWithRefs().sessions,
    deletedSessionIds: [],
    characters: stateWithRefs().characters,
    deletedCharacterIds: [],
    worldbooks: [],
    deletedWorldbookIds: [],
    personas: [],
    deletedPersonaIds: [],
    summaries: [],
    deletedSummaryIds: [],
    textRules: [],
    deletedTextRuleIds: [],
    extensions: [],
    deletedExtensionIds: [],
    activeSessionId: 's-media',
    mediaPool: { [HASH_B]: DATA_B },
  };

  // 本机池已有 A：A 继续用引用；B 用对端补传的分片还原成 data URL
  const mergedLocal = applySyncDelta(normalizePersistedState({}), delta, {
    localMediaPool: { [HASH_A]: DATA_A },
  });
  assert.equal(mergedLocal.characters.find((c) => c.id === 'c-media')?.avatar, REF_A);
  const msgImage = mergedLocal.sessions.find((s) => s.id === 's-media')?.messages[0].image;
  assert.equal(msgImage?.url, DATA_B);

  // 本机无池时：对端补传的 B 照样还原；未补传的 A 保持引用（交给本机 OPFS 懒加载）
  const mergedEmpty = applySyncDelta(normalizePersistedState({}), delta);
  assert.equal(mergedEmpty.characters.find((c) => c.id === 'c-media')?.avatar, REF_A);
  assert.equal(
    mergedEmpty.sessions.find((s) => s.id === 's-media')?.messages[0].image?.url,
    DATA_B
  );
});

test('媒体去重: 旧版清单/旧包不带 mediaHashes 时保持原样内嵌（向后兼容）', async () => {
  const base = stateWithRawMedia();
  const full = await buildSyncManifest(base);
  const legacyManifest = { ...full };
  delete legacyManifest.mediaHashes;

  const next = touchSession({
    ...base,
    characters: [{ ...base.characters[0], name: '媒体角色·改名' }],
  });
  const { delta } = await computeSyncDelta(next, legacyManifest, true);
  const json = JSON.stringify(delta);
  assert.ok(json.includes(DATA_A.slice(0, 40)), '旧对端仍应收到原始内嵌数据');
  assert.ok(json.includes(DATA_B.slice(0, 40)));
  assert.ok(!json.includes(MEDIA_REF_PREFIX), '旧对端不该收到引用语义');
  assert.equal(delta.mediaPool, undefined);

  // 旧包（无 mediaPool）合并不报错且内容完整
  const merged = applySyncDelta(normalizePersistedState({}), delta);
  assert.ok(JSON.stringify(merged).includes(DATA_B.slice(0, 40)));
});

test('workerBridge: aeadSealAsync/aeadOpenAsync 同步回退往返一致且不破坏调用方 buffer', async () => {
  const key = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));

  const small = new TextEncoder().encode('x'.repeat(1024));
  const sealedSmall = await aeadSealAsync(key, nonce, small);
  assert.deepEqual(await aeadOpenAsync(key, nonce, sealedSmall), small);

  // ≥64KB 会尝试 Worker；Node 单测环境自动回退同步实现
  const big = new Uint8Array(200 * 1024);
  big.fill(7);
  const snapshot = big.slice();
  const sealedBig = await aeadSealAsync(key, nonce, big);
  assert.deepEqual(big, snapshot, '原始 buffer 不能被 transfer/detach 破坏');
  assert.deepEqual(await aeadOpenAsync(key, nonce, sealedBig), big);

  // 与同步实现结构一致：同 key/nonce/明文同长度，可交叉解密
  const syncSealed = aeadSeal(key, nonce, small);
  assert.equal(sealedSmall.length, syncSealed.length);
  assert.deepEqual(aeadOpen(key, nonce, sealedSmall), small);
  assert.deepEqual(await aeadOpenAsync(key, nonce, syncSealed), small);

  const bad = sealedSmall.slice();
  bad[bad.length - 1] ^= 1;
  assert.equal(await aeadOpenAsync(key, nonce, bad), null, '篡改密文必须校验失败');
});

test('配对同步: push 声明 mediaHashes，对端拉取后回推按已知哈希裁剪重复媒体', async () => {
  const transport = new FakeTransport();
  const inv = createPairInvitation();
  const pairA = createPairRecord({ pairId: inv.pairId, keyStr: inv.keyStr, deviceName: 'A' });
  const pairB = createPairRecord({ pairId: inv.pairId, keyStr: inv.keyStr, deviceName: 'B' });

  // A 推流：本机媒体已沉降为引用，信封声明持有的哈希
  await pushDeviceSyncSlot({ pair: pairA, state: stateWithRefs(), transport, now: 1000 });
  const pulledByB = await pullPeerSyncSlots({ pair: pairB, transport });
  assert.equal(pulledByB.updates.length, 1);
  assert.deepEqual(pulledByB.updates[0].mediaHashes?.sort(), [HASH_A, HASH_B].sort());
  assert.deepEqual(pairB.peerMediaHashes?.[pairA.deviceId]?.sort(), [HASH_A, HASH_B].sort());

  // B 回推：头像存的是「与 A 相同内容的原始 data URL」，应被裁剪成引用而不是重传
  const stateB = touchSession(stateWithRefs());
  stateB.characters = [{ ...stateB.characters[0], avatar: DATA_A }];
  await pushDeviceSyncSlot({ pair: pairB, state: stateB, transport, now: 2000 });

  const sealedB = await transport.get(deviceSyncSlotKey(inv.pairId, pairB.deviceId));
  assert.ok(sealedB);
  const envelopeB = (await unpackRoomPayload(sealedB, inv.keyStr)) as AutoSyncEnvelope;
  const jsonB = JSON.stringify(envelopeB.bundle.state);
  assert.ok(!jsonB.includes(DATA_A.slice(0, 40)), '对端已持有的哈希不应再内嵌原始 data URL');
  assert.ok(jsonB.includes(REF_A));
});

test('配对同步: 接收端用对端 mediaPool 还原引用；对端已声明持有的哈希保留引用', async () => {
  const transport = new FakeTransport();
  const inv = createPairInvitation();
  const pairA = createPairRecord({ pairId: inv.pairId, keyStr: inv.keyStr, deviceName: 'A' });
  const pairB = createPairRecord({ pairId: inv.pairId, keyStr: inv.keyStr, deviceName: 'B' });

  // 手工模拟 A 的包：状态是引用，并把 B 分片放在 mediaPool 补传
  const bundle = buildSyncBundle(stateWithRefs());
  bundle.mediaPool = { [HASH_B]: DATA_B };
  const sealed = await sealRoomPayload(
    {
      format: 'starlore-auto-sync-slot',
      version: 1,
      pairId: inv.pairId,
      deviceId: pairA.deviceId,
      deviceName: 'A',
      updatedAt: 3000,
      bundle,
      mediaHashes: [HASH_A],
    },
    inv.keyStr
  );
  await transport.put(deviceSyncSlotKey(inv.pairId, pairA.deviceId), sealed);

  const pulled = await pullPeerSyncSlots({ pair: pairB, transport });
  assert.equal(pulled.updates.length, 1);
  const state = pulled.updates[0].bundle.state;
  // B 缺失且对端补传 -> 展开成 data URL；A 对端已声明 -> 保留引用复用
  assert.equal(state.sessions[0].messages[0].image?.url, DATA_B);
  assert.equal(state.characters[0].avatar, REF_A);
  assert.deepEqual(pairB.peerMediaHashes?.[pairA.deviceId], [HASH_A]);
});
