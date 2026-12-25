import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LONG_PRESS_MOVE_PX,
  exceededPressMoveThreshold,
  shouldSuppressPressGesture,
} from '../src/utils/pressGesture.ts';

describe('pressGesture', () => {
  it('普通气泡区域不抑制长按/右键', () => {
    assert.equal(shouldSuppressPressGesture({ hasSelection: false, targetTag: 'p' }), false);
  });

  it('有文本选区时放行系统菜单', () => {
    assert.equal(shouldSuppressPressGesture({ hasSelection: true, targetTag: 'p' }), true);
  });

  it('多指触控时抑制长按', () => {
    assert.equal(shouldSuppressPressGesture({ hasSelection: false, multiTouch: true }), true);
  });

  it('可编辑区域抑制长按', () => {
    assert.equal(shouldSuppressPressGesture({ hasSelection: false, isEditable: true }), true);
  });

  it('input / textarea / a / img / iframe 抑制长按', () => {
    for (const tag of ['input', 'TEXTAREA', 'a', 'img', 'iframe', 'select']) {
      assert.equal(shouldSuppressPressGesture({ hasSelection: false, targetTag: tag }), true);
    }
  });

  it('移动未超阈值返回 false', () => {
    assert.equal(
      exceededPressMoveThreshold({ x: 10, y: 10 }, { x: 10 + LONG_PRESS_MOVE_PX, y: 10 }),
      false
    );
  });

  it('移动超过阈值返回 true', () => {
    assert.equal(exceededPressMoveThreshold({ x: 0, y: 0 }, { x: 6, y: 6 }), true);
  });

  it('支持自定义阈值', () => {
    assert.equal(exceededPressMoveThreshold({ x: 0, y: 0 }, { x: 3, y: 4 }, 4), true);
    assert.equal(exceededPressMoveThreshold({ x: 0, y: 0 }, { x: 3, y: 4 }, 5), false);
  });
});
