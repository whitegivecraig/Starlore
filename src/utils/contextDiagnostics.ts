import type { ApiConfig } from '../types/index.ts';
import type { BuiltPromptResult } from './promptBuilder.ts';
import { resolveModelPricing } from './pricingCatalog.ts';
import type { PricingCurrency, TokenPrice } from './pricingCatalog.ts';
import { resolvePricingPhase } from './pricingClock.ts';
import { isLocalInferenceUrl } from './localInference.ts';

export { isLocalInferenceUrl };

/** 命中峰谷价目后的分时估算，未收录错峰价的模型不会有这一段 */
export interface ContextPeakOffPeak {
  label: string;
  currency: PricingCurrency;
  /** 当前所处时段 */
  phase: 'peak' | 'offpeak';
  /** 当前时段标签，如「谷时 5 折」 */
  phaseLabel: string;
  /** 按当前时段计价的单轮费用 */
  currentRound: number;
  /** 同一轮若按峰值计价 */
  peakRound: number;
  /** 同一轮若按谷时计价 */
  offPeakRound: number;
  /** 相比峰时省下的钱（峰时计费时为 0） */
  savedRound: number;
  /** 下一次切换的时刻 */
  nextChangeAt: number;
  updatedAt: string;
}

export interface ContextCostEstimate {
  isLocal: boolean;
  tierLabel: string;
  inputTokens: number;
  outputTokensEst: number;
  /** 单次输入估算费用（USD） */
  inputUsd: number;
  /** 单轮含输出估算总费用（USD） */
  roundUsd: number;
  /** 按 100 轮长对话估算总费用（USD） */
  hundredRoundsUsd: number;
  /** 峰谷价目命中时才有：谷时/峰时双价与当前时段 */
  peakOffPeak?: ContextPeakOffPeak;
}

export interface ContextDiagnostic {
  id: string;
  severity: 'warn' | 'tip' | 'good';
  title: string;
  detail: string;
  actionLabel?: string;
  settingsTab?: 'api' | 'worldbooks' | 'memory';
  /**
   * 一键修复载荷：命中后由透视面板直接写入接口配置（无需跳设置页）。
   * 例：本地小上下文模型收紧到 contextWindow 14 轮 + maxTokens 320。
   */
  applyContextWindow?: { contextWindow: number; maxTokens: number };
}

interface PriceTier {
  label: string;
  /** USD per 1M input tokens */
  inPerM: number;
  /** USD per 1M output tokens */
  outPerM: number;
}

function inferPriceTier(modelName: string): PriceTier {
  const m = modelName.toLowerCase();
  if (/(opus|claude-3-opus|claude-4-opus)/.test(m)) {
    return { label: '旗舰高价档（参考 $15/$75 / 1M）', inPerM: 15, outPerM: 75 };
  }
  if (/(sonnet|claude-3\.5|claude-3\.7|claude-4)/.test(m)) {
    return { label: '中高端推理档（参考 $3/$15 / 1M）', inPerM: 3, outPerM: 15 };
  }
  if (/(gpt-4o-mini|flash|haiku|deepseek-chat|deepseek-v3|qwen-plus|glm-4-flash)/.test(m)) {
    return { label: '高性价比主力档（参考 $0.25/$1 / 1M）', inPerM: 0.25, outPerM: 1 };
  }
  if (/(gpt-4|gpt-5|gemini-pro|gemini-2\.5-pro|deepseek-reasoner|r1)/.test(m)) {
    return { label: '主力旗舰档（参考 $2/$8 / 1M）', inPerM: 2, outPerM: 8 };
  }
  return { label: '通用云端估算档（参考 $1/$4 / 1M）', inPerM: 1, outPerM: 4 };
}

export function estimateContextCost(params: {
  inputTokens: number;
  apiConfig: ApiConfig;
  outputTokensEst?: number;
  /** 判定峰谷用的时刻，默认取当前时间；单测里显式传入才能稳定 */
  now?: number;
}): ContextCostEstimate {
  const inputTokens = Math.max(0, Math.round(params.inputTokens));
  const outputTokensEst = Math.max(100, Math.round(params.outputTokensEst ?? 450));
  const isLocal = isLocalInferenceUrl(params.apiConfig.baseUrl);
  if (isLocal) {
    return {
      isLocal: true,
      tierLabel: '本地推理（LM Studio / Ollama 等）',
      inputTokens,
      outputTokensEst,
      inputUsd: 0,
      roundUsd: 0,
      hundredRoundsUsd: 0,
    };
  }

  // 收录了错峰价目的模型：按「当前时段」计价，同时把峰时/谷时两种口径一并给出去
  const pricing = resolveModelPricing(params.apiConfig.model || '');
  if (pricing?.offPeak) {
    const phase = resolvePricingPhase(params.now ?? Date.now(), pricing);
    const peakRound = roundTokenCost(pricing.peak, inputTokens, outputTokensEst);
    const offPeakRound = roundTokenCost(pricing.offPeak, inputTokens, outputTokensEst);
    const inOffPeak = phase.phase === 'offpeak';
    const currentRound = inOffPeak ? offPeakRound : peakRound;
    return {
      isLocal: false,
      tierLabel: `${pricing.label} · ${phase.label}`,
      inputTokens,
      outputTokensEst,
      inputUsd: (inputTokens / 1_000_000) * (inOffPeak ? pricing.offPeak.inPerM : pricing.peak.inPerM),
      roundUsd: currentRound,
      hundredRoundsUsd: currentRound * 100,
      peakOffPeak: {
        label: pricing.label,
        currency: pricing.currency,
        phase: phase.phase,
        phaseLabel: phase.label,
        currentRound,
        peakRound,
        offPeakRound,
        savedRound: peakRound - currentRound,
        nextChangeAt: phase.nextChangeAt,
        updatedAt: pricing.updatedAt,
      },
    };
  }

  const tier = inferPriceTier(params.apiConfig.model || '');
  const inputUsd = (inputTokens / 1_000_000) * tier.inPerM;
  const outputUsd = (outputTokensEst / 1_000_000) * tier.outPerM;
  const roundUsd = inputUsd + outputUsd;

  return {
    isLocal: false,
    tierLabel: tier.label,
    inputTokens,
    outputTokensEst,
    inputUsd,
    roundUsd,
    hundredRoundsUsd: roundUsd * 100,
  };
}

/** 一轮的输入 + 输出费用 */
function roundTokenCost(price: TokenPrice, inputTokens: number, outputTokens: number): number {
  return (
    (inputTokens / 1_000_000) * price.inPerM + (outputTokens / 1_000_000) * price.outPerM
  );
}

export function diagnoseContextCost(params: {
  preview: BuiltPromptResult;
  apiConfig: ApiConfig;
  totalMessages: number;
  worldbookTotalChars?: number;
}): ContextDiagnostic[] {
  const { preview, apiConfig, totalMessages, worldbookTotalChars = 0 } = params;
  const { breakdown } = preview;
  const diagnostics: ContextDiagnostic[] = [];
  const totalTokens = Math.max(1, breakdown.total.tokens);

  if (isLocalInferenceUrl(apiConfig.baseUrl)) {
    diagnostics.push({
      id: 'local-free',
      severity: 'good',
      title: '本地推理直连中（¥0 接口费）',
      detail: '当前仅消耗本地算力；如果开启大世界书导致首字变慢，仍建议压缩冗余设定以提速。',
    });
  }
  // 本地小上下文模型（如 8K）在大提示词下 prefill 极慢甚至卡死：提前预警，
  // 并给出一键收紧（14 轮历史 + 320 token 输出），避免 LM Studio 卡在 PROCESSINGPROMPT。
  if (isLocalInferenceUrl(apiConfig.baseUrl) && totalTokens > 6500) {
    diagnostics.push({
      id: 'local-prefill-8k',
      severity: 'warn',
      title: '本地 8K 上下文可能触发 prefill 卡死',
      detail:
        '当前单轮约 ' +
        totalTokens +
        ' token，本地 8K 上下文可能触发 prefill 卡死。可一键收紧为「最近 14 轮 + 单轮输出 320 token」，立即生效；也可在设置中改用 12K+ 上下文的模型。',
      actionLabel: '一键收紧本地窗口',
      applyContextWindow: { contextWindow: 14, maxTokens: 320 },
    });
  }

  // 1. 世界书占比过高 / 巨型卡 / 预算裁剪
  const wbSection = breakdown.sections.find((s) => s.key === 'worldbook');
  const wbShare = wbSection ? wbSection.tokens / totalTokens : 0;
  if (
    worldbookTotalChars >= 50_000 ||
    breakdown.worldbook.droppedTitles.length > 0 ||
    wbShare > 0.35
  ) {
    diagnostics.push({
      id: 'wb-heavy',
      severity: 'warn',
      title:
        worldbookTotalChars >= 50_000
          ? `绑定世界书体积较大（${(worldbookTotalChars / 10_000).toFixed(1)} 万字）`
          : breakdown.worldbook.droppedTitles.length > 0
            ? `有 ${breakdown.worldbook.droppedTitles.length} 条世界书因超预算被裁掉`
            : `世界书占本轮上下文 ${Math.round(wbShare * 100)}%`,
      detail:
        '建议在「世界书」使用「0 Token 瘦身另存」或「AI 分批提炼另存」精简常驻设定，既防遗漏又能大幅省流。',
      actionLabel: '去世界书瘦身',
      settingsTab: 'worldbooks',
    });
  }

  // 2. 长对话未绑定旁路模型
  if (totalMessages >= 30 && !apiConfig.sidecar?.enabled) {
    diagnostics.push({
      id: 'sidecar-missing',
      severity: 'tip',
      title: `长剧情已达 ${totalMessages} 条，尚未绑定旁路小模型`,
      detail:
        '把长期摘要、角色档案微调与世界书提炼交给低价/免费旁路模型，可为主模型省下约 40%~70% 后台杂费。',
      actionLabel: '去配置旁路模型',
      settingsTab: 'api',
    });
  }

  // 3. 历史已裁掉但未开启自动总结或 RAG
  if (breakdown.history.omitted > 0 && !breakdown.rag.configured) {
    diagnostics.push({
      id: 'rag-off',
      severity: 'warn',
      title: `已裁剪 ${breakdown.history.omitted} 条早期对话，且未开启 RAG 召回`,
      detail: '开启纯前端 BM25 历史召回后，模型能在不增加全量历史成本的前提下捞回关键旧剧情。',
      actionLabel: '去开启 RAG',
      settingsTab: 'memory',
    });
  }

  // 4. 单轮上下文偏大
  if (totalTokens > 12_000) {
    diagnostics.push({
      id: 'context-large',
      severity: 'tip',
      title: `单轮输入约 ${totalTokens} token，百轮长线成本偏高`,
      detail:
        apiConfig.autoSummary
          ? '可在「接口与模型」适当调低上下文字符/Token 上限或最近历史轮数，依赖「自动总结 + RAG」接力。'
          : '建议开启「长剧情自动总结」并适当收紧上下文上限，用摘要替代超长原文窗口。',
      actionLabel: apiConfig.autoSummary ? '调上限参数' : '去开启自动总结',
      settingsTab: apiConfig.autoSummary ? 'api' : 'memory',
    });
  }

  if (diagnostics.length === 0) {
    diagnostics.push({
      id: 'healthy',
      severity: 'good',
      title: '上下文配比健康',
      detail: `当前单轮约 ${totalTokens} token，世界书与历史分配均衡，没有明显浪费项。`,
    });
  }

  return diagnostics;
}
