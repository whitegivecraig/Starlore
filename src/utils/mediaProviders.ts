import type { LlmProtocol, VoiceProfile } from '../types/index.ts';
import { fetchAvailableModelsDetailed } from './llmModels.ts';
import { resolveProxiedRequest } from './llmClient.ts';
import { authHeaders, trimUrl } from './mediaHttp.ts';

/**
 * 生图 / 朗读 / 识别三家能力各自可以指向不同接口，这里维护厂商目录与轻量 MediaProviderAdapter 注册表：
 * 音色映射、请求构造、字段剥离重试规则、STT 预处理差异均收口到适配器，消除 mediaSpeech/mediaImage 硬编码。
 */
export type MediaKind = 'image' | 'tts' | 'stt';

export interface MediaVendor {
  id: string;
  label: string;
  baseUrl: string;
  hostPattern: RegExp;
  models: Record<MediaKind, string[]>;
  voices?: string[];
  voiceLabels?: Record<string, string>;
  ttsFormat?: string;
  notes?: Partial<Record<MediaKind, string>>;
}

export interface MediaStripRule {
  field: string;
  pattern: RegExp;
}

export interface MediaTtsRequestContext {
  baseUrl: string;
  apiKey: string;
  model: string;
  text: string;
  voiceId: string;
  speed: number;
  direction: string;
  vendor: MediaVendor | null;
}

export interface MediaTtsRequestSpec {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  /** openai 返回二进制音频；jsonl-stream 按行解析 base64 音频片段 */
  protocol?: 'openai' | 'jsonl-stream';
  stream?: boolean;
  requireApiKeyMessage?: string;
  stripRules?: readonly MediaStripRule[];
  describeError?: (status: number, detail: string, ctx: MediaTtsRequestContext) => string | null;
}

export interface MediaImageRequestContext {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  size: string;
  vendor: MediaVendor | null;
}

export interface MediaImageRequestSpec {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  stripRules?: readonly MediaStripRule[];
}

export interface MediaSttConfig {
  preferWav?: boolean;
  acceptedMimePattern?: RegExp;
  formFields?: Record<string, string>;
}

export interface MediaProviderAdapter {
  readonly id: string;
  readonly vendor?: MediaVendor;
  mapVoice?: (
    requested: string | undefined,
    gender: VoiceProfile['gender'] | undefined,
    vendor: MediaVendor | null
  ) => string;
  defaultTtsVoice?: string;
  supportsTtsSpeed?: boolean;
  buildTtsRequest?: (ctx: MediaTtsRequestContext) => MediaTtsRequestSpec;
  supportsImageResponseFormat?: boolean;
  buildImageRequest?: (ctx: MediaImageRequestContext) => MediaImageRequestSpec;
  stt?: MediaSttConfig;
  ttsStripRules?: readonly MediaStripRule[];
  imageStripRules?: readonly MediaStripRule[];
}

export const OPENAI_VOICES = [
  'alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer', 'coral', 'verse', 'ballad', 'ash', 'sage',
];

/** 火山 Seed TTS 3.0 系统音色（仅 3.0 voice_id 可用） */
export const VOLC_VOICES = [
  'multi_female_tuanzi_v3_uranus_bigtts',
  'multi_male_taocheng_v3_uranus_bigtts',
  'multi_male_m191_v3_uranus_bigtts',
  'multi_female_zhixingnv_v3_uranus_bigtts',
  'multi_female_xinlingjitang_v3_uranus_bigtts',
  'multi_female_wenrouxiaoya_v3_uranus_bigtts',
  'multi_female_wenroushunv_v3_uranus_bigtts',
  'multi_male_youyoujunzi_v3_uranus_bigtts',
  'multi_male_yangguangqingnian_v3_uranus_bigtts',
  'multi_male_jamie_v3_uranus_bigtts',
];

export const VOLC_VOICE_LABELS: Record<string, string> = {
  multi_female_tuanzi_v3_uranus_bigtts: '团子 3.0（女声，活泼）',
  multi_male_taocheng_v3_uranus_bigtts: '小天 3.0（男声，年轻）',
  multi_male_m191_v3_uranus_bigtts: '云舟 3.0（男声，沉稳）',
  multi_female_zhixingnv_v3_uranus_bigtts: '知性女声 3.0',
  multi_female_xinlingjitang_v3_uranus_bigtts: '心灵鸡汤 3.0（女声，温和）',
  multi_female_wenrouxiaoya_v3_uranus_bigtts: '温柔小雅 3.0',
  multi_female_wenroushunv_v3_uranus_bigtts: '温柔淑女 3.0',
  multi_male_youyoujunzi_v3_uranus_bigtts: '悠悠君子 3.0（男声，温润）',
  multi_male_yangguangqingnian_v3_uranus_bigtts: '阳光青年 3.0',
  multi_male_jamie_v3_uranus_bigtts: 'Jamie 3.0（英语·美音）',
};

export const MEDIA_VENDORS: MediaVendor[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    hostPattern: /(^|\.)openai\.com/i,
    models: {
      image: ['gpt-image-1', 'dall-e-3', 'gpt-image-1-mini'],
      tts: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'],
      stt: ['whisper-1', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe'],
    },
    voices: OPENAI_VOICES,
    ttsFormat: 'mp3',
    notes: {
      image: 'gpt-image-1 直接返回 b64，dall-e-3 只支持 1024×1024 / 1024×1792 / 1792×1024 三档，选竖构图会自动换算。',
      tts: '演绎提示只有 gpt-4o-mini-tts 这类支持 Instructions 的模型会照做；tts-1 只认音色与语速。',
      stt: 'whisper-1 最稳；gpt-4o-transcribe 更准但单价更高。',
    },
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    hostPattern: /(^|\.)(bigmodel\.cn|z\.ai)/i,
    models: {
      image: ['cogview-4', 'cogview-4-250304', 'cogview-3-flash', 'cogview-3-plus'],
      tts: ['glm-tts'],
      stt: ['glm-asr-2512'],
    },
    voices: ['tongtong', 'chuichui', 'xiaochen', 'jam', 'kazi', 'douji', 'luodo'],
    ttsFormat: 'wav',
    notes: {
      image: 'CogView 返回的是图片链接，会自动转存到本地；尺寸只认 1024×1024 / 768×1344 / 1344×768 这几档。',
      tts: '单次输入上限 1024 字（会自动按句分块）、没有语速参数；音色必须用 tongtong 这类中文音色，填 alloy 会报错。',
      stt: '识别接口只收 wav/mp3，浏览器录的 webm 会先在本地转成 wav 再上传。',
    },
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    hostPattern: /siliconflow\.(cn|com)/i,
    models: {
      image: [
        'Kwai-Kolors/Kolors',
        'black-forest-labs/FLUX.1-schnell',
        'stabilityai/stable-diffusion-3-5-large',
      ],
      tts: ['FunAudioLLM/CosyVoice2-0.5B'],
      stt: ['FunAudioLLM/SenseVoiceSmall'],
    },
    ttsFormat: 'mp3',
    notes: {
      image: 'Kolors 对中文提示词友好；FLUX 系更吃英文提示词，画面风格前缀写英文更稳。',
      tts: '音色名形如 FunAudioLLM/CosyVoice2-0.5B:alex，需要在「默认音色」里手填。',
      stt: 'SenseVoiceSmall 中文识别快且便宜，长录音也撑得住。',
    },
  },
  {
    id: 'volc',
    label: '火山引擎（Seed TTS）',
    baseUrl: typeof window !== 'undefined' ? `${window.location.origin}/volc-tts` : '/volc-tts',
    hostPattern: /(^|\.)volces\.com|\/volc-tts/i,
    models: { image: [], tts: ['doubao-seed-tts-3.0'], stt: [] },
    voices: VOLC_VOICES,
    voiceLabels: VOLC_VOICE_LABELS,
    ttsFormat: 'mp3',
    notes: {
      tts: '只认 3.0 音色（ID 里带 _v3_），2.0/1.0 会直接调不通。接口是独立的 JSONL 流协议：音色写在 URL 路径里、鉴权用 X-Api-Key，不认 speed 和 instructions，语速请用情感标签或换音色控制。官方域名不支持浏览器跨域，Base URL 需填反代地址。',
    },
  },
];

export const DEFAULT_TTS_STRIP_RULES: readonly MediaStripRule[] = [
  { field: 'response_format', pattern: /response_format/i },
  { field: 'instructions', pattern: /instructions/i },
  { field: 'speed', pattern: /speed/i },
];

export const DEFAULT_IMAGE_STRIP_RULES: readonly MediaStripRule[] = [
  { field: 'response_format', pattern: /response_format/i },
  { field: 'size', pattern: /(size|尺寸)/i },
];

const DEFAULT_STT_CONFIG: Required<MediaSttConfig> = {
  preferWav: false,
  acceptedMimePattern: /wav|mpeg|mp3|m4a|aac/i,
  formFields: { language: 'zh' },
};

/** 匹配 HTTP 400 参数不兼容错误时返回待剥离的字段名，否则返回 null */
export function findStripField(
  status: number,
  detail: string,
  payload: Record<string, unknown>,
  rules: readonly MediaStripRule[]
): string | null {
  if (status !== 400) return null;
  for (const rule of rules) {
    if (rule.pattern.test(detail) && rule.field in payload) return rule.field;
  }
  return null;
}

const DEFAULT_MEDIA_PROVIDER_ADAPTERS: readonly MediaProviderAdapter[] = [
  { id: 'openai', defaultTtsVoice: 'alloy', supportsTtsSpeed: true, supportsImageResponseFormat: true },
  {
    id: 'zhipu',
    mapVoice: (_req, gender) => (gender === 'male' ? 'xiaochen' : 'tongtong'),
    defaultTtsVoice: 'tongtong',
    supportsTtsSpeed: false,
    supportsImageResponseFormat: false,
    stt: { preferWav: true, acceptedMimePattern: /wav|mpeg|mp3|m4a|aac/i, formFields: { stream: 'false' } },
  },
  { id: 'siliconflow', defaultTtsVoice: 'alloy', supportsTtsSpeed: true, supportsImageResponseFormat: true },
  {
    id: 'volc',
    mapVoice: (_req, gender) => {
      if (gender === 'male') return 'multi_male_youyoujunzi_v3_uranus_bigtts';
      if (gender === 'female') return 'multi_female_wenrouxiaoya_v3_uranus_bigtts';
      return 'multi_female_tuanzi_v3_uranus_bigtts';
    },
    defaultTtsVoice: 'multi_female_tuanzi_v3_uranus_bigtts',
    supportsTtsSpeed: false,
    buildTtsRequest: (ctx) => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Api-Key': ctx.apiKey };
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        headers['X-Request-Id'] = crypto.randomUUID();
      }
      return {
        url: `${trimUrl(ctx.baseUrl)}/api/v3/text-to-speech/${encodeURIComponent(ctx.voiceId)}/streaming`,
        headers,
        body: { text: ctx.text, model_id: ctx.model || 'doubao-seed-tts-3.0' },
        protocol: 'jsonl-stream',
        stream: true,
        requireApiKeyMessage: '火山 Seed TTS 需要 API Key，请在设置里填写',
        describeError: (status, _detail, reqCtx) => {
          if (status === 401 || status === 403) {
            return `语音合成失败 (${status})：API Key 无效，或账号没开通 Seed TTS 3.0`;
          }
          if (status === 404) {
            return `语音合成失败 (404)：音色 ${reqCtx.voiceId} 不可用。只有 3.0 音色（ID 带 _v3_）能调，且要确认账号有权限`;
          }
          return null;
        },
      };
    },
  },
];

const adapterRegistry = new Map<string, MediaProviderAdapter>();
const customVendorRegistry = new Map<string, MediaVendor>();

export function resetMediaProviderAdaptersToDefaults(): void {
  adapterRegistry.clear();
  customVendorRegistry.clear();
  for (const adapter of DEFAULT_MEDIA_PROVIDER_ADAPTERS) adapterRegistry.set(adapter.id, adapter);
}
resetMediaProviderAdaptersToDefaults();

/** 注册（或覆盖）媒体供应商适配器；若附带 vendor 则一并参与地址识别；返回注销函数 */
export function registerMediaProviderAdapter(adapter: MediaProviderAdapter): () => void {
  adapterRegistry.set(adapter.id, adapter);
  if (adapter.vendor) customVendorRegistry.set(adapter.vendor.id, adapter.vendor);
  return () => {
    if (adapterRegistry.get(adapter.id) === adapter) {
      const builtin = DEFAULT_MEDIA_PROVIDER_ADAPTERS.find((a) => a.id === adapter.id);
      if (builtin) adapterRegistry.set(adapter.id, builtin);
      else adapterRegistry.delete(adapter.id);
    }
    if (adapter.vendor && customVendorRegistry.get(adapter.vendor.id) === adapter.vendor) {
      customVendorRegistry.delete(adapter.vendor.id);
    }
  };
}

export function unregisterMediaProviderAdapter(id: string): boolean {
  const removedVendor = customVendorRegistry.delete(id);
  return adapterRegistry.delete(id) || removedVendor;
}

export function getMediaProviderAdapter(
  vendorOrId: MediaVendor | string | null | undefined
): MediaProviderAdapter | undefined {
  const id = typeof vendorOrId === 'string' ? vendorOrId : vendorOrId?.id;
  return id ? adapterRegistry.get(id) : undefined;
}

export function listMediaProviderAdapters(): MediaProviderAdapter[] {
  return [...adapterRegistry.values()];
}

export function listMediaVendors(): MediaVendor[] {
  if (customVendorRegistry.size === 0) return [...MEDIA_VENDORS];
  const merged = new Map<string, MediaVendor>(MEDIA_VENDORS.map((v) => [v.id, v]));
  for (const [id, v] of customVendorRegistry) merged.set(id, v);
  return [...merged.values()];
}

/** 构造 TTS 请求描述（优先走供应商适配器，默认 OpenAI /audio/speech 协议） */
export function buildTtsRequestSpec(ctx: MediaTtsRequestContext): MediaTtsRequestSpec {
  const adapter = getMediaProviderAdapter(ctx.vendor);
  if (adapter?.buildTtsRequest) return adapter.buildTtsRequest(ctx);
  const payload: Record<string, unknown> = {
    model: ctx.model,
    input: ctx.text,
    voice: ctx.voiceId,
    response_format: ctx.vendor?.ttsFormat || 'mp3',
  };
  if (adapter?.supportsTtsSpeed !== false) payload.speed = Math.min(2, Math.max(0.5, ctx.speed));
  if (ctx.direction && /gpt-4o/i.test(ctx.model)) payload.instructions = ctx.direction.slice(0, 400);
  return {
    url: `${ctx.baseUrl}/audio/speech`,
    headers: authHeaders(ctx.apiKey, true),
    body: payload,
    protocol: 'openai',
    stripRules: adapter?.ttsStripRules ?? DEFAULT_TTS_STRIP_RULES,
  };
}

/** 构造生图请求描述（优先走供应商适配器，默认 OpenAI /images/generations 协议） */
export function buildImageRequestSpec(ctx: MediaImageRequestContext): MediaImageRequestSpec {
  const adapter = getMediaProviderAdapter(ctx.vendor);
  if (adapter?.buildImageRequest) return adapter.buildImageRequest(ctx);
  const payload: Record<string, unknown> = { model: ctx.model, prompt: ctx.prompt, n: 1, size: ctx.size };
  if (adapter?.supportsImageResponseFormat !== false) payload.response_format = 'b64_json';
  return {
    url: `${ctx.baseUrl}/images/generations`,
    headers: authHeaders(ctx.apiKey, true),
    body: payload,
    stripRules: adapter?.imageStripRules ?? DEFAULT_IMAGE_STRIP_RULES,
  };
}

/** 读取指定供应商的 STT 预处理与 FormData 扩展配置 */
export function getSttConfig(vendor: MediaVendor | null): Required<MediaSttConfig> {
  const cfg = getMediaProviderAdapter(vendor)?.stt;
  return {
    preferWav: cfg?.preferWav ?? DEFAULT_STT_CONFIG.preferWav,
    acceptedMimePattern: cfg?.acceptedMimePattern ?? DEFAULT_STT_CONFIG.acceptedMimePattern,
    formFields: cfg?.formFields ?? DEFAULT_STT_CONFIG.formFields,
  };
}

export function vendorById(id: string): MediaVendor | undefined {
  return customVendorRegistry.get(id) ?? MEDIA_VENDORS.find((v) => v.id === id);
}

/** 从 Base URL 反推厂商；认不出来就返回 null（当中转站/自定义处理） */
export function detectVendor(baseUrl: string): MediaVendor | null {
  const url = (baseUrl || '').trim();
  if (!url) return null;
  for (const v of customVendorRegistry.values()) {
    if (v.hostPattern.test(url)) return v;
  }
  return MEDIA_VENDORS.find((v) => v.hostPattern.test(url)) ?? null;
}

/** 自己的 Base URL 为空时跟随文本接口，所以两处都要看 */
export function effectiveVendor(ownBaseUrl: string, textBaseUrl: string): MediaVendor | null {
  const own = (ownBaseUrl || '').trim();
  return detectVendor(own || textBaseUrl);
}

export function modelsFor(vendor: MediaVendor | null, kind: MediaKind): string[] {
  return vendor ? vendor.models[kind] ?? [] : [];
}

export function defaultModelFor(vendor: MediaVendor | null, kind: MediaKind): string {
  return modelsFor(vendor, kind)[0] ?? '';
}

/** 按供应商适配器映射音色：认识的保留，不认识就走适配器映射或按性别兜底 */
export function mapVoiceForVendor(
  vendor: MediaVendor | null,
  requested: string | undefined,
  gender?: VoiceProfile['gender']
): string {
  const req = (requested || '').trim();
  const voices = vendor?.voices ?? [];
  const hit = req && voices.length > 0 ? voices.find((v) => v.toLowerCase() === req.toLowerCase()) : undefined;
  if (hit) return hit;

  const adapter = getMediaProviderAdapter(vendor);
  if (adapter?.mapVoice) {
    const mapped = adapter.mapVoice(req || undefined, gender, vendor);
    if (mapped) return mapped;
  }
  if (voices.length === 0) return req;
  if (gender === 'male') return 'onyx';
  if (gender === 'female') return 'nova';
  return voices[0];
}

const KIND_PATTERNS: Record<MediaKind, RegExp> = {
  image: /(image|dall|flux|kolors|cogview|seedream|imagen|stable|sdxl|sd3|wanx|hidream|janus)/i,
  tts: /(tts|speech|voice|cosyvoice|sambert|audio-preview|text-to-audio)/i,
  stt: /(whisper|transcri|asr|sensevoice|paraformer|speech-to-text)/i,
};

/** 拉接口 /models 再按能力筛选；复用 llmModels 与 resolveProxiedRequest */
export async function fetchVendorModels(opts: {
  baseUrl: string;
  apiKey: string;
  kind: MediaKind;
  signal?: AbortSignal;
  protocol?: LlmProtocol;
  proxyUrl?: string;
  proxyToken?: string;
  fetchFn?: typeof fetch;
}): Promise<{ models: string[]; total: number; filtered: boolean }> {
  let all: string[];
  try {
    const detail = await fetchAvailableModelsDetailed(opts.baseUrl, opts.apiKey, {
      protocol: opts.protocol,
      signal: opts.signal,
      fetchFn: opts.fetchFn,
      resolveRequest: (base, path, headers) =>
        resolveProxiedRequest(base, path, headers, opts.proxyUrl, opts.proxyToken),
    });
    all = detail.models;
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (/\(404\)/.test(message)) {
      throw new Error('这个接口没有 /models 列表（智谱、火山都是如此），已使用内置模型清单');
    }
    if (/\(401\)|\(403\)/.test(message)) {
      throw new Error('拉取失败：API Key 无效或没权限');
    }
    throw err;
  }
  const matched = all.filter((id) => KIND_PATTERNS[opts.kind].test(id));
  return { models: (matched.length > 0 ? matched : all).sort(), total: all.length, filtered: matched.length > 0 };
}
