import { useEffect, useMemo, useState } from 'react';
import type { ApiConfig } from '../types/index.ts';
import { isLocalInferenceUrl } from '../utils/contextDiagnostics.ts';
import { resolveModelPricing } from '../utils/pricingCatalog.ts';
import type { ModelPricing } from '../utils/pricingCatalog.ts';
import { resolvePricingPhase } from '../utils/pricingClock.ts';
import type { PricingPhase } from '../utils/pricingClock.ts';

export interface PricingPhaseState {
  /** 命中的峰谷价目；本地推理或未收录的模型为 null */
  pricing: ModelPricing | null;
  phase: PricingPhase | null;
  /** 本轮判定所用的时刻，画「现在」指针时复用 */
  now: number;
}

/**
 * 顶栏与成本面板共用的峰谷状态。
 *
 * 每分钟跳一次（不做秒级：手机端每秒重渲染顶栏太费电），
 * 页面切到后台就停表，回前台立刻对齐一次。
 */
export function usePricingPhase(apiConfig: ApiConfig): PricingPhaseState {
  const pricing = useMemo(() => {
    if (isLocalInferenceUrl(apiConfig.baseUrl)) return null;
    return resolveModelPricing(apiConfig.model);
  }, [apiConfig.baseUrl, apiConfig.model]);

  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!pricing) return;
    let timer = 0;

    const stop = () => {
      if (timer) {
        window.clearInterval(timer);
        timer = 0;
      }
    };

    const start = () => {
      stop();
      setNow(Date.now());
      timer = window.setInterval(() => setNow(Date.now()), 60_000);
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') start();
      else stop();
    };

    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [pricing]);

  const phase = useMemo(() => (pricing ? resolvePricingPhase(now, pricing) : null), [pricing, now]);

  return { pricing, phase, now };
}
