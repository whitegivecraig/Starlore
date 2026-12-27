import type { ApiConfig, VoiceConfig, VoiceProfile } from '../types/index.ts';
import { authHeaders, readErrorDetail, resolveEndpoint } from './mediaHttp.ts';
import {
  DEFAULT_TTS_STRIP_RULES,
  buildTtsRequestSpec,
  defaultModelFor,
  detectVendor,
  findStripField,
  getMediaProviderAdapter,
  getSttConfig,
  mapVoiceForVendor,
  type MediaTtsRequestContext,
  type MediaTtsRequestSpec,
} from './mediaProviders.ts';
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
  const adapter = getMediaProviderAdapter(vendor);
  const model = voice.ttsModel.trim() || defaultModelFor(vendor, 'tts') || 'tts-1';
  const voiceId =
    mapVoiceForVendor(vendor, opts.voiceName || voice.ttsVoice, opts.gender) ||
    adapter?.defaultTtsVoice ||
    'alloy';

  const ctx: MediaTtsRequestContext = {
    baseUrl,
    apiKey,
    model,
    text,
    voiceId,
    speed: opts.speed ?? voice.ttsSpeed ?? 1,
    direction: (opts.direction || '').trim(),
    vendor,
  };
  const spec = buildTtsRequestSpec(ctx);

  if (spec.requireApiKeyMessage && !apiKey) {
    throw new Error(spec.requireApiKeyMessage);
  }
  if (spec.protocol === 'jsonl-stream') {
    return synthesizeJsonlStreamSpeech(spec, ctx, signal);
  }

  const payload: Record<string, unknown> = { ...spec.body };
  const stripRules = spec.stripRules ?? DEFAULT_TTS_STRIP_RULES;
  const maxAttempts = Math.max(4, stripRules.length + 1);
  let res: Response | null = null;
  let lastErrorDetail = '';
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    res = await nativeFetch(spec.url, {
      method: 'POST',
      headers: spec.headers,
      signal,
      body: JSON.stringify(payload),
    });
    if (res.ok) break;

    const detail = await readErrorDetail(res);
    lastErrorDetail = detail;
    const stripField = findStripField(res.status, detail, payload, stripRules);
    if (stripField) {
      delete payload[stripField];
      continue;
    }
    const customMsg = spec.describeError?.(res.status, detail, ctx);
    throw new Error(customMsg || `语音合成失败 (${res.status})：${detail}`);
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

async function synthesizeJsonlStreamSpeech(
  spec: MediaTtsRequestSpec,
  ctx: MediaTtsRequestContext,
  signal?: AbortSignal
): Promise<string> {
  const res = await nativeFetch(spec.url, {
    method: 'POST',
    headers: spec.headers,
    signal,
    stream: spec.stream ?? true,
    body: JSON.stringify(spec.body),
  });

  if (!res.ok) {
    const detail = await readErrorDetail(res);
    const customMsg = spec.describeError?.(res.status, detail, ctx);
    throw new Error(customMsg || `语音合成失败 (${res.status})：${detail}`);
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
  const sttConfig = getSttConfig(vendor);

  let upload = blob;
  let ext = blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm';
  if (sttConfig.preferWav && !sttConfig.acceptedMimePattern.test(blob.type)) {
    const wav = await toWavBlob(blob);
    if (wav) {
      upload = wav;
      ext = 'wav';
    }
  }

  const form = new FormData();
  form.append('file', upload, `speech.${ext}`);
  form.append('model', voice.sttModel.trim() || defaultModelFor(vendor, 'stt') || 'whisper-1');
  for (const [key, value] of Object.entries(sttConfig.formFields)) {
    form.append(key, value);
  }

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
