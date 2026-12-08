import type {
  ApiConfig,
  ImageGenConfig,
  MessageImage,
  VoiceConfig,
  VoiceProfile,
} from '../types';
import { requestChatCompletion } from './llmClient';
import { blobToDataUrl, compressDataUrl } from './imageTools';
import { defaultModelFor, detectVendor, mapVoiceForVendor } from './mediaProviders';

/**
 * 生图 / 语音都走 OpenAI 兼容接口：
 *   POST {base}/images/generations   { model, prompt, size, response_format }
 *   POST {base}/audio/speech         { model, input, voice, speed }
 *   POST {base}/audio/transcriptions multipart file + model
 * 三者都可以单独配 Base URL / Key；留空则复用文本模型的接口（中转站通常同一个 Key 通用）。
 */

/** 入库时的图片最长边：768 的 JPEG 大约 70~120KB，塞进 localStorage 才不至于一次几张就爆配额 */
const DEFAULT_MAX_EDGE = 768;

/** 单次朗读最多读这么多字，避免一长段把接口的 input 上限撑爆 */
const MAX_SPEECH_CHARS = 4000;

function trimUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function resolveEndpoint(
  own: { baseUrl: string; apiKey: string },
  apiConfig: ApiConfig
): { baseUrl: string; apiKey: string } {
  return {
    baseUrl: trimUrl(own.baseUrl || apiConfig.baseUrl || 'https://api.openai.com/v1'),
    apiKey: (own.apiKey || apiConfig.apiKey || '').trim(),
  };
}

function authHeaders(apiKey: string, json = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (json) headers['Content-Type'] = 'application/json';
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
  return headers;
}

async function readErrorDetail(res: Response): Promise<string> {
  try {
    const data = await res.json();
    return data?.error?.message || data?.message || JSON.stringify(data).slice(0, 300);
  } catch {
    return (await res.text().catch(() => '')) || res.statusText;
  }
}

/** 图片压缩与 data URL 互转都在 imageTools 里，这里只负责调用 */
const shrinkDataUrl = compressDataUrl;

export function imageReady(image: ImageGenConfig): boolean {
  return !!image.model.trim();
}

export function sttReady(voice: VoiceConfig): boolean {
  return !!voice.sttModel.trim();
}

/** 各家支持的尺寸不一样：把界面上的「竖/横构图」映射成模型认的值 */
function adjustSize(size: string, model: string): string {
  const m = model.toLowerCase();
  const [w, h] = size.split('x').map((n) => parseInt(n, 10));
  if (!w || !h) return size;
  const portrait = h > w;
  const landscape = w > h;
  if (m.includes('dall-e-3')) {
    return portrait ? '1024x1792' : landscape ? '1792x1024' : '1024x1024';
  }
  if (m.includes('gpt-image')) {
    return portrait ? '1024x1536' : landscape ? '1536x1024' : '1024x1024';
  }
  if (m.includes('kolors')) {
    return portrait ? '960x1280' : landscape ? '1280x960' : '1024x1024';
  }
  // CogView 只认自己那几档，832×1216 会被拒绝
  if (m.includes('cogview')) {
    return portrait ? '768x1344' : landscape ? '1344x768' : '1024x1024';
  }
  return size;
}

/**
 * 生图。不同厂商对参数很挑：gpt-image-1 不收 response_format，
 * 还有一批服务不认非标准 size。这里按报错内容逐项去掉再试，而不是一失败就让用户自己猜。
 */
export async function generateImage(opts: {
  image: ImageGenConfig;
  apiConfig: ApiConfig;
  prompt: string;
  size?: string;
  signal?: AbortSignal;
}): Promise<MessageImage> {
  const { image, apiConfig, signal } = opts;
  const prompt = opts.prompt.trim();
  if (!prompt) throw new Error('提示词不能为空');

  const model = image.model.trim();
  if (!model) {
    throw new Error('还没选生图模型：到「设置 → 生图与语音」先选供应商，再从下拉里挑一个模型');
  }

  const { baseUrl, apiKey } = resolveEndpoint(image, apiConfig);
  const size = adjustSize(opts.size || image.size || '1024x1024', model);
  const vendor = detectVendor(baseUrl);
  const payload: Record<string, unknown> = {
    model,
    prompt,
    n: 1,
    size,
  };
  // CogView 本来就回链接，不带 response_format，省得被当成不支持的参数
  if (vendor?.id !== 'zhipu') payload.response_format = 'b64_json';

  let res: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    res = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      headers: authHeaders(apiKey, true),
      signal,
      body: JSON.stringify(payload),
    });
    if (res.ok) break;

    const detail = await readErrorDetail(res);
    if (res.status === 400 && /response_format/i.test(detail) && 'response_format' in payload) {
      delete payload.response_format;
      continue;
    }
    if (res.status === 400 && /(size|尺寸)/i.test(detail) && 'size' in payload) {
      delete payload.size;
      continue;
    }
    throw new Error(`生图请求失败 (${res.status})：${detail}`);
  }

  if (!res || !res.ok) {
    throw new Error('生图请求失败：接口没有返回结果');
  }

  const data = await res.json();
  const first = data?.data?.[0] ?? data?.images?.[0] ?? data?.result?.images?.[0];
  let url = '';
  if (typeof first === 'string') {
    // 有的服务直接返回 base64 字符串，有的返回图片链接
    url = /^https?:\/\//.test(first) ? first : `data:image/png;base64,${first}`;
  } else if (first) {
    const b64 = first.b64_json || first.image || first.b64 || '';
    if (b64) url = String(b64).startsWith('data:') ? String(b64) : `data:image/png;base64,${b64}`;
    else if (typeof first.url === 'string') url = first.url;
  }
  if (!url) {
    throw new Error('接口返回里没有图片数据（预期 data[0].b64_json 或 data[0].url）');
  }

  // 远端链接多半会过期，能取回来就内联成本地 data URL
  if (/^https?:\/\//.test(url)) {
    try {
      const imgRes = await fetch(url, { signal });
      if (imgRes.ok) url = await blobToDataUrl(await imgRes.blob());
    } catch {
      // 跨域取不到就保留原链接，至少能显示
    }
  }

  url = await shrinkDataUrl(url, image.maxEdge && image.maxEdge > 128 ? image.maxEdge : DEFAULT_MAX_EDGE);

  return {
    url,
    prompt,
    size,
    model,
    createdAt: Date.now(),
  };
}

/** 把一条消息里的正文收成适合画图的场景描述 */
export function sceneTextForImage(content: string, max = 260): string {
  return content
    .replace(/【[^】]*】/g, ' ')
    .replace(/\*+/g, '')
    .replace(/^[\s>#-]+/gm, '')
    .replace(/[“”"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function buildImagePrompt(params: {
  subject: { name: string; description: string };
  scene?: string;
  stylePrompt?: string;
}): string {
  const lines: string[] = [];
  const style = params.stylePrompt?.trim();
  if (style) lines.push(`画面风格：${style}`);
  lines.push(
    `主体：${params.subject.name}${params.subject.description ? ` —— ${params.subject.description}` : ''}`
  );
  if (params.scene) lines.push(`场景与动作：${params.scene}`);
  lines.push(
    '构图要求：人物特征、服装与场景保持一致，环境与人物融合，情绪贴合剧情，画面中不要出现文字、字幕、水印或边框。'
  );
  return lines.join('\n');
}

/** 让当前文本模型把草稿润色成更像样的生图提示词（可英文，SDXL 系更吃这一套） */
export async function polishImagePrompt(draft: string, apiConfig: ApiConfig): Promise<string> {
  const out = await requestChatCompletion({
    apiConfig,
    messages: [
      {
        role: 'system',
        content:
          '你是文生图提示词工程师。把用户给出的画面描述改写成一段更适合文生图模型的提示词：' +
          '保留人物外貌、服装、动作、场景、光线、镜头与情绪，补上缺失但合理的细节；' +
          '如果描述是中文且模型更适配英文，就用英文写，反之保持中文。' +
          '只输出提示词本身，不要解释、不要引号、不要分点。',
      },
      { role: 'user', content: draft },
    ],
    maxTokens: 420,
    temperature: 0.7,
  });
  return out.trim().replace(/^["'“”「」]+|["'“”「」]+$/g, '');
}

const BROWSER_VOICE_CACHE: SpeechSynthesisVoice[] = [];

/** 系统语音列表（Chrome 首次调用是空的，需要等 voiceschanged） */
export function listBrowserVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const voices = window.speechSynthesis.getVoices();
  if (voices.length > 0) {
    BROWSER_VOICE_CACHE.length = 0;
    BROWSER_VOICE_CACHE.push(...voices);
  }
  const all = voices.length > 0 ? voices : BROWSER_VOICE_CACHE;
  return [...all].sort((a, b) => {
    const az = a.lang.toLowerCase().startsWith('zh');
    const bz = b.lang.toLowerCase().startsWith('zh');
    if (az !== bz) return az ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/**
 * 挑系统语音。角色卡推断出性别/年龄后，尽量选接近的音色，
 * 而不是「列表里第一个中文的」——否则所有角色听起来都是同一个人。
 */
export function pickBrowserVoice(
  hint?: string,
  profile?: { gender?: VoiceProfile['gender']; age?: VoiceProfile['age'] }
): SpeechSynthesisVoice | null {
  const voices = listBrowserVoices();
  if (voices.length === 0) return null;
  const h = (hint || '').trim().toLowerCase();

  const FEMALE = /(female|woman|girl|女|xiaoxiao|xiaoyi|xiaohan|xiaomo|huihui|yaoyao|tingting|meijia|sinji|hanhan)/i;
  const MALE = /(male|man|boy|男|yunxi|yunjian|yifan|kangkang|zhiwei|danny|liang)/i;
  const OLD = /(elder|old|老年|爷爷|奶奶)/i;

  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -Infinity;
  for (const v of voices) {
    let score = 0;
    const name = v.name.toLowerCase();
    const lang = v.lang.toLowerCase();

    if (lang === 'zh-cn' || lang === 'zh_cn') score += 8;
    else if (lang.startsWith('zh')) score += 6;
    else score -= 4;

    if (h) {
      if (name === h) score += 12;
      else if (name.includes(h)) score += 6;
    }
    if (profile?.gender === 'female') score += FEMALE.test(v.name) ? 5 : MALE.test(v.name) ? -5 : 0;
    if (profile?.gender === 'male') score += MALE.test(v.name) ? 5 : FEMALE.test(v.name) ? -5 : 0;
    if (profile?.age === 'old' && OLD.test(v.name)) score += 3;

    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  if (best) return best;
  return (
    voices.find((v) => /^zh[-_]cn/i.test(v.lang)) ??
    voices.find((v) => v.lang.toLowerCase().startsWith('zh')) ??
    voices[0] ??
    null
  );
}

/** 朗读前把标记、星号、Markdown 符号清掉，别让 TTS 把「星号」念出来 */
export function stripForSpeech(text: string): string {
  return text
    .replace(/【[^】]*】/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\*+/g, '')
    .replace(/`+/g, '')
    .replace(/[~^]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 按句号切块后朗读：接口通常限制单次 input 长度，
 * 分块还能让第一句更快出声，而不是等整段合成完。
 */
export function splitForSpeech(text: string, max = 220): string[] {
  const clean = stripForSpeech(text).slice(0, MAX_SPEECH_CHARS);
  if (!clean) return [];
  const sentences = clean.split(/(?<=[。！？!?…；;\n])/).filter((s) => s.trim());
  const chunks: string[] = [];
  let buf = '';
  for (const s of sentences) {
    if (buf && (buf + s).length > max) {
      chunks.push(buf);
      buf = s;
    } else {
      buf += s;
    }
  }
  if (buf) chunks.push(buf);
  return chunks.flatMap((chunk) => {
    if (chunk.length <= max * 2) return [chunk];
    const parts = chunk.match(new RegExp(`[\\s\\S]{1,${max}}`, 'g'));
    return parts ?? [chunk];
  });
}

/** 合成一段语音，返回可直接播放的 blob URL（调用方负责 revoke） */
export async function synthesizeSpeech(opts: {
  voice: VoiceConfig;
  apiConfig: ApiConfig;
  text: string;
  voiceName?: string;
  /** 角色卡推断出的演绎提示；只有 gpt-4o 系 TTS 认 Instructions 字段 */
  direction?: string;
  /** 角色卡推断出的语速，覆盖全局默认 */
  speed?: number;
  /** 角色卡推断出的性别，用来把 OpenAI 音色名翻译成目标厂商的音色 */
  gender?: VoiceProfile['gender'];
  signal?: AbortSignal;
}): Promise<string> {
  const { voice, apiConfig, signal } = opts;
  const text = opts.text.trim();
  if (!text) throw new Error('没有可朗读的文字');

  const { baseUrl, apiKey } = resolveEndpoint(
    { baseUrl: voice.ttsBaseUrl, apiKey: voice.ttsApiKey },
    apiConfig
  );
  const vendor = detectVendor(baseUrl);

  // 火山 Seed TTS 3.0 不是 OpenAI 兼容协议：音色写在路径里、鉴权用 X-Api-Key、返回 JSONL 事件流
  if (vendor?.id === 'volc') {
    return synthesizeVolcSpeech({
      baseUrl,
      apiKey,
      model: voice.ttsModel.trim() || defaultModelFor(vendor, 'tts'),
      text,
      voiceId:
        mapVoiceForVendor(vendor, opts.voiceName || voice.ttsVoice, opts.gender) ||
        'multi_female_tuanzi_v3_uranus_bigtts',
      signal,
    });
  }

  const model = voice.ttsModel.trim() || defaultModelFor(vendor, 'tts') || 'tts-1';
  const payload: Record<string, unknown> = {
    model,
    input: text,
    voice:
      mapVoiceForVendor(vendor, opts.voiceName || voice.ttsVoice, opts.gender) || 'alloy',
    // 智谱只吃 wav，OpenAI 系用 mp3
    response_format: vendor?.ttsFormat || 'mp3',
  };
  // 智谱的 TTS 没有语速字段，别发过去换一个 400
  if (vendor?.id !== 'zhipu') {
    payload.speed = Math.min(2, Math.max(0.5, opts.speed ?? voice.ttsSpeed ?? 1));
  }
  // 演绎提示：让模型「演」出角色的语气，而不是机械念字
  const direction = (opts.direction || '').trim();
  if (direction && /gpt-4o/i.test(model)) {
    payload.instructions = direction.slice(0, 400);
  }

  let res: Response | null = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    res = await fetch(`${baseUrl}/audio/speech`, {
      method: 'POST',
      headers: authHeaders(apiKey, true),
      signal,
      body: JSON.stringify(payload),
    });
    if (res.ok) break;

    const detail = await readErrorDetail(res);
    if (res.status === 400 && /response_format/i.test(detail) && 'response_format' in payload) {
      delete payload.response_format;
      continue;
    }
    if (res.status === 400 && /instructions/i.test(detail) && 'instructions' in payload) {
      delete payload.instructions;
      continue;
    }
    if (res.status === 400 && /speed/i.test(detail) && 'speed' in payload) {
      delete payload.speed;
      continue;
    }
    throw new Error(`语音合成失败 (${res.status})：${detail}`);
  }

  if (!res || !res.ok) throw new Error('语音合成失败：接口没有返回音频');

  const blob = await res.blob();
  if (blob.type.includes('json')) {
    throw new Error('语音接口返回了错误信息而不是音频，检查模型名与音色是否被支持');
  }
  return URL.createObjectURL(blob);
}

/**
 * 火山 Seed TTS 3.0 的单向流式接口：
 *   POST {base}/api/v3/text-to-speech/{voice_id}/streaming
 *   header: X-Api-Key
 *   body:   { text, model_id, language_code }
 *   返回 JSONL，每行 {"event":"audio","audio":"<base64>"}，字幕事件里没有 audio 字段。
 * 浏览器一次收完再拼成 Blob；一段 300 字的回复也就几秒，不必上 MSE 边收边播。
 */
async function synthesizeVolcSpeech(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  text: string;
  voiceId: string;
  signal?: AbortSignal;
}): Promise<string> {
  if (!opts.apiKey) throw new Error('火山 Seed TTS 需要 API Key，请在设置里填写');

  const url = `${trimUrl(opts.baseUrl)}/api/v3/text-to-speech/${encodeURIComponent(
    opts.voiceId
  )}/streaming`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Api-Key': opts.apiKey,
  };
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    headers['X-Request-Id'] = crypto.randomUUID();
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal: opts.signal,
    body: JSON.stringify({
      text: opts.text,
      model_id: opts.model || 'doubao-seed-tts-3.0',
    }),
  });

  if (!res.ok) {
    const detail = await readErrorDetail(res);
    if (res.status === 401 || res.status === 403) {
      throw new Error(`语音合成失败 (${res.status})：API Key 无效，或账号没开通 Seed TTS 3.0`);
    }
    if (res.status === 404) {
      throw new Error(
        `语音合成失败 (404)：音色 ${opts.voiceId} 不可用。只有 3.0 音色（ID 带 _v3_）能调，且要确认账号有权限`
      );
    }
    throw new Error(`语音合成失败 (${res.status})：${detail}`);
  }

  const chunks: Uint8Array[] = [];
  let failure = '';
  const takeLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }
    const audio = event.audio;
    if (typeof audio === 'string' && audio) chunks.push(base64ToBytes(audio));
    const message =
      (typeof event.message === 'string' && event.message) ||
      ((event.error as { message?: string } | undefined)?.message ?? '');
    if (message && (event.event === 'error' || event.code || event.error)) {
      failure = message;
    }
  };

  const reader = res.body?.getReader();
  if (reader) {
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) takeLine(line);
      if (failure) break;
    }
    if (!failure && buffer.trim()) takeLine(buffer);
  } else {
    // 个别网关会把流拍平，退化成整段文本再解析
    for (const line of (await res.text()).split('\n')) takeLine(line);
  }

  if (failure) throw new Error(`语音合成失败：${failure}`);
  if (chunks.length === 0) throw new Error('语音接口没有返回音频片段，检查音色 ID 与账号权限');

  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return URL.createObjectURL(new Blob([merged], { type: 'audio/mpeg' }));
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * 浏览器录音是 webm/opus，智谱的转写接口不认这种容器（会报「不支持当前文件格式」），
 * 所以本地先解成 PCM 再包一层 WAV 上传。解不开就原样发，让接口去报错。
 */
async function toWavBlob(blob: Blob): Promise<Blob | null> {
  try {
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor();
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    await ctx.close();

    const channels = Math.min(2, decoded.numberOfChannels);
    const frames = decoded.length;
    const sampleRate = decoded.sampleRate;
    const dataSize = frames * channels * 2;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);
    const writeStr = (offset: number, s: string) => {
      for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    const tracks = Array.from({ length: channels }, (_, i) => decoded.getChannelData(i));
    let offset = 44;
    for (let i = 0; i < frames; i += 1) {
      for (let c = 0; c < channels; c += 1) {
        const sample = Math.max(-1, Math.min(1, tracks[c][i]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      }
    }
    return new Blob([buffer], { type: 'audio/wav' });
  } catch {
    return null;
  }
}

/** 浏览器录音 → 转写。录音格式优先 webm/opus，Safari 会退到 mp4 */
export async function transcribeAudio(opts: {
  voice: VoiceConfig;
  apiConfig: ApiConfig;
  blob: Blob;
  signal?: AbortSignal;
}): Promise<string> {
  const { voice, apiConfig, blob, signal } = opts;
  if (blob.size < 800) return '';

  const { baseUrl, apiKey } = resolveEndpoint(
    { baseUrl: voice.sttBaseUrl, apiKey: voice.sttApiKey },
    apiConfig
  );
  const vendor = detectVendor(baseUrl);
  const isZhipu = vendor?.id === 'zhipu';

  let upload = blob;
  let ext = blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm';
  if (isZhipu && !/wav|mpeg|mp3|m4a|aac/i.test(blob.type)) {
    const wav = await toWavBlob(blob);
    if (wav) {
      upload = wav;
      ext = 'wav';
    }
  }

  const form = new FormData();
  form.append('file', upload, `speech.${ext}`);
  form.append('model', voice.sttModel.trim() || defaultModelFor(vendor, 'stt') || 'whisper-1');
  if (isZhipu) form.append('stream', 'false');
  else form.append('language', 'zh');

  const res = await fetch(`${baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: authHeaders(apiKey),
    body: form,
    signal,
  });
  if (!res.ok) {
    throw new Error(`语音识别失败 (${res.status})：${await readErrorDetail(res)}`);
  }
  const data = await res.json();
  return String(data?.text ?? data?.result ?? '').trim();
}

/** 生图 / 语音错误的「发生了什么 + 怎么办」 */
export function formatMediaError(
  err: unknown,
  kind: 'image' | 'tts' | 'stt'
): { title: string; hint: string } {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const status = /\((\d{3})\)/.exec(raw)?.[1];
  const label = kind === 'image' ? '生图' : kind === 'tts' ? '语音合成' : '语音识别';

  if (/Failed to fetch|NetworkError|ERR_NETWORK|Load failed/i.test(raw)) {
    return {
      title: '连不上' + label + '接口',
      hint: '检查 Base URL 能否在浏览器直接打开、服务是否允许跨域（CORS）；本地服务记得勾选 Enable CORS。',
    };
  }
  if (status === '401' || status === '403') {
    return {
      title: `${label}鉴权失败（${status}）`,
      hint: '这个接口的 API Key 无效或没权限。独立配置留空时会复用文本模型的 Key，去设置里确认一下。',
    };
  }
  if (status === '404') {
    return {
      title: `${label}接口不存在（404）`,
      hint: '确认 Base URL 带对厂商前缀（OpenAI 是 /v1，智谱是 /api/paas/v4），且服务支持 OpenAI 兼容的 ' +
        (kind === 'image' ? '/images/generations' : kind === 'tts' ? '/audio/speech' : '/audio/transcriptions') +
        ' 路径。',
    };
  }
  if (status === '429') {
    return { title: '触发限流（429）', hint: '额度或频率到顶了，等一会儿再试，或换一个 Key。' };
  }
  if (/play\(\)|NotAllowedError|not allowed/i.test(raw)) {
    return { title: '浏览器拦截了播放', hint: '点一下消息上的朗读按钮重新播放（自动朗读需要页面已有过交互）。' };
  }
  return { title: `${label}失败`, hint: raw || '未知错误' };
}

/** 估算本地已存配图占用的字节数（base64 约为原文的 3/4） */
export function estimateImageBytes(url: string): number {
  return Math.round((url?.length ?? 0) * 0.75);
}
