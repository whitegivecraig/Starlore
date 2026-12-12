/**
 * 音频前后台开关：visibilitychange / pagehide / pageshow 可能重复触发，
 * 用一层小状态机保证「挂起只做一次、恢复只做一次」，并且只恢复用户原本开着的音层。
 */

export interface AudioVisibilityGate {
  /** 用户当前是否希望这一层发声（BGM 开关 / 声景开关） */
  setActive(active: boolean): void;
  /** 处理一次可见性变化；hidden=true 表示切到后台 */
  handle(hidden: boolean): void;
  isSuspended(): boolean;
}

export function createAudioVisibilityGate(hooks: {
  onSuspend: () => void;
  onResume: () => void;
}): AudioVisibilityGate {
  let active = false;
  let suspended = false;
  return {
    setActive(next: boolean) {
      active = next;
    },
    handle(hidden: boolean) {
      if (hidden) {
        if (active && !suspended) {
          suspended = true;
          hooks.onSuspend();
        }
        return;
      }
      if (!suspended) return;
      suspended = false;
      // 后台期间用户手动关掉了这一层：回来不要替他把声音打开
      if (active) hooks.onResume();
    },
    isSuspended() {
      return suspended;
    },
  };
}
