import type { ApiConfig, VoiceConfig, VoiceProfile } from '../types/index.ts';
import { authHeaders, readErrorDetail, resolveEndpoint, trimUrl } from './mediaHttp.ts';
import { defaultModelFor, detectVendor, mapVoiceForVendor } from './mediaProviders.ts';
import { normalizeRelayBaseUrl } from './llmModels.ts';
import { nativeFetch } from './nativeHttp.ts';

/** 单次朗读最多读这么多字，避免一长段把接口的 input 上限撑爆 */
const MAX_SPEECH_CHARS = 4000;
const BROWSER_VOICE_CACHE: SpeechSynthesisVoice[] = [];

export function sttReady(voice: VoiceConfig): boolean {
  return !!voice.sttModel.trim();
}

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

/** 朗读前把标记、星号、Markdown 符号清掉 */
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
  direction?: string;
  speed?: number;
  gender?: VoiceProfile['gender'];
  signal?: AbortSignal;
}): Promise<string> {
  const { voice, apiConfig, signal } = opts;
  const text = opts.text.trim();
  if (!text) throw new Error('没有可朗读的文字');

  const { baseUrl: rawTtsBaseUrl, apiKey } = resolveEndpoint(
    { baseUrl: voice.ttsBaseUrl, apiKey: voice.ttsApiKey },
    apiConfig
  );
  const baseUrl = normalizeRelayBaseUrl(rawTtsBaseUrl) || rawTtsBaseUrl;
  const vendor = detectVendor(baseUrl);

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
    response_format: vendor?.ttsFormat || 'mp3',
  };
  if (vendor?.id !== 'zhipu') {
    payload.speed = Math.min(2, Math.max(0.5, opts.speed ?? voice.ttsSpeed ?? 1));
  }
  const direction = (opts.direction || '').trim();
  if (direction && /gpt-4o/i.test(model)) {
    payload.instructions = direction.slice(0, 400);
  }

  let res: Response | null = null;
  let lastErrorDetail = '';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    res = await nativeFetch(`${baseUrl}/audio/speech`, {
      method: 'POST',
      headers: authHeaders(apiKey, true),
      signal,
      body: JSON.stringify(payload),
    });
    if (res.ok) break;

    const detail = await readErrorDetail(res);
    lastErrorDetail = detail;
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

  if (!res || !res.ok) {
    throw new Error(
      lastErrorDetail
        ? `语音合成失败 (${res?.status ?? 400})：${lastErrorDetail}`
        : '语音合成失败：接口没有返回音频'
    );
  }

  const blob = await res.blob();
  if (blob.type.includes('json')) {
    throw new Error('语音接口返回了错误信息而不是音频，检查模型名与音色是否被支持');
  }
  return URL.createObjectURL(blob);
}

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

  const res = await nativeFetch(url, {
    method: 'POST',
    headers,
    signal: opts.signal,
    // 火山是 SSE 流式返回，按流处理才能边收边解，避免长文本等超时
    stream: true,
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
    try {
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
    } finally {
      await reader.cancel().catch(() => {});
    }
  } else {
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

async function toWavBlob(blob: Blob): Promise<Blob | null> {
  try {
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor();
    let decoded: AudioBuffer;
    try {
      decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    } finally {
      await ctx.close().catch(() => {});
    }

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
    view.setUint16(20, 1, true);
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

export async function transcribeAudio(opts: {
  voice: VoiceConfig;
  apiConfig: ApiConfig;
  blob: Blob;
  signal?: AbortSignal;
}): Promise<string> {
  const { voice, apiConfig, blob, signal } = opts;
  if (blob.size < 800) return '';

  const { baseUrl: rawSttBaseUrl, apiKey } = resolveEndpoint(
    { baseUrl: voice.sttBaseUrl, apiKey: voice.sttApiKey },
    apiConfig
  );
  const baseUrl = normalizeRelayBaseUrl(rawSttBaseUrl) || rawSttBaseUrl;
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

  const res = await nativeFetch(`${baseUrl}/audio/transcriptions`, {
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
