import assert from 'node:assert/strict';
import test from 'node:test';
import { createVisibilityInterval, type VisibilityIntervalDeps } from '../src/utils/visibilityInterval.ts';

/** 可控的假环境：手动触发计时与可见性，验证「隐藏即停、回前台补跑一次」 */
function makeHarness(hidden = false) {
  let now = 0;
  let handle = 0;
  let hiddenState = hidden;
  const timers = new Map<number, { at: number; ms: number; fn: () => void }>();
  const listeners = new Set<() => void>();
  let runs = 0;
  let cleared = 0;
  let unsubscribed = 0;

  const deps: VisibilityIntervalDeps = {
    setTimer: (fn, ms) => {
      const id = ++handle;
      timers.set(id, { at: now + ms, ms, fn });
      return id;
    },
    clearTimer: (h) => {
      cleared += 1;
      timers.delete(h as number);
    },
    isHidden: () => hiddenState,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        unsubscribed += 1;
        listeners.delete(listener);
      };
    },
  };

  return {
    deps,
    task: () => {
      runs += 1;
    },
    get runs() {
      return runs;
    },
    get cleared() {
      return cleared;
    },
    get unsubscribed() {
      return unsubscribed;
    },
    get armed() {
      return timers.size;
    },
    /** 推进虚拟时间；interval 语义：到点执行并自动重排下一次 */
    tick(ms: number) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          t.fn();
          if (timers.has(id)) timers.set(id, { ...t, at: now + t.ms });
        }
      }
    },
    setHidden(next: boolean) {
      hiddenState = next;
      for (const l of [...listeners]) l();
    },
  };
}

test('可见时按节奏执行；隐藏即清表，回前台补跑一次再恢复', () => {
  const h = makeHarness();
  const ctrl = createVisibilityInterval(h.task, 5000, h.deps);
  ctrl.start();
  assert.equal(ctrl.isRunning(), true);
  assert.equal(h.armed, 1);

  h.tick(5000);
  assert.equal(h.runs, 1);
  assert.equal(h.armed, 1, '执行后应继续排下一次');

  h.setHidden(true);
  assert.equal(ctrl.isRunning(), false, '后台不应继续空转');
  assert.equal(h.armed, 0);

  // 隐藏期间即使有残留 tick 也不该跑任务
  h.tick(5000);
  assert.equal(h.runs, 1);

  h.setHidden(false);
  assert.equal(h.runs, 2, '回前台应立刻补跑一次');
  assert.equal(h.armed, 1, '补跑后恢复原节奏');
  ctrl.stop();
  assert.equal(h.unsubscribed, 1);
  assert.equal(h.armed, 0);
});

test('启动时就已隐藏：不排计时器，直到回到前台才补跑', () => {
  const h = makeHarness(true);
  const ctrl = createVisibilityInterval(h.task, 5000, h.deps);
  ctrl.start();
  assert.equal(ctrl.isRunning(), false);
  assert.equal(h.runs, 0);

  h.setHidden(false);
  assert.equal(h.runs, 1);
  assert.equal(ctrl.isRunning(), true);
  ctrl.stop();
});

test('重复 start 不会排两次表；stop 幂等', () => {
  const h = makeHarness();
  const ctrl = createVisibilityInterval(h.task, 1000, h.deps);
  ctrl.start();
  ctrl.start();
  assert.equal(h.armed, 1);

  ctrl.stop();
  const clearedBefore = h.cleared;
  ctrl.stop();
  assert.equal(h.cleared, clearedBefore, '已停了就不该再清一次');
  assert.equal(h.unsubscribed, 1);
});