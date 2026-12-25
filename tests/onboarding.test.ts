import assert from 'node:assert/strict';
import test from 'node:test';
import { ONBOARDING_STEPS } from '../src/data/onboardingSteps.ts';
import {
  hasSeenOnboarding,
  markOnboardingSeen,
  ONBOARDING_STORAGE_KEY,
  replayOnboarding,
} from '../src/utils/onboarding.ts';

test('onboarding: 步骤结构完整、id 唯一且文案非空', () => {
  assert.ok(ONBOARDING_STEPS.length >= 5, '新手教程至少 5 步');
  const ids = new Set<string>();
  for (const step of ONBOARDING_STEPS) {
    assert.equal(typeof step.id, 'string');
    assert.ok(step.id.trim().length > 0);
    assert.ok(!ids.has(step.id), `步骤 id 重复：${step.id}`);
    ids.add(step.id);

    assert.ok(step.title.trim().length > 0, `${step.id} 缺标题`);
    assert.ok(step.body.length > 0, `${step.id} 缺正文`);
    for (const para of step.body) {
      assert.ok(para.trim().length > 0, `${step.id} 有空段落`);
    }
    assert.ok(['sparkles', 'plug', 'play', 'book', 'brain', 'package', 'wand'].includes(step.icon));

    for (const action of step.actions ?? []) {
      assert.ok(['settings', 'butler'].includes(action.kind));
      assert.ok(action.label.trim().length > 0);
      if (action.kind === 'settings') {
        assert.equal(typeof action.tab, 'string');
        assert.ok(action.tab!.trim().length > 0);
      }
    }
  }
});

test('onboarding: 教程以「打开 AI 管家」收尾，并把模型步骤指向接口配置', () => {
  const last = ONBOARDING_STEPS[ONBOARDING_STEPS.length - 1];
  assert.equal(last.id, 'butler');
  assert.ok(last.actions?.some((a) => a.kind === 'butler'));

  const modelStep = ONBOARDING_STEPS.find((s) => s.id === 'model');
  assert.ok(modelStep?.actions?.some((a) => a.kind === 'settings' && a.tab === 'api'));
});

test('onboarding: 「去配置模型」直达接口连接锚点并展开快速接入向导', () => {
  const modelStep = ONBOARDING_STEPS.find((s) => s.id === 'model');
  const action = modelStep?.actions?.find((a) => a.kind === 'settings');
  assert.equal(action?.tab, 'api');
  assert.equal(action?.anchor, 'api-connection');
  assert.equal(action?.openWizard, true);
});

test('onboarding: 导入步骤说明支持其它平台适配包', () => {
  const importStep = ONBOARDING_STEPS.find((s) => s.id === 'import');
  assert.ok(importStep, '应有 import 步骤');
  const text = importStep.body.join('\n');
  assert.ok(text.includes('SillyTavern'));
  assert.ok(!text.includes('就属于后者'), '旧文案「（我们导出的 … 就属于后者）」应被替换');
});

test('onboarding: 完成标记写入 localStorage，之后不再自动弹出', () => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  };
  try {
    assert.equal(hasSeenOnboarding(), false);
    markOnboardingSeen();
    assert.equal(store.get(ONBOARDING_STORAGE_KEY), 'done');
    assert.equal(hasSeenOnboarding(), true);
    // 幂等：重复标记不报错
    markOnboardingSeen();
    assert.equal(hasSeenOnboarding(), true);
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test('onboarding: Web Storage 不可用时安全降级', () => {
  const real = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
  };
  try {
    assert.equal(hasSeenOnboarding(), false);
    assert.doesNotThrow(() => markOnboardingSeen());
  } finally {
    if (real === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
    else (globalThis as { localStorage?: unknown }).localStorage = real;
  }
});

test('onboarding: Node 环境没有 window 时重放事件安全降级', () => {
  assert.doesNotThrow(() => replayOnboarding());
});
