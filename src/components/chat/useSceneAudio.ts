import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Character, Worldbook, WorldLedger } from '../../types/index.ts';
import { createAudioVisibilityGate } from '../../utils/audioLifecycle.ts';
import {
  AMBIENT_CHANGE_EVENT,
  readAmbientPrefs,
  resolveAmbientGain,
  resolveAmbientKindFromWorldState,
  resolveSceneBgmUrl,
  type AmbientPrefs,
} from '../../utils/sceneAudioPrefs.ts';
import { isSceneAudioLoaded, loadSceneAudio, withSceneAudio } from '../../utils/sceneAudioRuntime.ts';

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
 * 音频播放器走按需加载（`sceneAudioRuntime`）：首屏只算「该放哪首曲」，
 * 用户真的开启 BGM / 声景时才下载播放器模块；关闭与卸载路径不会反向触发下载。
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
    if (!bgmOn) return;
    void loadSceneAudio().then((mod) => mod.bgmPlayer.crossfade(activeBgmUrl));
  }, [bgmOn, activeBgmUrl]);

  useEffect(() => () => withSceneAudio((mod) => mod.bgmPlayer.stop()), []);

  const toggleBgm = useCallback(() => {
    if (bgmOn) {
      withSceneAudio((mod) => mod.bgmPlayer.stop());
      setBgmOn(false);
      return;
    }
    setBgmOn(true);
    void loadSceneAudio().then((mod) => mod.bgmPlayer.start(activeBgmUrl));
  }, [bgmOn, activeBgmUrl]);

  const [ambientPrefs, setAmbientPrefs] = useState<AmbientPrefs>(() => readAmbientPrefs());
  useEffect(() => {
    const sync = () => setAmbientPrefs(readAmbientPrefs());
    window.addEventListener(AMBIENT_CHANGE_EVENT, sync);
    return () => window.removeEventListener(AMBIENT_CHANGE_EVENT, sync);
  }, []);

  useEffect(() => {
    if (!ambientPrefs.enabled) {
      withSceneAudio((mod) => mod.ambientPlayer.stop());
      return;
    }
    const kind = resolveAmbientKindFromWorldState(worldState) ?? ambientPrefs.kind;
    const volume = resolveAmbientGain(ambientPrefs.kindVolume, ambientPrefs.masterVolume);
    void loadSceneAudio().then((mod) => mod.ambientPlayer.play(kind, { volume }));
  }, [ambientPrefs, worldState]);

  useEffect(() => () => withSceneAudio((mod) => mod.ambientPlayer.stop()), []);

  const audioIntentRef = useRef({ bgm: bgmOn, ambient: ambientPrefs.enabled });
  useEffect(() => {
    audioIntentRef.current = { bgm: bgmOn, ambient: ambientPrefs.enabled };
  }, [bgmOn, ambientPrefs.enabled]);

  useEffect(() => {
    const bgmGate = createAudioVisibilityGate({
      onSuspend: () => withSceneAudio((mod) => mod.bgmPlayer.suspend()),
      onResume: () => withSceneAudio((mod) => mod.bgmPlayer.resume()),
    });
    const ambientGate = createAudioVisibilityGate({
      onSuspend: () => withSceneAudio((mod) => mod.ambientPlayer.suspend()),
      onResume: () => withSceneAudio((mod) => mod.ambientPlayer.resume()),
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

  /** 播放器是否已加载：设置面板等调用方可用它决定要不要显示「首次播放会加载音频」 */
  return { bgmOn, toggleBgm, activeBgmUrl, sceneAudioLoaded: isSceneAudioLoaded() };
}