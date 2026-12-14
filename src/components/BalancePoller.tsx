import React from 'react';
import { useBalancePolling } from '../hooks/useBalancePolling.ts';

/**
 * 余额轮询的挂载点：自己订阅 store，避免轮询逻辑把整棵 App 拖成全局重渲染。
 * 不渲染任何内容，只在应用存活期间按 5 分钟节奏刷新顶栏余额。
 *
 * `useBalancePolling` 只订阅 config + actions 两个稳定切片，这里再套一层
 * `React.memo`，App 因其它状态重渲染时也不会连带刷掉这个挂载点。
 */
export const BalancePoller: React.FC = React.memo(() => {
  useBalancePolling();
  return null;
});
