/**
 * 未显式配置同步中转时的默认解析：
 * - 生产站点必须优先尝试「同源 /sync-relay 反代」，否则会落到 SPA 回退的
 *   ${base}/__lan_sync（GET 返回 HTML、PUT 405），出现房间假开播、成员永远为空。
 * - dev / preview 下内置 __lan_sync 作为第二候选保留。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getLanRelayUrl,
  getRelayCandidates,
  getSameOriginRelayUrl,
} from '../src/utils/syncClient.ts';

test('getSameOriginRelayUrl 返回同源 /sync-relay', () => {
  (globalThis as { window?: unknown }).window = { location: { origin: 'http://47.103.11.36' } };
  try {
    assert.equal(getSameOriginRelayUrl(), 'http://47.103.11.36/sync-relay');
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test('getRelayCandidates：同源反代优先、__lan_sync 兜底且去重', () => {
  (globalThis as { window?: unknown }).window = { location: { origin: 'http://47.103.11.36' } };
  try {
    assert.equal(getLanRelayUrl(), 'http://47.103.11.36/__lan_sync');
    assert.deepEqual(getRelayCandidates(), [
      'http://47.103.11.36/sync-relay',
      'http://47.103.11.36/__lan_sync',
    ]);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test('无 window（SSR/纯 node）时返回空候选而不是抛错', () => {
  assert.deepEqual(getRelayCandidates(), []);
  assert.equal(getSameOriginRelayUrl(), '');
});
