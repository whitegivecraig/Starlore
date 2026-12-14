import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldAutoOpenOnboarding } from '../src/utils/onboarding.ts';

test('onboardingGuard: 正常首启（未看过、无深链、无弹窗）自动弹出', () => {
  assert.equal(shouldAutoOpenOnboarding({ seen: false }), true);
  assert.equal(
    shouldAutoOpenOnboarding({ seen: false, hasDeepLink: false, hasOpenOverlay: false }),
    true
  );
});

test('onboardingGuard: 已看过教程不再自动弹出', () => {
  assert.equal(shouldAutoOpenOnboarding({ seen: true }), false);
  assert.equal(
    shouldAutoOpenOnboarding({ seen: true, hasDeepLink: false, hasOpenOverlay: false }),
    false
  );
});

test('onboardingGuard: 带联机邀请 / 同步深链时跳过本次弹出', () => {
  assert.equal(shouldAutoOpenOnboarding({ seen: false, hasDeepLink: true }), false);
  assert.equal(
    shouldAutoOpenOnboarding({ seen: false, hasDeepLink: true, hasOpenOverlay: false }),
    false
  );
});

test('onboardingGuard: 触发时已有顶层弹窗打开则跳过', () => {
  assert.equal(shouldAutoOpenOnboarding({ seen: false, hasOpenOverlay: true }), false);
  assert.equal(
    shouldAutoOpenOnboarding({ seen: false, hasDeepLink: false, hasOpenOverlay: true }),
    false
  );
});

test('onboardingGuard: 深链与已开弹窗同时存在仍跳过', () => {
  assert.equal(
    shouldAutoOpenOnboarding({ seen: false, hasDeepLink: true, hasOpenOverlay: true }),
    false
  );
});

test('onboardingGuard: 可选标记缺省按「无深链 / 无弹窗」处理', () => {
  assert.equal(
    shouldAutoOpenOnboarding({
      seen: false,
      hasDeepLink: undefined,
      hasOpenOverlay: undefined,
    }),
    true
  );
});
