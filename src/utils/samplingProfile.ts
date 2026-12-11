import type { ApiConfig } from '../types/index.ts';

/**
 * 采样参数的后端方言层。
 *
 * 同样的「重复惩罚」，各家 OpenAI 兼容接口用的字段名不一样，而且**认不出的字段会被静默忽略**
 * （不报错、不生效）——这是「设置里明明调了 1.1，模型还是在复读」的常见原因。
 *
 * 已核实（2026-12）：
 * - llama.cpp server：repeat_penalty / repeat_last_n / top_k / min_p / presence_penalty /
 *   frequency_penalty / dry_multiplier / dry_base / dry_allowed_length / dry_penalty_last_n
 * - LM Studio：repeat_penalty / top_k / min_p / presence_penalty（无 DRY、无 repeat_last_n）
 * - Ollama 的 /v1/chat/completions：只有 presence_penalty / frequency_penalty，
 *   不认 top_k、不认 repeat_penalty、不认 min_p（原生 /api/chat 才支持，但我们要兼容 OpenAI 协议）
 * - vLLM / TGI：repetition_penalty / top_k / min_p / presence_penalty / frequency_penalty
 * - 云端（OpenAI / DeepSeek / 中转）：只发标准字段，多发的字段可能直接 400
 */
export type SamplerBackend = 'llamacpp' | 'lmstudio' | 'ollama' | 'vllm' | 'generic';

export type AntiRepeatLevel = 'off' | 'mild' | 'strong';

interface BackendCaps {
  label: string;
  /** 重复惩罚字段名；undefined 表示这个后端在 OpenAI 协议下没有可用的重复惩罚 */
  repeatField?: 'repeat_penalty' | 'repetition_penalty';
  topK: boolean;
  minP: boolean;
  /** 是否支持 repeat_last_n（回看窗口） */
  repeatWindow: boolean;
  presenceFrequency: boolean;
  /** 是否支持 DRY 采样器（专门治「整句整段复读」） */
  dry: boolean;
}

export const BACKEND_CAPS: Record<SamplerBackend, BackendCaps> = {
  llamacpp: {
    label: 'llama.cpp',
    repeatField: 'repeat_penalty',
    topK: true,
    minP: true,
    repeatWindow: true,
    presenceFrequency: true,
    dry: true,
  },
  lmstudio: {
    label: 'LM Studio',
    repeatField: 'repeat_penalty',
    topK: true,
    minP: true,
    repeatWindow: false,
    presenceFrequency: true,
    dry: false,
  },
  ollama: {
    label: 'Ollama',
    topK: false,
    minP: false,
    repeatWindow: false,
    presenceFrequency: true,
    dry: false,
  },
  vllm: {
    label: 'vLLM / TGI',
    repeatField: 'repetition_penalty',
    topK: true,
    minP: true,
    repeatWindow: false,
    presenceFrequency: true,
    dry: false,
  },
  generic: {
    label: '云端 / 通用',
    topK: false,
    minP: false,
    repeatWindow: false,
    presenceFrequency: false,
    dry: false,
  },
};

/** 与 llmClient 里的 isLocalBaseUrl 同一套判定；这里独立实现，避免循环依赖 */
function isLocalish(baseUrl: string): boolean {
  const url = (baseUrl || '').trim().toLowerCase();
  if (!url) return false;
  if (
    /(^|\/\/)(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)(:|\/|$)/.test(url) ||
    /\/\/(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(url)
  ) {
    return true;
  }
  return false;
}

function portOf(baseUrl: string): number | null {
  const m = /^[a-z]+:\/\/[^/]*?:(\d+)/i.exec((baseUrl || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * 判定后端。云端一律 generic（只发标准字段）；
 * 本地/局域网按端口猜：11434 Ollama，1234 LM Studio，8080/8081/9931 llama.cpp，其余按 vLLM 处理。
 */
export function resolveSamplerBackend(
  apiConfig: Pick<ApiConfig, 'baseUrl' | 'samplerBackend'>
): SamplerBackend {
  const override = apiConfig.samplerBackend;
  if (override && override !== 'auto' && override in BACKEND_CAPS) {
    return override;
  }
  const base = (apiConfig.baseUrl || '').toLowerCase();
  if (!isLocalish(base)) return 'generic';

  const port = portOf(base);
  if (port === 11434 || base.includes('ollama')) return 'ollama';
  if (port === 1234) return 'lmstudio';
  if (port === 8080 || port === 8081 || port === 9931 || base.includes('llama')) return 'llamacpp';
  if (port === 8000 || port === 8001 || port === 5000) return 'vllm';
  // 局域网里跑推理服务，多半是 vLLM / TGI；它认 repetition_penalty
  return 'vllm';
}

/** 抗复读档位对应的具体数值；后端不支持的项会被 buildSamplingFields 过滤掉 */
const ANTI_REPEAT_TUNING: Record<
  AntiRepeatLevel,
  { penalty: number; window: number; presence: number; frequency: number; dry: number }
> = {
  off: { penalty: 1, window: 0, presence: 0, frequency: 0, dry: 0 },
  // 温和：压词级与小句重复，几乎不影响文风
  mild: { penalty: 1.08, window: 512, presence: 0.1, frequency: 0.1, dry: 0.5 },
  // 强：整句复读也能压住，代价是偶尔换词更生硬
  strong: { penalty: 1.16, window: 1024, presence: 0.25, frequency: 0.25, dry: 1 },
};

export function resolveAntiRepeatLevel(
  apiConfig: Pick<ApiConfig, 'antiRepeat'>
): AntiRepeatLevel {
  const level = apiConfig.antiRepeat;
  if (level === 'off' || level === 'mild' || level === 'strong') return level;
  return 'mild';
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * 生成要合并进请求体的采样字段。
 * 只对本地/局域网后端加方言字段；云端返回空对象（top_p 由调用方单独处理）。
 */
export function buildSamplingFields(
  apiConfig: ApiConfig
): Record<string, unknown> {
  const backend = resolveSamplerBackend(apiConfig);
  const caps = BACKEND_CAPS[backend];
  const fields: Record<string, unknown> = {};

  if (backend === 'generic') return fields;

  const level = resolveAntiRepeatLevel(apiConfig);
  const tuning = ANTI_REPEAT_TUNING[level];

  // 窗口：用户填了就用用户的，否则跟随档位
  const window =
    apiConfig.repeatWindow !== undefined && apiConfig.repeatWindow > 0
      ? Math.floor(apiConfig.repeatWindow)
      : tuning.window;

  if (caps.topK && apiConfig.topK !== undefined && apiConfig.topK > 0) {
    fields.top_k = Math.floor(apiConfig.topK);
  }
  // min_p 传 0 是「显式关闭」（Qwen3 官方就要求 0），所以这里不能按 >0 过滤
  if (caps.minP && apiConfig.minP !== undefined && apiConfig.minP >= 0) {
    fields.min_p = apiConfig.minP;
  }

  // 用户手工填的重复惩罚优先（比如从预设点进来的），否则用档位值。
  // 档位选「关」时一律不发，哪怕存档里还留着旧版的 repetitionPenalty。
  const manual = apiConfig.repetitionPenalty;
  const penalty =
    level === 'off'
      ? 0
      : Math.max(tuning.penalty, manual !== undefined && manual > 1 ? manual : 1);
  if (caps.repeatField && penalty > 1) {
    fields[caps.repeatField] = round2(penalty);
  }
  if (caps.repeatWindow && window > 0) {
    fields.repeat_last_n = window;
  }
  if (caps.presenceFrequency) {
    if (tuning.presence > 0) fields.presence_penalty = tuning.presence;
    if (tuning.frequency > 0) fields.frequency_penalty = tuning.frequency;
  }
  if (caps.dry && tuning.dry > 0) {
    // DRY：专门惩罚「连续重复的 token 序列」，比 repeat_penalty 更适合治整句复读
    fields.dry_multiplier = tuning.dry;
    fields.dry_base = 1.75;
    fields.dry_allowed_length = 2;
    if (window > 0) fields.dry_penalty_last_n = window;
  }

  return fields;
}

/** 给设置面板显示用：这个后端到底会发哪些字段 */
export function describeSamplingFields(apiConfig: ApiConfig): {
  backend: SamplerBackend;
  label: string;
  fields: string[];
  warning?: string;
} {
  const backend = resolveSamplerBackend(apiConfig);
  const caps = BACKEND_CAPS[backend];
  const fields = Object.keys(buildSamplingFields(apiConfig));
  const warning =
    backend === 'ollama'
      ? 'Ollama 的 /v1 接口只能用 presence/frequency 惩罚，top_k 与 repeat_penalty 不生效；想要更强的抑制，请在 Modelfile 里写 repeat_penalty 或把后端切到 llama.cpp 直连。'
      : backend === 'generic'
        ? '云端接口只发标准字段，抗复读设置不生效。'
        : undefined;
  return { backend, label: caps.label, fields, warning };
}
