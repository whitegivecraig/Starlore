import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BALANCE_POLL_INTERVAL_MS,
  shouldPollBalance,
} from '../src/hooks/useBalancePolling.ts';

test('balance polling: 间隔为 5 分钟', () => {
  assert.equal(BALANCE_POLL_INTERVAL_MS, 5 * 60 * 1000);
});

test('balance polling: 云端接口且填了 Key 才轮询', () => {
  assert.equal(
    shouldPollBalance({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-x' }),
    true
  );
  // 缺 Key / 缺 Base URL 都不值得查
  assert.equal(
    shouldPollBalance({ baseUrl: 'https://api.deepseek.com/v1', apiKey: '' }),
    false
  );
  assert.equal(shouldPollBalance({ baseUrl: '  ', apiKey: 'sk-x' }), false);
  // 本地推理服务没有账户余额概念，跳过
  assert.equal(
    shouldPollBalance({ baseUrl: 'http://localhost:17359/v1', apiKey: 'sk-x' }),
    false
  );
  assert.equal(
    shouldPollBalance({ baseUrl: 'http://127.0.0.1:8080', apiKey: 'sk-x' }),
    false
  );
  assert.equal(
    shouldPollBalance({ baseUrl: 'http://192.168.1.20:11434/v1', apiKey: 'sk-x' }),
    false
  );
});
