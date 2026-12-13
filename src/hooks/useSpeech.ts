import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiConfig, MediaConfig, VoiceProfile } from '../types/index.ts';
import {
  formatMediaError,
  pickBrowserVoice,
  splitForSpeech,
  stripForSpeech,
  synthesizeSpeech,
} from '../utils/mediaClient.ts';

/** 一条消息该用什么声音念：来自角色卡推断，手填的音色优先于推断结果 */
export interface SpeechProfile {
  voice?: string;
  speed?: number;
  direction?: string;
  gender?: VoiceProfile['gender'];
  age?: VoiceProfile['age'];
}

interface SpeakParams {
  /** 通常传消息 id，用来在按钮上显示「正在读这条 / 正在合成」 */
  id: string;
  text: string;
  /** 角色的声音设定；不传则完全用全局默认 */
  profile?: SpeechProfile | null;
}

interface SpeechRun {
  key: number;
  cancelled: boolean;
  controller: AbortController | null;
  audio: HTMLAudioElement | null;
  urls: string[];
  /** 取消时把「等待播放结束」的 Promise 解开，避免循环卡死 */
  resolveAudio: (() => void) | null;
  /** 因切后台暂停了远端音频：回前台从原位置继续 */
  pausedByBackground: boolean;
  /** 因切后台暂停了系统语音：回前台 resume */
  synthPausedByBackground: boolean;
}

function createRun(key: number): SpeechRun {
  return {
    key,
    cancelled: false,
    controller: null,
    audio: null,
    urls: [],
    resolveAudio: null,
    pausedByBackground: false,
    synthPausedByBackground: false,
  };
}

/** SpeechSynthesisErrorEvent.error 都是协议里的英文串，翻成人话再给用户看 */
const SPEECH_ERROR_HINTS: Record<string, string> = {
  'not-allowed': '浏览器拦下了这次朗读，点一下消息下方的喇叭按钮再试',
  'audio-busy': '音频设备正被占用，稍等一下再试',
  'audio-hardware': '没找到可用的扬声器或耳机',
  'synthesis-failed': '系统语音合成失败，可到设置里换个音色',
  'synthesis-unavailable': '系统里没有可用的语音引擎，建议改用接口朗读',
  'language-unavailable': '系统语音不支持中文，到系统设置里装个中文语音包',
  'voice-unavailable': '这个音色在这台设备上不可用，到设置里换一个',
  network: '系统语音需要联网，检查一下网络',
};

const speechErrorHint = (code: string) => SPEECH_ERROR_HINTS[code] ?? code;

function playUrl(url: string, run: SpeechRun): Promise<void> {
  return new Promise((resolve, reject) => {
    const audio = new Audio(url);
    run.audio = audio;

    const settle = () => {
      run.resolveAudio = null;
      run.audio = null;
    };
    run.resolveAudio = () => {
      audio.pause();
      audio.src = '';
      settle();
      resolve();
    };
    audio.onended = () => {
      settle();
      resolve();
    };
    audio.onerror = () => {
      settle();
      reject(new Error('音频播放失败'));
    };
    audio.play().catch((err) => {
      settle();
      reject(err);
    });
  });
}

/**
 * 朗读当前剧情：
 * - browser：直接用系统语音，零配置、离线可用
 * - openai：走 /audio/speech，按句分块合成，第一句最快出声
 * 同一时间只允许一条在播，切换/停止会中断请求与播放。
 */
export function useSpeech(mediaConfig: MediaConfig, apiConfig: ApiConfig) {
  const configRef = useRef({ mediaConfig, apiConfig });
  useEffect(() => {
    configRef.current = { mediaConfig, apiConfig };
  }, [mediaConfig, apiConfig]);

  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const runRef = useRef<SpeechRun>(createRun(0));

  const cleanup = useCallback(() => {
    const run = runRef.current;
    run.cancelled = true;
    run.controller?.abort();
    run.controller = null;
    if (run.audio) {
      run.audio.pause();
      run.audio.src = '';
      run.audio = null;
    }
    run.resolveAudio?.();
    run.resolveAudio = null;
    run.urls.forEach((url) => URL.revokeObjectURL(url));
    run.urls = [];
  }, []);

  const stop = useCallback(() => {
    cleanup();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingId(null);
    setLoadingId(null);
  }, [cleanup]);

  const speak = useCallback(
    async ({ id, text, profile }: SpeakParams) => {
      const clean = stripForSpeech(text).slice(0, 4000);
      if (!clean) return;

      stop();
      setError(null);

      const current = configRef.current;
      const voice = current.mediaConfig.voice;
      const key = runRef.current.key + 1;
      const run = createRun(key);
      runRef.current = run;
      const voiceName = profile?.voice || voice.ttsVoice;
      const speed = profile?.speed ?? voice.ttsSpeed ?? 1;

      if (voice.ttsProvider === 'browser') {
        if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
          setError('当前浏览器不支持系统语音，请在设置里改用 OpenAI 兼容的语音接口');
          return;
        }
        setSpeakingId(id);
        const utterance = new SpeechSynthesisUtterance(clean);
        const picked = pickBrowserVoice(voiceName, profile ?? undefined);
        if (picked) {
          utterance.voice = picked;
          utterance.lang = picked.lang;
        } else {
          utterance.lang = 'zh-CN';
        }
        utterance.rate = Math.min(2, Math.max(0.5, speed));
        // 系统语音没有「演绎」能力，用音高粗略补一点年龄感
        utterance.pitch =
          profile?.age === 'child' ? 1.15 : profile?.age === 'old' ? 0.9 : 1;
        utterance.onend = () => {
          if (runRef.current.key === key) setSpeakingId(null);
        };
        utterance.onerror = (event) => {
          if (runRef.current.key !== key) return;
          setSpeakingId(null);
          if (event.error === 'canceled' || event.error === 'interrupted') return;
          setError(`系统语音朗读失败：${speechErrorHint(event.error)}`);
        };
        window.speechSynthesis.speak(utterance);
        return;
      }

      const chunks = splitForSpeech(clean);
      if (chunks.length === 0) return;

      const controller = new AbortController();
      run.controller = controller;
      setLoadingId(id);

      try {
        const synth = (chunkText: string) =>
          synthesizeSpeech({
            voice,
            apiConfig: current.apiConfig,
            text: chunkText,
            voiceName,
            direction: profile?.direction,
            speed,
            gender: profile?.gender,
            signal: controller.signal,
          });

        // 流水线预合成：播放第 i 句的同时提前合成第 i+1 句，消除句间卡顿停顿
        let nextPromise: Promise<string> | null = synth(chunks[0]);
        const releaseDanglingPromise = (p: Promise<string> | null) => {
          if (!p) return;
          void p.then(
            (u) => {
              if (!run.urls.includes(u)) URL.revokeObjectURL(u);
            },
            () => {}
          );
        };

        try {
          for (let i = 0; i < chunks.length; i += 1) {
            if (run.cancelled || controller.signal.aborted || !nextPromise) return;
            const currentPromise = nextPromise;
            nextPromise = null;
            const url = await currentPromise;
            if (run.cancelled || controller.signal.aborted) {
              URL.revokeObjectURL(url);
              return;
            }
            run.urls.push(url);

            // 当前句开始播放前，立即预拉取下一句（若后续失败，会在下一轮 await 时捕获）
            nextPromise = i + 1 < chunks.length ? synth(chunks[i + 1]) : null;
            // 防止未被下一轮 await 前出现 unhandledRejection
            nextPromise?.catch(() => {});

            if (i === 0) {
              setLoadingId(null);
              setSpeakingId(id);
            }
            await playUrl(url, run);
          }
        } finally {
          releaseDanglingPromise(nextPromise);
        }
      } catch (err) {
        if (run.cancelled || controller.signal.aborted) return;
        if ((err as Error)?.name === 'AbortError') return;
        const friendly = formatMediaError(err, 'tts');
        setError(`${friendly.title}：${friendly.hint}`);
      } finally {
        if (runRef.current.key === key) {
          setSpeakingId(null);
          setLoadingId(null);
        }
      }
    },
    [stop]
  );

  useEffect(() => stop, [stop]);

  /**
   * 手机切到后台时，Android WebView 会抢占音频焦点。
   * 主动暂停再恢复，比让系统硬打断更稳；恢复失败就停掉本次朗读，
   * 避免 UI 卡在「正在朗读」而实际没声音。
   */
  useEffect(() => {
    if (typeof document === 'undefined') return;

    const handleVisibility = () => {
      const visible = document.visibilityState !== 'hidden';
      const run = runRef.current;

      if (!visible) {
        if (run.audio && !run.audio.paused) {
          try {
            run.audio.pause();
            run.pausedByBackground = true;
          } catch {
            /* ignore */
          }
        }
        if (
          typeof window !== 'undefined' &&
          'speechSynthesis' in window &&
          window.speechSynthesis.speaking &&
          !window.speechSynthesis.paused
        ) {
          try {
            window.speechSynthesis.pause();
            run.synthPausedByBackground = true;
          } catch {
            /* ignore */
          }
        }
        return;
      }

      if (run.pausedByBackground && run.audio) {
        run.pausedByBackground = false;
        run.audio.play().catch(() => {
          if (runRef.current.key === run.key) stop();
        });
      }

      if (run.synthPausedByBackground) {
        run.synthPausedByBackground = false;
        try {
          window.speechSynthesis.resume();
        } catch {
          /* ignore */
        }
        // WebView 后台打断后可能出现「paused 已复位但引擎没出声」的幽灵状态
        const key = run.key;
        window.setTimeout(() => {
          if (runRef.current.key !== key) return;
          if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
          if (!window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
            setSpeakingId(null);
          }
        }, 1200);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [stop]);

  return {
    speak,
    stop,
    speakingId,
    loadingId,
    error,
    dismissError: () => setError(null),
  };
}
