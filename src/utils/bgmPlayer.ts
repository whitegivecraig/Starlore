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
  /** 是否因切后台被主动挂起（回前台只恢复这种情况） */
  private suspended = false;
  /** 进行中的淡入淡出定时器取消函数，stop 时统一清理，避免回调继续操作已换掉的音层 */
  private timers = new Set<() => void>();

  isPlaying(): boolean {
    return this.playing;
  }

  start(url?: string): void {
    const cleanUrl = (url || '').trim();
    if (this.playing && this.currentUrl === cleanUrl) return;
    this.suspended = false;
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
    this.suspended = false;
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
    this.suspended = false;
    this.clearTimers();
    this.stopLayers(0);
  }

  /**
   * 切到后台时挂起：暂停 <audio> 并 suspend AudioContext，
   * 避免 Android WebView 在后台被系统抢占音频焦点时抛 AbortError。
   */
  suspend(): void {
    if (!this.playing || this.suspended) return;
    this.suspended = true;
    if (this.audio) {
      try {
        this.audio.pause();
      } catch {
        /* ignore */
      }
    }
    void this.ctx?.suspend().catch(() => {});
  }

  /** 回到前台续播；播放被拒绝（自动播放策略）时静默忽略，不打断用户 */
  resume(): void {
    if (!this.playing || !this.suspended) return;
    this.suspended = false;
    if (this.audio) {
      try {
        void this.audio.play().catch(() => {});
      } catch {
        /* ignore */
      }
    }
    void this.ctx?.resume().catch(() => {});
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

/* ─────────────────── 声景 2.0：独立环境声景层 ─────────────────── */

/** 可选的环境声景：雨声 / 壁炉 / 风声 / 酒馆 */
export type AmbientKind = 'rain' | 'fire' | 'wind' | 'tavern';

export const AMBIENT_KINDS: AmbientKind[] = ['rain', 'fire', 'wind', 'tavern'];

export const AMBIENT_LABELS: Record<AmbientKind, string> = {
  rain: '雨声',
  fire: '壁炉',
  wind: '风声',
  tavern: '酒馆',
};

export const AMBIENT_STORAGE_KEY = 'starlore.ambient.v1';
export const AMBIENT_CHANGE_EVENT = 'starlore-ambient-change';

/** 环境层音量上限：环境声只做垫底，不能盖过对白与 BGM */
const AMBIENT_MAX_GAIN = 0.5;

export interface AmbientPrefs {
  /** 是否启用环境层 */
  enabled: boolean;
  /** 手动选定的声景（世界状态没推断出时用它） */
  kind: AmbientKind;
  /** 环境层单独音量（0~1） */
  kindVolume: number;
  /** 环境层总音量（0~1），与 BGM 完全独立 */
  masterVolume: number;
}

export const DEFAULT_AMBIENT_PREFS: AmbientPrefs = {
  enabled: false,
  kind: 'rain',
  kindVolume: 0.6,
  masterVolume: 0.45,
};

function clampUnit(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

/** 把任意来源的声景偏好收敛成合法结构；脏数据一律退回默认值 */
export function clampAmbientPrefs(raw: unknown): AmbientPrefs {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    enabled: source.enabled === true,
    kind: (AMBIENT_KINDS as string[]).includes(String(source.kind))
      ? (source.kind as AmbientKind)
      : DEFAULT_AMBIENT_PREFS.kind,
    kindVolume: clampUnit(source.kindVolume, DEFAULT_AMBIENT_PREFS.kindVolume),
    masterVolume: clampUnit(source.masterVolume, DEFAULT_AMBIENT_PREFS.masterVolume),
  };
}

/** 环境层最终增益 = 单层音量 × 总音量 × 上限；纯函数，便于单测 */
export function resolveAmbientGain(kindVolume: unknown, masterVolume: unknown): number {
  const perKind = clampUnit(kindVolume, DEFAULT_AMBIENT_PREFS.kindVolume);
  const master = clampUnit(masterVolume, DEFAULT_AMBIENT_PREFS.masterVolume);
  return clampUnit(perKind * master * AMBIENT_MAX_GAIN, 0);
}

/** 读取本地保存的声景偏好（Node / SSR 下返回默认值） */
export function readAmbientPrefs(): AmbientPrefs {
  if (typeof window === 'undefined') return DEFAULT_AMBIENT_PREFS;
  try {
    const raw = window.localStorage.getItem(AMBIENT_STORAGE_KEY);
    if (!raw) return DEFAULT_AMBIENT_PREFS;
    return clampAmbientPrefs(JSON.parse(raw));
  } catch {
    return DEFAULT_AMBIENT_PREFS;
  }
}

/** 保存声景偏好并广播变更事件，供聊天视图实时跟随 */
export function saveAmbientPrefs(patch: Partial<AmbientPrefs>): AmbientPrefs {
  const next = clampAmbientPrefs({ ...readAmbientPrefs(), ...patch });
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(AMBIENT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 隐私模式写不进去：本次会话仍然生效
    }
    window.dispatchEvent(new CustomEvent(AMBIENT_CHANGE_EVENT, { detail: next }));
  }
  return next;
}

const AMBIENT_KEYWORDS: Array<[AmbientKind, RegExp]> = [
  ['rain', /雨|雷|storm|rain/i],
  ['fire', /壁炉|炉火|篝火|火塘|fireplace|campfire/i],
  ['tavern', /酒馆|酒吧|客栈|食堂|tavern|pub|inn/i],
  ['wind', /风|沙暴|gale|wind/i],
];

/**
 * 按世界状态里的天气 / 地点推断环境声景：
 * 命中优先级 雨 → 炉火 → 酒馆 → 风；都没命中返回 null（不自动铺底噪）。
 */
export function resolveAmbientKindFromWorldState(
  worldState?: WorldLedger | null
): AmbientKind | null {
  if (!worldState) return null;
  const weather = typeof worldState.weather === 'string' ? worldState.weather.trim() : '';
  const location = typeof worldState.location === 'string' ? worldState.location.trim() : '';
  const text = `${weather} ${location}`;
  if (!text.trim()) return null;
  for (const [kind, pattern] of AMBIENT_KEYWORDS) {
    if (pattern.test(text)) return kind;
  }
  return null;
}

/* ── 真实环境音素材（远程直链，免版税可商用） ── */

/**
 * 四种声景使用真实录制的环境音，而不是本地合成噪声：
 * 素材来自 Mixkit（https://mixkit.co/free-sound-effects/ambience/），免费授权。
 * <audio> 标签允许跨域播放，因此直接走远程直链，无需下载到本地。
 */
const AMBIENT_SOURCES: Record<AmbientKind, { url: string; title: string }> = {
  rain: {
    url: 'https://assets.mixkit.co/active_storage/sfx/1247/1247-preview.mp3',
    title: 'Long rain ambience',
  },
  fire: {
    url: 'https://assets.mixkit.co/active_storage/sfx/1330/1330-preview.mp3',
    title: 'Campfire crackles',
  },
  wind: {
    url: 'https://assets.mixkit.co/active_storage/sfx/2658/2658-preview.mp3',
    title: 'Wind blowing ambience',
  },
  tavern: {
    url: 'https://assets.mixkit.co/active_storage/sfx/444/444-preview.mp3',
    title: 'Restaurant crowd talking ambience',
  },
};

/** 循环交接前提前多久开始交叉淡化（秒），避免接缝处出现空白或重复感 */
const AMBIENT_CROSSFADE_SEC = 2.5;
/** 混音巡检间隔：跟踪播放进度并维持双声部交接 */
const AMBIENT_MIX_INTERVAL_MS = 80;

/**
 * 环境声景层：独立于 BGM 的另一条音轨，用两个 <audio> 声部做无缝循环交接。
 * 同一素材装载两份，主声部将结束时提前淡入备声部并交替换位，听感连续。
 * 无 DOM 运行时（Node 测试 / SSR）只维护状态，不抛错。
 */
class AmbientController {
  private active: HTMLAudioElement | null = null;
  private standby: HTMLAudioElement | null = null;
  private mixTimer: ReturnType<typeof setInterval> | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  /** 已停机但还在淡出中的声部：等待最终卸载，也供重复 stop 接管 */
  private pendingVoices: HTMLAudioElement[] = [];
  /** 是否处于双声部交叉淡化中 */
  private crossfading = false;
  /** 是否处于起始淡入中（此期间 tick 不覆盖音量） */
  private fadingIn = false;
  private playing = false;
  private kind: AmbientKind | null = null;
  /** 是否因切后台被挂起：回前台只恢复这种情况，不复活用户手动关掉的声景 */
  private suspended = false;
  private volume = resolveAmbientGain(
    DEFAULT_AMBIENT_PREFS.kindVolume,
    DEFAULT_AMBIENT_PREFS.masterVolume
  );

  isPlaying(): boolean {
    return this.playing;
  }

  currentKind(): AmbientKind | null {
    return this.kind;
  }

  /** 播放指定声景；同一音色重复调用只更新音量，不重建声部 */
  play(kind: AmbientKind, options: { volume?: number; fadeMs?: number } = {}): void {
    const nextVolume =
      typeof options.volume === 'number' && Number.isFinite(options.volume)
        ? clampVolume(options.volume)
        : this.volume;
    this.volume = nextVolume;

    if (this.playing && this.kind === kind) {
      this.applyVolume();
      return;
    }
    // 切换音色时先让旧声部淡出，避免硬切爆音
    this.teardown(this.playing ? 160 : 0);
    this.kind = kind;
    this.playing = true;
    this.suspended = false;

    if (typeof document === 'undefined') return; // Node / SSR：只维护状态

    this.startMix(kind, normalizeFadeMs(options.fadeMs, 0));
  }

  /** 只改环境层音量（不影响 BGM） */
  setVolume(volume: number): void {
    this.volume = clampVolume(volume);
    this.applyVolume();
  }

  stop(fadeMs = 0): void {
    const wasPlaying = this.playing;
    this.playing = false;
    this.suspended = false;
    this.kind = null;
    this.teardown(wasPlaying ? normalizeFadeMs(fadeMs, 0) : 0);
  }

  /** 切后台挂起声部，避免后台音频焦点被系统回收后 resume 报错 */
  suspend(): void {
    if (!this.playing || this.suspended) return;
    this.suspended = true;
    this.active?.pause();
    this.standby?.pause();
  }

  /** 回前台续播；声部已丢失时按原音色重建 */
  resume(): void {
    if (!this.playing || !this.suspended) return;
    this.suspended = false;
    if (!this.active) {
      const kind = this.kind;
      if (kind) this.play(kind, { volume: this.volume });
      return;
    }
    if (this.active.paused) void this.active.play().catch(() => {});
    if (this.crossfading && this.standby?.paused) {
      void this.standby.play().catch(() => {});
    }
  }

  /* ── 双声部无缝循环 ── */

  private createVoice(url: string): HTMLAudioElement | null {
    try {
      const el = new Audio();
      el.src = url;
      el.preload = 'auto';
      el.volume = 0;
      el.addEventListener('error', () => {
        // 网络或解码失败：另一声部继续，避免整层静音卡死
        console.warn('[ambient] 环境音加载失败：', url);
      });
      return el;
    } catch {
      return null;
    }
  }

  private startMix(kind: AmbientKind, fadeMs: number): void {
    const source = AMBIENT_SOURCES[kind];
    if (!source) return;

    const active = this.createVoice(source.url);
    if (!active) return;
    const standby = this.createVoice(source.url);
    this.active = active;
    if (standby) {
      this.standby = standby;
      active.loop = false;
      standby.loop = false;
    } else {
      // 极端情况下退化为单声部循环
      this.standby = null;
      active.loop = true;
    }

    // 起始音量：有淡入就从 0 渐起到目标音量
    const target = this.volume;
    this.fadingIn = fadeMs > 0;
    if (this.fadingIn) {
      active.volume = 0;
      const t0 = Date.now();
      const ramp = () => {
        if (this.active !== active) return;
        const p = clampVolume((Date.now() - t0) / fadeMs);
        active.volume = target * p;
        if (p < 1) {
          this.stopTimer = setTimeout(ramp, 50);
        } else {
          this.fadingIn = false;
        }
      };
      this.stopTimer = setTimeout(ramp, 50);
    } else {
      active.volume = target;
    }

    const kick = () => {
      if (this.active === active && active.paused && this.playing && !this.suspended) {
        void active.play().catch(() => {});
      }
    };
    active
      .play()
      .catch(() => {
        // 浏览器自动播放拦截：等首次点击页面时再解锁
        if (typeof document !== 'undefined') {
          document.addEventListener('pointerdown', kick, { once: true });
        }
      });

    if (this.mixTimer !== null) clearInterval(this.mixTimer);
    this.mixTimer = setInterval(this.tick, AMBIENT_MIX_INTERVAL_MS);
  }

  /** 巡检：未到交接区就主声部独占；进入交接区后按比例分配两个声部音量 */
  private tick = (): void => {
    if (!this.playing || this.suspended || this.fadingIn) return;
    const active = this.active;
    const standby = this.standby;
    if (!active || !standby) return;

    const duration = active.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const remain = duration - active.currentTime;

    if (!this.crossfading) {
      if (remain > AMBIENT_CROSSFADE_SEC) {
        active.volume = this.volume;
        standby.volume = 0;
        return;
      }
      this.crossfading = true;
      standby.currentTime = 0;
      standby.volume = 0;
      void standby.play().catch(() => {});
    }

    if (standby.paused && !standby.ended) {
      void standby.play().catch(() => {});
    }

    const p = clampVolume(1 - remain / AMBIENT_CROSSFADE_SEC);
    active.volume = this.volume * (1 - p);
    standby.volume = this.volume * p;

    if (remain <= 0 || active.ended) {
      // 交接完成：换位，旧声部复位待命
      const old = active;
      this.active = standby;
      this.standby = old;
      this.crossfading = false;
      old.pause();
      old.currentTime = 0;
      old.volume = 0;
    }
  };

  private applyVolume(): void {
    if (this.crossfading || this.fadingIn) return; // 交接/淡入中由 tick 按最新音量重算
    if (this.active) this.active.volume = this.volume;
  }

  /** 停掉定时器、卸载声部；可选先做一段简易淡出。重复调用会接管上次未卸载的声部 */
  private teardown(fadeMs: number): void {
    if (this.mixTimer !== null) {
      clearInterval(this.mixTimer);
      this.mixTimer = null;
    }
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    this.crossfading = false;
    this.fadingIn = false;

    // 收拢当前声部 + 上一轮淡出中暂扣的声部，避免第二次 stop 把释放定时器清掉后泄漏
    const voices: HTMLAudioElement[] = [];
    for (const el of [this.active, this.standby, ...this.pendingVoices]) {
      if (el && !voices.includes(el)) voices.push(el);
    }
    this.active = null;
    this.standby = null;
    this.pendingVoices = [];
    if (voices.length === 0) return;

    const release = () => {
      for (const el of voices) {
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
        } catch {
          /* ignore */
        }
      }
    };

    if (fadeMs <= 0) {
      release();
      return;
    }
    this.pendingVoices = voices;
    const starts = voices.map((el) => el.volume);
    const t0 = Date.now();
    const fade = () => {
      const p = clampVolume((Date.now() - t0) / fadeMs);
      voices.forEach((el, i) => {
        el.volume = starts[i] * (1 - p);
      });
      if (p < 1) {
        this.stopTimer = setTimeout(fade, 50);
      } else {
        this.pendingVoices = [];
        release();
      }
    };
    this.stopTimer = setTimeout(fade, 50);
  }
}

export const ambientPlayer = new AmbientController();
