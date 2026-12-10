import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiConfig, VoiceConfig } from '../types/index.ts';
import { formatMediaError, transcribeAudio } from '../utils/mediaClient.ts';

interface VoiceInputOptions {
  voice: VoiceConfig;
  apiConfig: ApiConfig;
  /** 识别成功后把文字交回输入框 */
  onText: (text: string) => void;
}

const MAX_SECONDS = 60;

/**
 * 按住说话的替代方案：点一下开始录，再点一下结束并转写。
 * 录音走 MediaRecorder，转写走 OpenAI 兼容的 /audio/transcriptions。
 */
export function useVoiceInput({ voice, apiConfig, onText }: VoiceInputOptions) {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const configRef = useRef({ voice, apiConfig, onText });
  useEffect(() => {
    configRef.current = { voice, apiConfig, onText };
  }, [voice, apiConfig, onText]);

  const ref = useRef<{
    recorder: MediaRecorder | null;
    stream: MediaStream | null;
    chunks: Blob[];
    timer: number | null;
    startedAt: number;
    cancelled: boolean;
  }>({
    recorder: null,
    stream: null,
    chunks: [],
    timer: null,
    startedAt: 0,
    cancelled: false,
  });

  const release = useCallback(() => {
    if (ref.current.timer !== null) {
      window.clearInterval(ref.current.timer);
      ref.current.timer = null;
    }
    ref.current.stream?.getTracks().forEach((track) => track.stop());
    ref.current.stream = null;
    ref.current.recorder = null;
    setRecording(false);
  }, []);

  const finish = useCallback(async () => {
    const chunks = ref.current.chunks;
    ref.current.chunks = [];
    const cancelled = ref.current.cancelled;
    release();
    if (cancelled) return;

    const type = chunks[0]?.type || 'audio/webm';
    const blob = new Blob(chunks, { type });
    if (blob.size < 1200) {
      setError('没录到声音：靠近麦克风，说完再点一次结束');
      return;
    }

    setTranscribing(true);
    setError(null);
    try {
      const text = await transcribeAudio({
        voice: configRef.current.voice,
        apiConfig: configRef.current.apiConfig,
        blob,
      });
      if (!text) {
        setError('没有识别出文字，再说清楚一点，或换一个安静些的环境');
        return;
      }
      configRef.current.onText(text);
    } catch (err) {
      const friendly = formatMediaError(err, 'stt');
      setError(`${friendly.title}：${friendly.hint}`);
    } finally {
      setTranscribing(false);
    }
  }, [release]);

  const start = useCallback(async () => {
    if (ref.current.recorder || transcribing) return;
    setError(null);

    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('当前浏览器不支持录音，建议用最新版 Chrome / Edge');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const preferred = 'audio/webm;codecs=opus';
      const mimeType =
        typeof MediaRecorder.isTypeSupported === 'function' &&
        MediaRecorder.isTypeSupported(preferred)
          ? preferred
          : '';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);

      ref.current.stream = stream;
      ref.current.chunks = [];
      ref.current.cancelled = false;
      ref.current.recorder = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) ref.current.chunks.push(event.data);
      };
      recorder.onstop = () => {
        void finish();
      };
      recorder.start(200);

      ref.current.startedAt = Date.now();
      ref.current.timer = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - ref.current.startedAt) / 1000);
        setSeconds(elapsed);
        if (elapsed >= MAX_SECONDS && ref.current.recorder?.state === 'recording') {
          // 到上限自动结束，接着走转写，别让用户一直录下去
          ref.current.recorder.stop();
        }
      }, 500);

      setSeconds(0);
      setRecording(true);
    } catch (err) {
      const dom = err as DOMException;
      setError(
        dom?.name === 'NotAllowedError'
          ? '麦克风权限被拒绝：点地址栏左侧的图标允许麦克风后重试'
          : `打不开麦克风：${dom?.message || '未知错误'}`
      );
    }
  }, [finish, transcribing]);

  const stop = useCallback(() => {
    ref.current.cancelled = false;
    const recorder = ref.current.recorder;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else release();
  }, [release]);

  const cancel = useCallback(() => {
    ref.current.cancelled = true;
    const recorder = ref.current.recorder;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else release();
  }, [release]);

  useEffect(() => {
    // 录音状态都放在同一个 ref 对象里，卸载时取一次引用即可拿到最新字段
    const state = ref.current;
    return () => {
      state.cancelled = true;
      if (state.timer !== null) window.clearInterval(state.timer);
      state.stream?.getTracks().forEach((track) => track.stop());
      if (state.recorder && state.recorder.state !== 'inactive') {
        state.recorder.onstop = null;
        state.recorder.stop();
      }
    };
  }, []);

  return {
    recording,
    transcribing,
    seconds,
    error,
    start,
    stop,
    cancel,
    dismissError: () => setError(null),
  };
}
