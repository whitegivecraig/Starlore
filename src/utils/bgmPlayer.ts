/**
 * 轻量 BGM / 氛围音播放器：
 * - 若角色或世界书配置了 bgmUrl，优先循环播放该音频地址；
 * - 否则使用 Web Audio API 合成极轻柔的环境和弦氛围音（零外部资源依赖）；
 * - fadeTransition / crossfade 提供平滑切歌（旧曲淡出 + 新曲淡入）；
 * - 无 WebAudio / 无浏览器音频运行时（Node 测试、SSR）自动降级为立即切歌，绝不抛错。
 */

import type { Character, Worldbook, WorldLedger } from '../types/index.ts';
import { detectEmotion } from './emotionSprite.ts';

/** 音频文件循环播放时的目标音量 */
const AUDIO_TARGET_VOLUME = 0.25;
/** 合成氛围音的目标音量（比音频文件更轻，只做底噪） */
const SYNTH_TARGET_VOLUME = 0.028;
const DEFAULT_FADE_MS = 700;
const CROSSFADE_MS = 1200;
const FADE_STEP_MS = 40;

export interface BgmFadeOptions {
  /** 淡入淡出时长（毫秒），默认 700；传 0 表示立即切换 */
  fadeMs?: number;
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function normalizeFadeMs(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.round(value));
}

/** 是否有可用的 HTMLAudio 运行时（Node 测试环境 / SSR 返回 false） */
function hasAudioRuntime(): boolean {
  return typeof window !== 'undefined' && typeof window.Audio === 'function';
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return typeof ctor === 'function' ? ctor : null;
}

class BgmController {
  private audio: HTMLAudioElement | null = null;
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private oscs: OscillatorNode[] = [];
  private playing = false;
  private currentUrl = '';
  /** 进行中的淡入淡出定时器取消函数，stop 时统一清理，避免回调继续操作已换掉的音层 */
  private timers = new Set<() => void>();

  isPlaying(): boolean {
    return this.playing;
  }

  start(url?: string): void {
    const cleanUrl = (url || '').trim();
    if (this.playing && this.currentUrl === cleanUrl) return;
    this.stopLayers(0);
    this.currentUrl = cleanUrl;
    this.playing = true;
    this.spinUp(cleanUrl, 0);
  }

  /**
   * 平滑切歌：旧曲淡出、新曲淡入（交叉进行）。
   * 无音频运行时 / fadeMs<=0 时退化为 start() 的立即切换。
   */
  fadeTransition(url?: string, options: BgmFadeOptions = {}): void {
    const cleanUrl = (url || '').trim();
    if (this.playing && this.currentUrl === cleanUrl) return;
    const fadeMs = normalizeFadeMs(options.fadeMs, DEFAULT_FADE_MS);
    if (fadeMs <= 0 || !hasAudioRuntime()) {
      this.start(cleanUrl);
      return;
    }
    this.currentUrl = cleanUrl;
    this.playing = true;
    this.stopLayers(fadeMs);
    this.spinUp(cleanUrl, fadeMs);
  }

  /** 场景切换用的长淡入淡出（默认 1200ms），避免情绪转折处音乐硬切 */
  crossfade(url?: string, options: BgmFadeOptions = {}): void {
    this.fadeTransition(url, { fadeMs: normalizeFadeMs(options.fadeMs, CROSSFADE_MS) });
  }

  stop(): void {
    this.playing = false;
    this.currentUrl = '';
    this.clearTimers();
    this.stopLayers(0);
  }

  /** 摘掉当前音层；fadeMs>0 时让它淡出后再释放，否则立即释放 */
  private stopLayers(fadeMs: number): void {
    const el = this.audio;
    this.audio = null;
    if (el) {
      if (fadeMs > 0) {
        this.rampElementVolume(el, el.volume, 0, fadeMs, () => {
          try {
            el.pause();
            el.src = '';
          } catch {
            /* ignore */
          }
        });
      } else {
        try {
          el.pause();
          el.src = '';
        } catch {
          /* ignore */
        }
      }
    }

    const ctx = this.ctx;
    const gain = this.gain;
    const oscs = this.oscs;
    this.ctx = null;
    this.gain = null;
    this.oscs = [];
    if (!ctx) return;

    if (fadeMs > 0) {
      const now = ctx.currentTime;
      try {
        if (gain) {
          gain.gain.cancelScheduledValues(now);
          gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + fadeMs / 1000);
        }
      } catch {
        /* ignore */
      }
      this.scheduleOnce(() => this.teardownSynth(ctx, gain, oscs), fadeMs + 80);
    } else {
      this.teardownSynth(ctx, gain, oscs);
    }
  }

  private spinUp(cleanUrl: string, fadeMs: number): void {
    if (cleanUrl && hasAudioRuntime()) {
      try {
        const el = new Audio(cleanUrl);
        el.loop = true;
        el.volume = fadeMs > 0 ? 0 : AUDIO_TARGET_VOLUME;
        this.audio = el;
        const playResult = el.play();
        if (playResult && typeof playResult.catch === 'function') {
          void playResult.catch(() => {
            // 自动播放被拒绝 / 音频地址不可用：退回内置合成氛围音
            if (this.audio !== el) return;
            this.audio = null;
            try {
              el.pause();
            } catch {
              /* ignore */
            }
            this.startAmbientSynth(fadeMs);
          });
        }
        if (fadeMs > 0) this.rampElementVolume(el, 0, AUDIO_TARGET_VOLUME, fadeMs);
        return;
      } catch {
        // 退回内置合成氛围音
      }
    }
    this.startAmbientSynth(fadeMs);
  }

  private startAmbientSynth(fadeMs = 0): void {
    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      const gain = ctx.createGain();
      const fadeSec = fadeMs > 0 ? fadeMs / 1000 : 1.5;
      gain.gain.setValueAtTime(0.001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(
        SYNTH_TARGET_VOLUME,
        ctx.currentTime + Math.max(0.05, fadeSec)
      );
      gain.connect(ctx.destination);

      // 温暖的五度/九度氛围和弦（C3 + G3 + D4）
      const freqs = [130.81, 196.0, 293.66];
      const oscs = freqs.map((f) => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, ctx.currentTime);
        osc.connect(gain);
        osc.start();
        return osc;
      });

      this.ctx = ctx;
      this.gain = gain;
      this.oscs = oscs;
    } catch {
      // 某些 WebView 的自动播放策略会拒绝创建 AudioContext：静默降级为无声
    }
  }

  private teardownSynth(
    ctx: AudioContext,
    gain: GainNode | null,
    oscs: OscillatorNode[]
  ): void {
    for (const osc of oscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        /* ignore */
      }
    }
    if (gain) {
      try {
        gain.disconnect();
      } catch {
        /* ignore */
      }
    }
    void ctx.close().catch(() => {});
  }

  /** 用定时器把 <audio> 的音量线性推到目标值（浏览器环境才有真正的播放时钟） */
  private rampElementVolume(
    el: HTMLAudioElement,
    from: number,
    to: number,
    fadeMs: number,
    onDone?: () => void
  ): void {
    const steps = Math.max(1, Math.ceil(fadeMs / FADE_STEP_MS));
    let step = 0;
    try {
      el.volume = clampVolume(from);
    } catch {
      return;
    }
    let cancel = () => {};
    const id = setInterval(() => {
      step += 1;
      const ratio = Math.min(1, step / steps);
      try {
        el.volume = clampVolume(from + (to - from) * ratio);
      } catch {
        /* ignore */
      }
      if (ratio >= 1) {
        cancel();
        onDone?.();
      }
    }, FADE_STEP_MS);
    cancel = () => {
      clearInterval(id);
      this.timers.delete(cancel);
    };
    this.timers.add(cancel);
  }

  private scheduleOnce(fn: () => void, ms: number): void {
    let cancel = () => {};
    const id = setTimeout(() => {
      this.timers.delete(cancel);
      fn();
    }, ms);
    cancel = () => clearTimeout(id);
    this.timers.add(cancel);
  }

  private clearTimers(): void {
    for (const cancel of [...this.timers]) cancel();
    this.timers.clear();
  }
}

export const bgmPlayer = new BgmController();

/** 世界状态 flags 里可写的场景曲字段（按优先级从高到低） */
const SCENE_BGM_FLAG_KEYS = ['sceneBgmUrl', 'sceneBgm', 'bgmUrl', 'bgm'] as const;

function readUrl(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 场景 / 情绪 BGM 匹配（纯函数：只读参数，不触碰音频 API，便于测试与预渲染）。
 *
 * 优先级：
 * 1. 世界状态里显式写入的场景曲（worldState.flags.sceneBgmUrl / sceneBgm / bgmUrl / bgm）；
 * 2. 情绪鲜明（mood 命中 angry / sad / happy / shy / surprised）时，角色专属主题曲；
 * 3. 世界观环境声景（worldbook.bgmUrl），适合平静的场景铺底；
 * 4. 角色专属曲兜底；
 * 5. 空字符串——交给 bgmPlayer 合成氛围音，属于安全降级。
 */
export function resolveSceneBgmUrl(
  worldState?: WorldLedger | null,
  character?: Character | null,
  worldbook?: Worldbook | null,
  mood?: string
): string {
  const flags = worldState?.flags;
  if (flags) {
    for (const key of SCENE_BGM_FLAG_KEYS) {
      const flagUrl = readUrl(flags[key]);
      if (flagUrl) return flagUrl;
    }
  }

  const characterUrl = readUrl(character?.bgmUrl);
  const worldbookUrl = readUrl(worldbook?.bgmUrl);
  const emotion = detectEmotion('', typeof mood === 'string' ? mood : '');

  if (emotion !== 'neutral' && characterUrl) return characterUrl;
  return worldbookUrl || characterUrl || '';
}
