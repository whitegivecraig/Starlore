import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OutboundCommandQueue,
  nextReconnectDelayMs,
} from '../src/utils/roomReconnect.ts';

describe('roomReconnect', () => {
  it('指数退避递增并受 maxDelayMs 与 maxAttempts 限制', () => {
    const d0 = nextReconnectDelayMs(0, { baseDelayMs: 1000, factor: 2, maxDelayMs: 5000, maxAttempts: 4 });
    const d1 = nextReconnectDelayMs(1, { baseDelayMs: 1000, factor: 2, maxDelayMs: 5000, maxAttempts: 4 });
    const d2 = nextReconnectDelayMs(2, { baseDelayMs: 1000, factor: 2, maxDelayMs: 5000, maxAttempts: 4 });
    const d3 = nextReconnectDelayMs(3, { baseDelayMs: 1000, factor: 2, maxDelayMs: 5000, maxAttempts: 4 });
    const d4 = nextReconnectDelayMs(4, { baseDelayMs: 1000, factor: 2, maxDelayMs: 5000, maxAttempts: 4 });
    assert.equal(d0, 1000);
    assert.equal(d1, 2000);
    assert.equal(d2, 4000);
    assert.equal(d3, 5000);
    assert.equal(d4, null);
  });

  it('jitterRatio 夹在 ±25% 内', () => {
    const low = nextReconnectDelayMs(0, { baseDelayMs: 1000, maxAttempts: 5 }, -1);
    const high = nextReconnectDelayMs(0, { baseDelayMs: 1000, maxAttempts: 5 }, 1);
    assert.equal(low, 750);
    assert.equal(high, 1250);
  });

  it('OutboundCommandQueue 支持幂等去重、顺序补发与 ack 释放', () => {
    const q = new OutboundCommandQueue<string>(2);
    assert.equal(q.enqueue('c1', 'hello'), true);
    assert.equal(q.enqueue('c1', 'dup'), false);
    assert.equal(q.enqueue('c2', 'world'), true);
    assert.equal(q.enqueue('c3', 'overflow'), true);
    assert.equal(q.size, 2);

    const drained = q.drain();
    assert.deepEqual(drained.map((d) => d.id), ['c2', 'c3']);
    assert.ok(drained[0].seq < drained[1].seq);
    assert.equal(q.size, 0);

    // 未 ack 的仍防重
    assert.equal(q.enqueue('c2', 'dup-after-drain'), false);
    q.ack('c2');
    assert.equal(q.enqueue('c2', 're-enqueue'), true);
  });
});
