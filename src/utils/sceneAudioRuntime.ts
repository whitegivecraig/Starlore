/**
 * 场景音频播放器的按需加载入口
 *
 * `bgmPlayer.ts` 里的两个 WebAudio 控制器（BGM 淡入淡出 + 环境声双声部交接）体积不小，
 * 而绝大多数会话根本不开音频。这里做一个极薄的门面：
 * - 首屏只同步读偏好、算曲目（`sceneAudioPrefs.ts`，纯逻辑）；
 * - 真正需要发声时才 `import()` 播放器；用户从不开启音频就永远不下载；
 * - `withSceneAudio` 只在已经加载过（或正被加载）时才执行，避免「清理函数把模块拽下来」。
 */

type SceneAudioModule = typeof import('./bgmPlayer.ts');

let modulePromise: Promise<SceneAudioModule> | null = null;
let loaded = false;

export function isSceneAudioLoaded(): boolean {
  return loaded;
}

/** 加载播放器模块（同一份 Promise，重复调用不加倍下载） */
export function loadSceneAudio(): Promise<SceneAudioModule> {
  modulePromise ??= import('./bgmPlayer.ts').then((mod) => {
    loaded = true;
    return mod;
  });
  return modulePromise;
}

/**
 * 仅在播放器已经（或正在）加载时执行动作：
 * 用于卸载 / 前后台切换这类「本来就不该触发下载」的路径。
 */
export function withSceneAudio(action: (mod: SceneAudioModule) => void): void {
  if (!modulePromise) return;
  void modulePromise.then(action, () => undefined);
}