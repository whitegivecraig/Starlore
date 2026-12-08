/**
 * 轻量 BGM / 氛围音播放器：
 * - 若角色或世界书配置了 bgmUrl，优先循环播放该音频地址；
 * - 否则使用 Web Audio API 合成极轻柔的环境和弦氛围音（零外部资源依赖）。
 */

class BgmController {
  private audio: HTMLAudioElement | null = null;
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private oscs: OscillatorNode[] = [];
  private playing = false;
  private currentUrl = '';

  isPlaying(): boolean {
    return this.playing;
  }

  start(url?: string): void {
    const cleanUrl = (url || '').trim();
    if (this.playing && this.currentUrl === cleanUrl) return;
    this.stop();
    this.currentUrl = cleanUrl;
    this.playing = true;

    if (cleanUrl) {
      try {
        const el = new Audio(cleanUrl);
        el.loop = true;
        el.volume = 0.25;
        void el.play().catch(() => {
          this.startAmbientSynth();
        });
        this.audio = el;
        return;
      } catch {
        // 退回内置合成氛围音
      }
    }
    this.startAmbientSynth();
  }

  private startAmbientSynth(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.028, ctx.currentTime + 1.5);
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
  }

  stop(): void {
    this.playing = false;
    this.currentUrl = '';
    if (this.audio) {
      this.audio.pause();
      this.audio.src = '';
      this.audio = null;
    }
    if (this.oscs.length > 0) {
      for (const osc of this.oscs) {
        try {
          osc.stop();
          osc.disconnect();
        } catch {
          /* ignore */
        }
      }
      this.oscs = [];
    }
    if (this.gain) {
      this.gain.disconnect();
      this.gain = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

export const bgmPlayer = new BgmController();
