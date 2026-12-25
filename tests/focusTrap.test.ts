import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isFocusable, nextFocusIndex } from '../src/utils/focusTrap.ts';

describe('focusTrap', () => {
  it('空列表返回 -1', () => {
    assert.equal(nextFocusIndex(0, 0, false), -1);
    assert.equal(nextFocusIndex(0, 0, true), -1);
  });

  it('Tab 向后循环', () => {
    assert.equal(nextFocusIndex(0, 3, false), 1);
    assert.equal(nextFocusIndex(1, 3, false), 2);
    assert.equal(nextFocusIndex(2, 3, false), 0);
  });

  it('Shift+Tab 向前循环', () => {
    assert.equal(nextFocusIndex(0, 3, true), 2);
    assert.equal(nextFocusIndex(2, 3, true), 1);
    assert.equal(nextFocusIndex(1, 3, true), 0);
  });

  it('当前焦点在列表外时落到首项或末项', () => {
    assert.equal(nextFocusIndex(-1, 3, false), 0);
    assert.equal(nextFocusIndex(-1, 3, true), 2);
    assert.equal(nextFocusIndex(5, 3, false), 0);
    assert.equal(nextFocusIndex(5, 3, true), 2);
  });

  it('isFocusable 过滤禁用、aria-hidden、负 tabindex 元素', () => {
    assert.equal(isFocusable({ disabled: false, tabIndex: 0 }), true);
    assert.equal(isFocusable({ disabled: true, tabIndex: 0 }), false);
    assert.equal(isFocusable({ tabIndex: -1 }), false);
    assert.equal(isFocusable({ getAttribute: (k) => (k === 'aria-hidden' ? 'true' : null) }), false);
  });
});
