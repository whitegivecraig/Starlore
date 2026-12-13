import { useCallback, useEffect, useRef, useState } from 'react';
import { resolveTheaterBeat, THEATER_BEAT_LABELS } from '../../utils/directorEngine.ts';

interface UseTheaterAutoPlayOptions {
  sessionId: string;
  isStreaming: boolean;
  speakingId: string | null;
  speechLoadingId: string | null;
  stepTheaterTurn: (directorGoal?: string, preferredSpeakerId?: string) => Promise<boolean>;
}

export function useTheaterAutoPlay({
  sessionId,
  isStreaming,
  speakingId,
  speechLoadingId,
  stepTheaterTurn,
}: UseTheaterAutoPlayOptions) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ sessionId: string; remaining: number }>({
    sessionId: '',
    remaining: 0,
  });
  const [total, setTotal] = useState(5);
  const [goal, setGoal] = useState('');
  const [delaySec, setDelaySec] = useState(2);
  const [speakerId, setSpeakerId] = useState('auto');

  const remaining = state.sessionId === sessionId ? state.remaining : 0;

  const setRemaining = useCallback(
    (updater: number | ((prev: number) => number)) => {
      setState((prev) => {
        const cur = prev.sessionId === sessionId ? prev.remaining : 0;
        const next = typeof updater === 'function' ? updater(cur) : updater;
        const normalized = next === -1 ? -1 : Math.max(0, next);
        return { sessionId, remaining: normalized };
      });
    },
    [sessionId]
  );

  const stepRef = useRef(stepTheaterTurn);
  const infiniteTurnRef = useRef(0);
  useEffect(() => {
    stepRef.current = stepTheaterTurn;
  });

  useEffect(() => {
    infiniteTurnRef.current = 0;
  }, [sessionId]);

  useEffect(() => {
    if (remaining === 0) {
      infiniteTurnRef.current = 0;
      return;
    }
    if (isStreaming || speakingId || speechLoadingId) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const turnIdx =
          total > 0 ? Math.max(0, total - remaining) : infiniteTurnRef.current;
        const beat = resolveTheaterBeat(turnIdx, total > 0 ? total : undefined);
        const beatDirective = `[节奏阶段：${THEATER_BEAT_LABELS[beat.phase]}] ${beat.prompt}`;
        const combinedGoal = goal.trim() ? `${goal.trim()}\n${beatDirective}` : beatDirective;
        const ok = await stepRef.current(combinedGoal, speakerId);
        if (cancelled) return;
        if (!ok) {
          setRemaining(0);
        } else {
          if (remaining === -1) infiniteTurnRef.current += 1;
          setRemaining((r) => (r === -1 ? -1 : Math.max(0, r - 1)));
        }
      })();
    }, Math.max(0, delaySec) * 1000);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    sessionId,
    remaining,
    total,
    goal,
    delaySec,
    speakerId,
    isStreaming,
    speakingId,
    speechLoadingId,
    setRemaining,
  ]);

  const stopIfRunning = useCallback(() => {
    if (remaining !== 0) setRemaining(0);
  }, [remaining, setRemaining]);

  return {
    open,
    setOpen,
    remaining,
    total,
    setTotal,
    goal,
    setGoal,
    delaySec,
    setDelaySec,
    speakerId,
    setSpeakerId,
    start: () => setRemaining(total),
    stop: () => setRemaining(0),
    stopIfRunning,
  };
}
