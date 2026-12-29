import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EDGE_SWIPE_HORIZONTAL_RATIO,
  EDGE_SWIPE_MIN_DISTANCE_PX,
  EDGE_SWIPE_ZONE_PX,
  FULL_SWIPE_HORIZONTAL_RATIO,
  FULL_SWIPE_MIN_DISTANCE_PX,
  isHorizontalEdgeSwipe,
  resolveEdgeSwipeOrigin,
  shouldIgnoreEdgeSwipe,
  shouldTriggerEdgeSwipe,
  shouldTriggerFullSwipe,
} from '../src/utils/edgeSwipe.ts';

describe('edgeSwipe 阈值判定', () => {
  it('默认常量符合约定：24px 边缘区 / 56px 位移 / 1.5 倍横向优先', () => {
    assert.equal(EDGE_SWIPE_ZONE_PX, 24);
    assert.equal(EDGE_SWIPE_MIN_DISTANCE_PX, 56);
    assert.equal(EDGE_SWIPE_HORIZONTAL_RATIO, 1.5);
  });

  it('边缘起手判定：左缘 24px 内 / 右缘 24px 内 / 中间不命中', () => {
    assert.equal(resolveEdgeSwipeOrigin(0, 390), 'left');
    assert.equal(resolveEdgeSwipeOrigin(24, 390), 'left');
    assert.equal(resolveEdgeSwipeOrigin(25, 390), null);
    assert.equal(resolveEdgeSwipeOrigin(195, 390), null);
    assert.equal(resolveEdgeSwipeOrigin(366, 390), 'right');
    assert.equal(resolveEdgeSwipeOrigin(390, 390), 'right');
    assert.equal(resolveEdgeSwipeOrigin(365, 390), null);
  });

  it('边缘起手判定：非法 / 越界坐标一律不命中', () => {
    assert.equal(resolveEdgeSwipeOrigin(-1, 390), null);
    assert.equal(resolveEdgeSwipeOrigin(391, 390), null);
    assert.equal(resolveEdgeSwipeOrigin(Number.NaN, 390), null);
    assert.equal(resolveEdgeSwipeOrigin(10, 0), null);
    assert.equal(resolveEdgeSwipeOrigin(10, Number.NaN), null);
  });

  it('横向意图：|dx| > 1.5 * |dy| 且 |dx| > 56', () => {
    assert.equal(isHorizontalEdgeSwipe(57, 0), true);
    assert.equal(isHorizontalEdgeSwipe(-57, 10), true);
    // 位移不足 56px 不触发（严格大于）
    assert.equal(isHorizontalEdgeSwipe(56, 0), false);
    assert.equal(isHorizontalEdgeSwipe(55, 0), false);
    // 横向刚好等于 1.5 倍纵向也不触发（严格大于）
    assert.equal(isHorizontalEdgeSwipe(60, 40), false);
    assert.equal(isHorizontalEdgeSwipe(60, 39), true);
    // 纵向偏多视为阅读滚动
    assert.equal(isHorizontalEdgeSwipe(60, 60), false);
    assert.equal(isHorizontalEdgeSwipe(80, 100), false);
  });

  it('方向匹配：左缘向右滑 / 右缘向左滑才触发', () => {
    assert.equal(shouldTriggerEdgeSwipe({ origin: 'left', dx: 80, dy: 10 }), 'left');
    assert.equal(shouldTriggerEdgeSwipe({ origin: 'right', dx: -80, dy: 10 }), 'right');
    // 方向相反不触发
    assert.equal(shouldTriggerEdgeSwipe({ origin: 'left', dx: -80, dy: 10 }), null);
    assert.equal(shouldTriggerEdgeSwipe({ origin: 'right', dx: 80, dy: 10 }), null);
    // 非边缘起手不触发
    assert.equal(shouldTriggerEdgeSwipe({ origin: null, dx: 120, dy: 0 }), null);
    // 纵向偏多不触发
    assert.equal(shouldTriggerEdgeSwipe({ origin: 'left', dx: 70, dy: 50 }), null);
  });

  it('支持自定义阈值覆盖默认值', () => {
    assert.equal(
      shouldTriggerEdgeSwipe({ origin: 'left', dx: 40, dy: 0, minDistancePx: 32 }),
      'left'
    );
    assert.equal(
      shouldTriggerEdgeSwipe({ origin: 'left', dx: 70, dy: 30, horizontalRatio: 3 }),
      null
    );
  });

  it('输入法 / 沙盒 iframe / 横向滚动区 / 多指触控时忽略手势', () => {
    assert.equal(shouldIgnoreEdgeSwipe({}), false);
    assert.equal(shouldIgnoreEdgeSwipe({ editable: true }), true);
    assert.equal(shouldIgnoreEdgeSwipe({ sandboxFrame: true }), true);
    assert.equal(shouldIgnoreEdgeSwipe({ horizontalScroller: true }), true);
    assert.equal(shouldIgnoreEdgeSwipe({ multiTouch: true }), true);
  });

  it('全屏任意位置左右滑：屏幕中间右滑开左侧存档、左滑开右侧档案，防斜滑误触', () => {
    assert.equal(FULL_SWIPE_MIN_DISTANCE_PX, 72);
    assert.equal(FULL_SWIPE_HORIZONTAL_RATIO, 2.0);
    assert.equal(shouldTriggerFullSwipe(80, 10), 'left');
    assert.equal(shouldTriggerFullSwipe(-80, -10), 'right');
    assert.equal(shouldTriggerFullSwipe(72, 0), null);
    assert.equal(shouldTriggerFullSwipe(80, 45), null);
    assert.equal(shouldTriggerFullSwipe(60, 120), null);
  });
});