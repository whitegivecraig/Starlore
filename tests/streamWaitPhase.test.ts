import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STREAM_WAIT_CONNECTING_SEC,
  STREAM_WAIT_SLOW_SEC,
  STREAM_WAIT_VERY_SLOW_SEC,
  resolveStreamWaitStatus,
} from '../src/utils/streamWaitPhase.ts';

test('等待阶段阈值常量符合约定', () => {
  assert.equal(STREAM_WAIT_CONNECTING_SEC, 2);
  assert.equal(STREAM_WAIT_SLOW_SEC, 8);
  assert.equal(STREAM_WAIT_VERY_SLOW_SEC, 20);
});

test('0~2 秒：连接阶段，不显示提示与直达入口', () => {
  const s0 = resolveStreamWaitStatus({ elapsedSec: 0, isLocalBaseUrl: true, firstTokenTimeoutSec: 120 });
  assert.equal(s0.phase, 'connecting');
  assert.equal(s0.label, '正在连接模型…');
  assert.equal(s0.hint, null);
  assert.equal(s0.showTimeoutLink, false);

  const s1 = resolveStreamWaitStatus({ elapsedSec: 1.9, isLocalBaseUrl: false, firstTokenTimeoutSec: 120 });
  assert.equal(s1.phase, 'connecting');
});

test('2~8 秒：普通等待阶段，显示已等秒数', () => {
  const s = resolveStreamWaitStatus({ elapsedSec: 5, isLocalBaseUrl: true, firstTokenTimeoutSec: 120 });
  assert.equal(s.phase, 'waiting');
  assert.equal(s.label, '模型正在处理…（已等 5 秒）');
  assert.equal(s.hint, null);
  assert.equal(s.showTimeoutLink, false);
});

test('思考字数优先展示：推理模型输出思考过程时带上字数', () => {
  const s = resolveStreamWaitStatus({
    elapsedSec: 5,
    thinkingChars: 321,
    isLocalBaseUrl: false,
    firstTokenTimeoutSec: 120,
  });
  assert.equal(s.phase, 'waiting');
  assert.match(s.label, /思考中…（已 321 字）/);
  assert.match(s.label, /已等 5 秒/);
});

test('8~20 秒：慢速阶段，本地与云端文案区分且尚不显示直达入口', () => {
  const local = resolveStreamWaitStatus({ elapsedSec: 8, isLocalBaseUrl: true, firstTokenTimeoutSec: 120 });
  assert.equal(local.phase, 'slow');
  assert.match(local.label, /本地模型首字较慢/);
  assert.match(local.label, /已等 8 秒/);
  assert.ok(local.hint && local.hint.includes('核显'));
  assert.equal(local.showTimeoutLink, false);

  const cloud = resolveStreamWaitStatus({ elapsedSec: 12, isLocalBaseUrl: false, firstTokenTimeoutSec: 120 });
  assert.equal(cloud.phase, 'slow');
  assert.match(cloud.label, /接口响应较慢/);
  assert.equal(cloud.hint !== null, true);
});

test('≥20 秒或达到首字上限一半：很慢阶段，出现可点直达入口', () => {
  const byTime = resolveStreamWaitStatus({ elapsedSec: 20, isLocalBaseUrl: true, firstTokenTimeoutSec: 120 });
  assert.equal(byTime.phase, 'verySlow');
  assert.equal(byTime.showTimeoutLink, true);
  assert.ok(byTime.hint && byTime.hint.includes('120 秒'));

  // 上限较短（30 秒）时，15 秒就进入很慢阶段
  const byHalfTimeout = resolveStreamWaitStatus({
    elapsedSec: 15,
    isLocalBaseUrl: false,
    firstTokenTimeoutSec: 30,
  });
  assert.equal(byHalfTimeout.phase, 'verySlow');
  assert.equal(byHalfTimeout.showTimeoutLink, true);
  assert.match(byHalfTimeout.label, /仍在等待接口响应/);
});

test('思考字数在很慢阶段依然保留', () => {
  const s = resolveStreamWaitStatus({
    elapsedSec: 25,
    thinkingChars: 800,
    isLocalBaseUrl: true,
    firstTokenTimeoutSec: 120,
  });
  assert.equal(s.phase, 'verySlow');
  assert.match(s.label, /思考中…（已 800 字）/);
  assert.match(s.label, /本地模型仍在思考/);
});

test('上限为 0 / 缺省表示不限：到 20 秒仍给出直达入口，文案说明当前不限', () => {
  const unlimited = resolveStreamWaitStatus({ elapsedSec: 25, isLocalBaseUrl: false, firstTokenTimeoutSec: 0 });
  assert.equal(unlimited.phase, 'verySlow');
  assert.equal(unlimited.showTimeoutLink, true);
  assert.ok(unlimited.hint && unlimited.hint.includes('不限'));

  const missing = resolveStreamWaitStatus({ elapsedSec: 25, isLocalBaseUrl: false });
  assert.equal(missing.phase, 'verySlow');
});

test('超过首字上限：提示即将自动停止并保持直达入口', () => {
  const s = resolveStreamWaitStatus({ elapsedSec: 121, isLocalBaseUrl: true, firstTokenTimeoutSec: 120 });
  assert.equal(s.phase, 'verySlow');
  assert.match(s.label, /超过当前首字上限 120 秒/);
  assert.equal(s.showTimeoutLink, true);
  assert.ok(s.hint && s.hint.includes('即将自动停止'));
});

test('脏输入（NaN / 负数 / 字符串）按 0 处理，不产出 NaN 文案', () => {
  const s = resolveStreamWaitStatus({
    elapsedSec: Number.NaN,
    thinkingChars: -5,
    isLocalBaseUrl: true,
    firstTokenTimeoutSec: Number.NaN,
  });
  assert.equal(s.phase, 'connecting');
  assert.equal(s.label.includes('NaN'), false);

  const neg = resolveStreamWaitStatus({
    elapsedSec: -30,
    thinkingChars: Number.POSITIVE_INFINITY,
    isLocalBaseUrl: false,
    firstTokenTimeoutSec: -1,
  });
  assert.equal(neg.phase, 'connecting');
  assert.equal(neg.label.includes('Infinity'), false);
});