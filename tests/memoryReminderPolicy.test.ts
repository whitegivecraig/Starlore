import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MEMORY_REMINDER_STORAGE_KEY,
  shouldShowMemoryReminder,
} from '../src/utils/memory/reminderPolicy.ts';

const base = {
  demoMode: false,
  messageCount: 18,
  contextWindow: 20,
  dismissed: false,
};

test('reminderPolicy：窗口 20 时阈值 18，达到即弹、差一条不弹', () => {
  assert.equal(MEMORY_REMINDER_STORAGE_KEY, 'starlore.memoryReminderDismissed');
  assert.equal(shouldShowMemoryReminder({ ...base, messageCount: 17 }), false);
  assert.equal(shouldShowMemoryReminder({ ...base, messageCount: 18 }), true);
});

test('reminderPolicy：缺省窗口按 20 计（阈值 18），大窗口跟随窗口收紧余量', () => {
  assert.equal(
    shouldShowMemoryReminder({ demoMode: false, messageCount: 17, dismissed: false }),
    false
  );
  assert.equal(
    shouldShowMemoryReminder({ demoMode: false, messageCount: 18, dismissed: false }),
    true
  );
  // 窗口 100：阈值 98；97 不弹、98 弹
  assert.equal(
    shouldShowMemoryReminder({ ...base, messageCount: 97, contextWindow: 100 }),
    false
  );
  assert.equal(
    shouldShowMemoryReminder({ ...base, messageCount: 98, contextWindow: 100 }),
    true
  );
  // 极小窗口也至少 16 条才提醒
  assert.equal(
    shouldShowMemoryReminder({ ...base, messageCount: 15, contextWindow: 8 }),
    false
  );
  assert.equal(
    shouldShowMemoryReminder({ ...base, messageCount: 16, contextWindow: 8 }),
    true
  );
});

test('reminderPolicy：演示模式一律不弹', () => {
  assert.equal(shouldShowMemoryReminder({ ...base, demoMode: true, messageCount: 999 }), false);
});

test('reminderPolicy：开了任一记忆开关都不再弹', () => {
  assert.equal(
    shouldShowMemoryReminder({ ...base, autoSummary: true, messageCount: 999 }),
    false,
    '开启完整引擎后不需要再劝'
  );
  assert.equal(
    shouldShowMemoryReminder({ ...base, autoFactGuard: true, messageCount: 999 }),
    false,
    '已开零费事实捕捉也算做过选择'
  );
  assert.equal(
    shouldShowMemoryReminder({
      ...base,
      autoSummary: true,
      autoFactGuard: true,
      messageCount: 999,
    }),
    false
  );
});

test('reminderPolicy：用户点过「不再提醒」就不再弹', () => {
  assert.equal(shouldShowMemoryReminder({ ...base, dismissed: true, messageCount: 999 }), false);
});
