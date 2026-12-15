import { useEffect } from 'react';
import { isLocalBaseUrl } from '../utils/llmClient.ts';
import { useAppActions, useAppConfig } from '../store/useAppStore.ts';
import type { ApiConfig } from '../types/index.ts';

/** 余额轮询间隔：5 分钟 */
export const BALANCE_POLL_INTERVAL_MS = 5 * 60 * 1000;

/**
 * 是否值得为该配置发起余额查询：
 * 需要填好 Base URL 与 Key，且不是本地推理服务（本地服务没有账户余额概念）。
 */
export function shouldPollBalance(apiConfig: ApiConfig): boolean {
  return (
    !!apiConfig.baseUrl.trim() &&
    !!apiConfig.apiKey.trim() &&
    !isLocalBaseUrl(apiConfig.baseUrl)
  );
}

/**
 * 余额自动轮询：进入应用即查一次，之后每 5 分钟查一次。
 *
 * 只对填好了 Base URL + Key 的云端接口生效；本地推理服务没有账户余额，直接跳过。
 * 后台标签页里 setInterval 会被浏览器节流，所以切回前台时立刻补查一次，
 * 保证顶栏余额不会长时间停在旧值。轮询失败保持静默（沿用上一次结果，不弹错误打扰）。
 */
export function useBalancePolling(): void {
  // 只订阅低频配置 + 稳定 actions：流式吐字更新 sessions 时这里不会重渲染、也不会重挂定时器
  const { apiConfig } = useAppConfig();
  const { setBalance } = useAppActions();

  useEffect(() => {
    let cancelled = false;
    let timer = 0;

    const poll = async () => {
      if (cancelled || !shouldPollBalance(apiConfig)) return;
      try {
        // 余额查询只在设置好云端接口后触发，动态加载避免把客户端代码塞进首屏主包
        const { fetchBalance } = await import('../utils/balanceClient.ts');
        const res = await fetchBalance({ apiConfig });
        if (!cancelled) setBalance(res);
      } catch {
        /* 轮询失败静默：保留上一次的余额展示 */
      }
    };

    const stop = () => {
      if (timer) {
        window.clearInterval(timer);
        timer = 0;
      }
    };

    const start = () => {
      stop();
      void poll();
      timer = window.setInterval(() => void poll(), BALANCE_POLL_INTERVAL_MS);
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') start();
      else stop();
    };

    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [apiConfig, setBalance]);
}
