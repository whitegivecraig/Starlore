import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BACK_PRIORITY_DRAWER,
  BACK_PRIORITY_MODAL,
  BACK_PRIORITY_SUBMENU,
  clearBackHandlers,
  handleAndroidBackPress,
  registerBackHandler,
} from '../src/utils/androidBackStack.ts';
import { haptic } from '../src/utils/haptics.ts';
import { normalizeBarColor, syncAndroidSystemBars } from '../src/utils/androidSystemBars.ts';

test('androidBackStack: 无浮层时返回 false（交还原生退出逻辑）', () => {
  clearBackHandlers();
  assert.equal(handleAndroidBackPress(), false);
});

test('androidBackStack: 同优先级按 LIFO 关闭', () => {
  clearBackHandlers();
  const closed: string[] = [];
  const offA = registerBackHandler(() => closed.push('a'), BACK_PRIORITY_MODAL);
  const offB = registerBackHandler(() => closed.push('b'), BACK_PRIORITY_MODAL);
  registerBackHandler(() => closed.push('c'), BACK_PRIORITY_MODAL);
  assert.equal(handleAndroidBackPress(), true);
  assert.deepEqual(closed, ['c']);
  offA(); // 注销尚未关闭的 a
  assert.equal(handleAndroidBackPress(), true);
  assert.deepEqual(closed, ['c', 'b']);
  offB(); // 重复注销安全
  assert.equal(handleAndroidBackPress(), false);
});

test('androidBackStack: 优先级 子菜单 → 顶层弹窗 → 抽屉', () => {
  clearBackHandlers();
  const closed: string[] = [];
  registerBackHandler(() => closed.push('submenu'), BACK_PRIORITY_SUBMENU);
  registerBackHandler(() => closed.push('modal-1'), BACK_PRIORITY_MODAL);
  registerBackHandler(() => closed.push('modal-2'), BACK_PRIORITY_MODAL);
  registerBackHandler(() => closed.push('drawer'), BACK_PRIORITY_DRAWER);
  while (handleAndroidBackPress()) {
    /* 依次消费 */
  }
  assert.deepEqual(closed, ['submenu', 'modal-2', 'modal-1', 'drawer']);
});

test('androidBackStack: 注销后不再被消费', () => {
  clearBackHandlers();
  let hits = 0;
  const off = registerBackHandler(() => { hits += 1; }, BACK_PRIORITY_DRAWER);
  off();
  off();
  assert.equal(handleAndroidBackPress(), false);
  assert.equal(hits, 0);
});

test('haptics: Android 桥优先，其次 navigator.vibrate，环境缺失时静默', () => {
  const g = globalThis as unknown as { window?: unknown; navigator?: unknown };
  const prevWindow = g.window;
  const prevNavigator = g.navigator;
  try {
    g.window = undefined;
    assert.doesNotThrow(() => haptic('light'));

    const calls: string[] = [];
    g.window = { StarloreAndroid: { haptic: (kind: string) => calls.push(kind) } };
    haptic('medium');
    haptic('success');
    assert.deepEqual(calls, ['medium', 'success']);

    const vib: unknown[] = [];
    g.window = {};
    Object.defineProperty(g, 'navigator', {
      configurable: true,
      value: { vibrate: (v: unknown) => { vib.push(v); return true; } },
    });
    haptic('light');
    assert.deepEqual(vib, [8]);
  } finally {
    g.window = prevWindow;
    Object.defineProperty(g, 'navigator', { configurable: true, value: prevNavigator });
  }
});

test('androidSystemBars: normalizeBarColor 规整 hex / rgb 并拒绝渐变', () => {
  assert.equal(normalizeBarColor('#abc'), '#AABBCC');
  assert.equal(normalizeBarColor(' #f5efe0 '), '#F5EFE0');
  assert.equal(normalizeBarColor('rgb(22, 25, 38)'), '#161926');
  assert.equal(normalizeBarColor('rgba(255,255,255,0.9)'), '#FFFFFF');
  assert.equal(normalizeBarColor('linear-gradient(135deg, #000, #fff)'), null);
  assert.equal(normalizeBarColor(''), null);
  assert.equal(normalizeBarColor(null), null);
});

test('androidSystemBars: 将当前皮肤令牌同步给原生，旧桥退回 setTheme', () => {
  const g = globalThis as unknown as {
    window?: Record<string, unknown>;
    document?: unknown;
    getComputedStyle?: unknown;
  };
  const prev = { window: g.window, document: g.document, getComputedStyle: g.getComputedStyle };
  try {
    Object.defineProperty(g, 'window', {
      configurable: true,
      value: {
        StarloreAndroid: {
          setSystemBarTheme: (...args: unknown[]) => { barCalls.push(args); },
          setTheme: (t: string) => { barCalls.push(['legacy', t]); },
        },
      },
    });
    Object.defineProperty(g, 'document', {
      configurable: true,
      value: { documentElement: { getAttribute: (name: string) => (name === 'data-theme' ? 'light' : null) } },
    });
    Object.defineProperty(g, 'getComputedStyle', {
      configurable: true,
      value: () => ({
        getPropertyValue: (name: string) =>
          ({ '--bg-raised': '#f5efe0', '--bg-app': '#f1efe9', '--bg-surface': '#faf9f5' })[name] ?? '',
      }),
    });
    const barCalls: unknown[][] = [];
    syncAndroidSystemBars();
    assert.deepEqual(barCalls, [[true, '#F5EFE0', '#F1EFE9']]);

    barCalls.length = 0;
    Object.defineProperty(g, 'window', {
      configurable: true,
      value: { StarloreAndroid: { setTheme: (t: string) => { barCalls.push(['legacy', t]); } } },
    });
    syncAndroidSystemBars();
    assert.deepEqual(barCalls, [['legacy', 'light']]);
  } finally {
    Object.defineProperty(g, 'window', { configurable: true, value: prev.window });
    Object.defineProperty(g, 'document', { configurable: true, value: prev.document });
    Object.defineProperty(g, 'getComputedStyle', { configurable: true, value: prev.getComputedStyle });
  }
});