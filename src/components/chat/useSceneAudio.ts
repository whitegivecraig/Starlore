import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Character, Worldbook, WorldLedger } from '../../types/index.ts';
import { createAudioVisibilityGate } from '../../utils/audioLifecycle.ts';
import {
  AMBIENT_CHANGE_EVENT,
  ambientPlayer,
  bgmPlayer,
  readAmbientPrefs,
  resolveAmbientGain,
  resolveAmbientKindFromWorldState,
  resolveSceneBgmUrl,
  type AmbientPrefs,
} from '../../utils/bgmPlayer.ts';

interface UseSceneAudioOptions {
  worldState?: WorldLedger;
  character: Character;
  worldbook?: Worldbook;
  /** 当前好感度情绪：决定优先用角色专属曲还是世界观曲 */
  mood: string;
}

/**
 * 场景音频：BGM 与声景 2.0 两条独立音轨 + 前后台闸门。
 *
 * 后台挂起、回前台只恢复原本在播的层；部分 Android WebView 只稳定触发 pagehide/pageshow，
 * 因此两个入口都接。监听只挂一次，开关状态从 ref 读取，避免反复重挂。
 */
export function useSceneAudio({ worldState, character, worldbook, mood }: UseSceneAudioOptions) {
  const [bgmOn, setBgmOn] = useState(false);

  const activeBgmUrl = useMemo(
    () => resolveSceneBgmUrl(worldState, character, worldbook, mood) || undefined,
    [worldState, character, worldbook, mood]
  );

  useEffect(() => {
    if (bgmOn) {
      void bgmPlayer.crossfade(activeBgmUrl);
    }
  }, [bgmOn, activeBgmUrl]);

  useEffect(() => () => bgmPlayer.stop(), []);

  const toggleBgm = useCallback(() => {
    if (bgmOn) {
      bgmPlayer.stop();
      setBgmOn(false);
      return;
    }
    bgmPlayer.start(activeBgmUrl);
    setBgmOn(true);
  }, [bgmOn, activeBgmUrl]);

  const [ambientPrefs, setAmbientPrefs] = useState<AmbientPrefs>(() => readAmbientPrefs());
  useEffect(() => {
    const sync = () => setAmbientPrefs(readAmbientPrefs());
    window.addEventListener(AMBIENT_CHANGE_EVENT, sync);
    return () => window.removeEventListener(AMBIENT_CHANGE_EVENT, sync);
  }, []);

  useEffect(() => {
    if (!ambientPrefs.enabled) {
      ambientPlayer.stop();
      return;
    }
    const kind = resolveAmbientKindFromWorldState(worldState) ?? ambientPrefs.kind;
    ambientPlayer.play(kind, {
      volume: resolveAmbientGain(ambientPrefs.kindVolume, ambientPrefs.masterVolume),
    });
  }, [ambientPrefs, worldState]);

  useEffect(() => () => ambientPlayer.stop(), []);

  const audioIntentRef = useRef({ bgm: bgmOn, ambient: ambientPrefs.enabled });
  useEffect(() => {
    audioIntentRef.current = { bgm: bgmOn, ambient: ambientPrefs.enabled };
  }, [bgmOn, ambientPrefs.enabled]);

  useEffect(() => {
    const bgmGate = createAudioVisibilityGate({
      onSuspend: () => bgmPlayer.suspend(),
      onResume: () => bgmPlayer.resume(),
    });
    const ambientGate = createAudioVisibilityGate({
      onSuspend: () => ambientPlayer.suspend(),
      onResume: () => ambientPlayer.resume(),
    });
    const applyVisibility = (hidden: boolean) => {
      bgmGate.setActive(audioIntentRef.current.bgm);
      ambientGate.setActive(audioIntentRef.current.ambient);
      bgmGate.handle(hidden);
      ambientGate.handle(hidden);
    };
    const onVisibilityChange = () => applyVisibility(document.visibilityState === 'hidden');
    const onPageHide = () => applyVisibility(true);
    const onPageShow = () => applyVisibility(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  return { bgmOn, toggleBgm, activeBgmUrl };
}
