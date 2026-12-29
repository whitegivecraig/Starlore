/**
 * 轻量触觉反馈：Android 走原生桥 View.performHapticFeedback（无需额外权限），
 * Web / 桌面端降级为极短 navigator.vibrate，不支持时静默 no-op。
 */
export type HapticKind = 'light' | 'medium' | 'heavy' | 'success' | 'warning';

interface StarloreAndroidHapticBridge {
  haptic?: (kind: string) => void;
}

export function haptic(kind: HapticKind = 'light'): void {
  if (typeof window === 'undefined') return;
  const bridge = (window as unknown as { StarloreAndroid?: StarloreAndroidHapticBridge })
    .StarloreAndroid;
  try {
    if (typeof bridge?.haptic === 'function') {
      bridge.haptic(kind);
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(kind === 'light' ? 8 : kind === 'medium' ? 15 : 25);
    }
  } catch {
    /* 触觉只是增强，失败静默 */
  }
}