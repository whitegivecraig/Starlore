import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioVisibilityGate } from '../src/utils/audioLifecycle.ts';

function countingGate() {
  const calls: string[] = [];
  const gate = createAudioVisibilityGate({
    onSuspend: () => calls.push('suspend'),
    onResume: () => calls.push('resume'),
  });
  return { gate, calls };
}

test('音频可见性：在播时切后台挂起，重复隐藏事件只挂起一次', () => {
  const { gate, calls } = countingGate();
  gate.setActive(true);
  gate.handle(true);
  gate.handle(true);
  assert.deepEqual(calls, ['suspend']);
  assert.equal(gate.isSuspended(), true);
});

test('音频可见性：回前台只恢复被挂起过的音层', () => {
  const { gate, calls } = countingGate();
  gate.setActive(true);
  gate.handle(true);
  gate.handle(false);
  gate.handle(false);
  assert.deepEqual(calls, ['suspend', 'resume']);
  assert.equal(gate.isSuspended(), false);
});

test('音频可见性：未在播时切后台不挂起，回前台也不误恢复', () => {
  const { gate, calls } = countingGate();
  gate.setActive(false);
  gate.handle(true);
  gate.handle(false);
  assert.deepEqual(calls, []);
});

test('音频可见性：后台期间被用户关掉，回前台不复活', () => {
  const { gate, calls } = countingGate();
  gate.setActive(true);
  gate.handle(true);
  gate.setActive(false);
  gate.handle(false);
  assert.deepEqual(calls, ['suspend']);
  assert.equal(gate.isSuspended(), false);
});
