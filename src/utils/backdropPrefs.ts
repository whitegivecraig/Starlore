export interface BackdropConfig {
  /** PC / 4:3 横屏专用背景素材（data URL 或图片 URL） */
  landscapeUrl?: string;
  /** 手机 / 9:20 竖屏专用背景素材（data URL 或图片 URL） */
  portraitUrl?: string;
  /** 通用兜底背景素材 */
  fallbackUrl?: string;
  /** 主题底色遮罩不透明度（百分比 35~94，默认 82） */
  overlayOpacity: number;
  /** 背景高斯模糊像素（0~16，默认 4） */
  blurPx: number;
}

export const BACKDROP_STORAGE_KEY = 'starlore.backdrop.v1';
export const BACKDROP_CHANGE_EVENT = 'starlore-backdrop-change';

export const DEFAULT_BACKDROP_CONFIG: BackdropConfig = {
  overlayOpacity: 82,
  blurPx: 4,
};

export function clampBackdropConfig(raw: Partial<BackdropConfig> | null | undefined): BackdropConfig {
  const opacityRaw = typeof raw?.overlayOpacity === 'number' && Number.isFinite(raw.overlayOpacity)
    ? Math.round(raw.overlayOpacity)
    : DEFAULT_BACKDROP_CONFIG.overlayOpacity;
  const blurRaw = typeof raw?.blurPx === 'number' && Number.isFinite(raw.blurPx)
    ? Math.round(raw.blurPx)
    : DEFAULT_BACKDROP_CONFIG.blurPx;

  const cleanUrl = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

  return {
    landscapeUrl: cleanUrl(raw?.landscapeUrl),
    portraitUrl: cleanUrl(raw?.portraitUrl),
    fallbackUrl: cleanUrl(raw?.fallbackUrl),
    overlayOpacity: Math.min(94, Math.max(35, opacityRaw)),
    blurPx: Math.min(16, Math.max(0, blurRaw)),
  };
}

/**
 * 按当前视口宽高比挑选最匹配的背景素材：
 * - PC / 4:3 等横屏（width >= height）：优先 landscapeUrl → fallbackUrl → portraitUrl
 * - 手机 / 9:20 等竖屏（width < height）：优先 portraitUrl → fallbackUrl → landscapeUrl
 */
export function resolveBackdropUrl(
  config: BackdropConfig,
  viewportWidth: number,
  viewportHeight: number
): string | undefined {
  const isLandscape = viewportWidth >= viewportHeight;
  if (isLandscape) {
    return config.landscapeUrl || config.fallbackUrl || config.portraitUrl;
  }
  return config.portraitUrl || config.fallbackUrl || config.landscapeUrl;
}

export function readBackdropConfig(): BackdropConfig {
  if (typeof window === 'undefined') return DEFAULT_BACKDROP_CONFIG;
  try {
    const raw = window.localStorage.getItem(BACKDROP_STORAGE_KEY);
    if (!raw) return DEFAULT_BACKDROP_CONFIG;
    return clampBackdropConfig(JSON.parse(raw) as Partial<BackdropConfig>);
  } catch {
    return DEFAULT_BACKDROP_CONFIG;
  }
}

export function trySaveBackdropConfig(next: BackdropConfig): {
  config: BackdropConfig;
  persisted: boolean;
} {
  const normalized = clampBackdropConfig(next);
  let persisted = true;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(BACKDROP_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      persisted = false;
    }
    window.dispatchEvent(new CustomEvent(BACKDROP_CHANGE_EVENT, { detail: normalized }));
  }
  return { config: normalized, persisted };
}

export function saveBackdropConfig(next: BackdropConfig): BackdropConfig {
  return trySaveBackdropConfig(next).config;
}
