import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveViewportInset } from '../src/utils/mobileViewport.ts';

test('可视视口：软键盘弹出时高度收缩到可视高度', () => {
  assert.deepEqual(resolveViewportInset({ layoutHeight: 800, visualHeight: 480 }), {
    height: 480,
    top: 0,
  });
});

test('可视视口：可视区域下移时带上顶部偏移', () => {
  assert.deepEqual(
    resolveViewportInset({ layoutHeight: 800, visualHeight: 480, offsetTop: 120 }),
    { height: 480, top: 120 }
  );
});

test('可视视口：缺失或非法尺寸回退到布局视口', () => {
  assert.deepEqual(resolveViewportInset({ layoutHeight: 800 }), { height: 800, top: 0 });
  assert.deepEqual(
    resolveViewportInset({
      layoutHeight: 800,
      visualHeight: Number.NaN,
      offsetTop: Number.NaN,
    }),
    { height: 800, top: 0 }
  );
});

test('可视视口：偏移不会把可视区域推出窗口底部', () => {
  assert.deepEqual(
    resolveViewportInset({ layoutHeight: 800, visualHeight: 500, offsetTop: 480 }),
    { height: 500, top: 300 }
  );
});
