import type { LlmProtocol, VoiceProfile } from '../types/index.ts';
import { fetchAvailableModelsDetailed } from './llmModels.ts';
import { resolveProxiedRequest } from './llmClient.ts';

/**
 * 生图 / 朗读 / 识别三家能力各自可以指向不同接口，但用户脑子里想的是「供应商」。
 * 这里维护一份厂商目录：选中厂商 → 自动填 Base URL + 给出该厂商真实的模型清单，
 * 模型变成下拉框，不用再靠记忆背模型名。中转站之类的未知地址仍可拉 /models 兜底。
 */

export type MediaKind = 'image' | 'tts' | 'stt';

export interface MediaVendor {
  id: string;
  label: string;
  /** 选中后写进配置的 Base URL（OpenAI 兼容前缀） */
  baseUrl: string;
  /** 用来从 Base URL 反推是哪家 */
  hostPattern: RegExp;
  models: Record<MediaKind, string[]>;
  /** 该厂商 TTS 认的音色名；空表示没整理，交给用户手填 */
  voices?: string[];
  /** voice_id → 看得懂的名字（火山这种 ID 太长，下拉里得带中文名） */
  voiceLabels?: Record<string, string>;
  /** 该厂商 TTS 默认返回格式，不填按 mp3 */
  ttsFormat?: string;
  /** 按能力给的一行提示：生图 / 朗读 / 识别各说各的，别串台 */
  notes?: Partial<Record<MediaKind, string>>;
}

export const OPENAI_VOICES = [
  'alloy',
  'echo',
  'fable',
  'onyx',
  'nova',
  'shimmer',
  'coral',
  'verse',
  'ballad',
  'ash',
  'sage',
];

/** 火山 Seed TTS 3.0 的系统音色（只有 3.0 的 voice_id 能用，2.0 的会直接调不通） */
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
  'multi_female_tuanzi_v3_uranus_bigtts': '团子 3.0（女声，活泼）',
  'multi_male_taocheng_v3_uranus_bigtts': '小天 3.0（男声，年轻）',
  'multi_male_m191_v3_uranus_bigtts': '云舟 3.0（男声，沉稳）',
  'multi_female_zhixingnv_v3_uranus_bigtts': '知性女声 3.0',
  'multi_female_xinlingjitang_v3_uranus_bigtts': '心灵鸡汤 3.0（女声，温和）',
  'multi_female_wenrouxiaoya_v3_uranus_bigtts': '温柔小雅 3.0',
  'multi_female_wenroushunv_v3_uranus_bigtts': '温柔淑女 3.0',
  'multi_male_youyoujunzi_v3_uranus_bigtts': '悠悠君子 3.0（男声，温润）',
  'multi_male_yangguangqingnian_v3_uranus_bigtts': '阳光青年 3.0',
  'multi_male_jamie_v3_uranus_bigtts': 'Jamie 3.0（英语·美音）',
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
    // 智谱系统音色：彤彤 / 锤锤 / 小陈 + 四个动物圈音色
    voices: ['tongtong', 'chuichui', 'xiaochen', 'jam', 'kazi', 'douji', 'luodo'],
    // 智谱 /audio/speech 只接受 wav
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
    // 官方域名 voice.cn-beijing.volces.com 的预检不放行 X-Api-Key，浏览器直连必被拦；
    // 默认走本站反代（同源，Key 仍由前端传，反代只负责转发与补 CORS）。
    baseUrl:
      typeof window !== 'undefined' ? `${window.location.origin}/volc-tts` : '/volc-tts',
    hostPattern: /(^|\.)volces\.com|\/volc-tts/i,
    models: {
      image: [],
      tts: ['doubao-seed-tts-3.0'],
      stt: [],
    },
    voices: VOLC_VOICES,
    voiceLabels: VOLC_VOICE_LABELS,
    ttsFormat: 'mp3',
    notes: {
      tts: '只认 3.0 音色（ID 里带 _v3_），2.0/1.0 会直接调不通。接口是独立的 JSONL 流协议：音色写在 URL 路径里、鉴权用 X-Api-Key，不认 speed 和 instructions，语速请用情感标签或换音色控制。官方域名不支持浏览器跨域，Base URL 需填反代地址。',
    },
  },
];

export function vendorById(id: string): MediaVendor | undefined {
  return MEDIA_VENDORS.find((v) => v.id === id);
}

/** 从 Base URL 反推厂商；认不出来就返回 null（当中转站/自定义处理） */
export function detectVendor(baseUrl: string): MediaVendor | null {
  const url = (baseUrl || '').trim();
  if (!url) return null;
  return MEDIA_VENDORS.find((v) => v.hostPattern.test(url)) ?? null;
}

/** 自己的 Base URL 为空时跟随文本接口，所以两处都要看 */
export function effectiveVendor(ownBaseUrl: string, textBaseUrl: string): MediaVendor | null {
  const own = (ownBaseUrl || '').trim();
  if (own) return detectVendor(own);
  return detectVendor(textBaseUrl);
}

export function modelsFor(vendor: MediaVendor | null, kind: MediaKind): string[] {
  if (!vendor) return [];
  return vendor.models[kind] ?? [];
}

export function defaultModelFor(vendor: MediaVendor | null, kind: MediaKind): string {
  return modelsFor(vendor, kind)[0] ?? '';
}

/**
 * 角色卡推断出来的音色是 OpenAI 那一套（nova/onyx…），换到智谱会让接口直接 400。
 * 这里按厂商把音色翻译过去：认识的保留，不认识就按性别挑一个该厂商的默认音色。
 */
export function mapVoiceForVendor(
  vendor: MediaVendor | null,
  requested: string | undefined,
  gender?: VoiceProfile['gender']
): string {
  const req = (requested || '').trim();
  const voices = vendor?.voices ?? [];
  if (voices.length === 0) return req;

  const hit = req ? voices.find((v) => v.toLowerCase() === req.toLowerCase()) : undefined;
  if (hit) return hit;

  if (vendor?.id === 'zhipu') {
    if (gender === 'male') return 'xiaochen';
    if (gender === 'female') return 'tongtong';
    return 'tongtong';
  }
  // 火山的音色 ID 自成一套，OpenAI 的名字传过去会 400，按性别落到最接近的 3.0 音色
  if (vendor?.id === 'volc') {
    if (gender === 'male') return 'multi_male_youyoujunzi_v3_uranus_bigtts';
    if (gender === 'female') return 'multi_female_wenrouxiaoya_v3_uranus_bigtts';
    return 'multi_female_tuanzi_v3_uranus_bigtts';
  }
  if (gender === 'male') return 'onyx';
  if (gender === 'female') return 'nova';
  return voices[0];
}

/** 模型名里看不出用途时，用关键词猜一下，至少别把聊天模型塞进生图框 */
const KIND_PATTERNS: Record<MediaKind, RegExp> = {
  image: /(image|dall|flux|kolors|cogview|seedream|imagen|stable|sdxl|sd3|wanx|hidream|janus)/i,
  tts: /(tts|speech|voice|cosyvoice|sambert|audio-preview|text-to-audio)/i,
  stt: /(whisper|transcri|asr|sensevoice|paraformer|speech-to-text)/i,
};

/**
 * 拉接口的 /models 再按能力筛。多数厂商（OpenAI、硅基流动、中转站）都有这个接口；
 * 智谱没有，所以它在目录里内置了清单，拉不到也不会空手。
 *
 * Base URL 清洗、/v1 自动补全、非标准返回解析都复用 llmModels；代理透传复用 resolveProxiedRequest。
 */
export async function fetchVendorModels(opts: {
  baseUrl: string;
  apiKey: string;
  kind: MediaKind;
  signal?: AbortSignal;
  /** 默认 openai 兼容头；Anthropic / Gemini 原生接口可显式指定 */
  protocol?: LlmProtocol;
  proxyUrl?: string;
  proxyToken?: string;
  /** 单测注入用 */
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
    // 保留原有的「内置清单兜底」提示，避免用户以为功能坏了
    if (/\(404\)/.test(message)) {
      throw new Error('这个接口没有 /models 列表（智谱、火山都是如此），已使用内置模型清单');
    }
    if (/\(401\)|\(403\)/.test(message)) {
      throw new Error('拉取失败：API Key 无效或没权限');
    }
    throw err;
  }

  const matched = all.filter((id) => KIND_PATTERNS[opts.kind].test(id));
  return {
    models: (matched.length > 0 ? matched : all).sort(),
    total: all.length,
    filtered: matched.length > 0,
  };
}
