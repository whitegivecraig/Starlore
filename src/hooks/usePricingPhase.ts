import { useEffect, useState } from 'react';
import type { ApiConfig } from '../types/index.ts';
import { isLocalInferenceUrl } from '../utils/localInference.ts';
import type { ModelPricing } from '../utils/pricingCatalog.ts';
import type { PeakOffPeakChip, PricingPhase } from '../utils/pricingClock.ts';

export interface PricingPhaseState {
  /** 命中的峰谷价目；本地推理或未收录的模型为 null */
  pricing: ModelPricing | null;
  phase: PricingPhase | null;
  /** 顶栏峰谷徽章（未命中或平段为 null） */
  chip: PeakOffPeakChip | null;
  /** 本轮判定所用的时刻，画「现在」指针时复用 */
  now: number;
}

const EMPTY_PRICING_STATE: PricingPhaseState = { pricing: null, phase: null, chip: null, now: 0 };

/**
 * 顶栏与成本面板共用的峰谷状态。
 * 价目表与时钟计算改为按需异步加载，避免占首屏入口 JS 预算；
 * 每分钟跳一次（不做秒级），页面切后台即停表。
 */
export function usePricingPhase(apiConfig: ApiConfig): PricingPhaseState {
  const isLocal = isLocalInferenceUrl(apiConfig.baseUrl);
  const [state, setState] = useState<PricingPhaseState>(EMPTY_PRICING_STATE);

  useEffect(() => {
    if (isLocal) return;

    let cancelled = false;
    let timer = 0;
    let mod: {
      resolveModelPricing: typeof import('../utils/pricingCatalog.ts').resolveModelPricing;
      resolvePricingPhase: typeof import('../utils/pricingClock.ts').resolvePricingPhase;
      buildPeakOffPeakChip: typeof import('../utils/pricingClock.ts').buildPeakOffPeakChip;
    } | null = null;

    const tick = () => {
      if (cancelled || !mod) return;
      const pricing = mod.resolveModelPricing(apiConfig.model);
      if (!pricing) {
        setState(EMPTY_PRICING_STATE);
        return;
      }
      const now = Date.now();
      const phase = mod.resolvePricingPhase(now, pricing);
      setState({ pricing, phase, chip: mod.buildPeakOffPeakChip(pricing, phase), now });
    };

    const stop = () => {
      if (timer) {
        window.clearInterval(timer);
        timer = 0;
      }
    };

    const start = () => {
      stop();
      if (!mod) return;
      tick();
      if (!mod.resolveModelPricing(apiConfig.model)) return;
      timer = window.setInterval(tick, 60_000);
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') start();
      else stop();
    };

    void Promise.all([
      import('../utils/pricingCatalog.ts'),
      import('../utils/pricingClock.ts'),
    ]).then(([catalog, clock]) => {
      if (cancelled) return;
      mod = {
        resolveModelPricing: catalog.resolveModelPricing,
        resolvePricingPhase: clock.resolvePricingPhase,
        buildPeakOffPeakChip: clock.buildPeakOffPeakChip,
      };
      if (document.visibilityState === 'visible') start();
      else tick();
    });

    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isLocal, apiConfig.model]);

  return isLocal ? EMPTY_PRICING_STATE : state;
}
