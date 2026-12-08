/**
 * 应用内版本检查与更新引导（非静默）：
 * - 优先请求个人镜像站的 version.json（若配置了 VITE_UPDATE_URL），失败则回退到 GitHub Releases API；
 * - 同一版本号仅在首次检测到时自动弹出一次提醒，用户关闭后写入 localStorage 不再打扰；
 * - 支持在「设置 → 模型与数据」里随时手动检查更新。
 */

export type ClientPlatform = 'windows' | 'android' | 'web';

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  notes: string;
  releaseUrl: string;
  downloadUrl: string;
  platform: ClientPlatform;
  source: 'mirror' | 'github';
}

const GITHUB_LATEST_URL = 'https://api.github.com/repos/whitegivecraig/textai/releases/latest';
const SEEN_VERSION_KEY = 'starlore.seenUpdateVersion';

export function getAppVersion(): string {
  return typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : '0.2.0';
}

export function normalizeVersion(v: string): string {
  return v.trim().replace(/^v/i, '').split('-')[0] || '0.0.0';
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = normalizeVersion(a)
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = normalizeVersion(b)
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function detectClientPlatform(): ClientPlatform {
  if (typeof navigator === 'undefined') return 'web';
  const ua = navigator.userAgent.toLowerCase();
  const isTauri =
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
  if (ua.includes('android')) return 'android';
  if (isTauri && ua.includes('windows')) return 'windows';
  return 'web';
}

export function shouldAutoShowUpdate(latestVersion: string): boolean {
  try {
    const seen = localStorage.getItem(SEEN_VERSION_KEY);
    if (!seen) return true;
    return compareSemver(latestVersion, seen) > 0;
  } catch {
    return true;
  }
}

export function markUpdateSeen(latestVersion: string): void {
  try {
    localStorage.setItem(SEEN_VERSION_KEY, normalizeVersion(latestVersion));
  } catch {
    /* ignore */
  }
}

export function parseUpdatePayload(
  raw: unknown,
  currentVersion: string,
  platform: ClientPlatform,
  source: 'mirror' | 'github'
): UpdateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  // 1. 自定义镜像清单格式 ({ version, notes, releaseUrl, assets: { windowsExe, windowsSetup, androidApk, webZip } })
  if (typeof obj.version === 'string') {
    const latestVersion = normalizeVersion(obj.version);
    const releaseUrl =
      typeof obj.releaseUrl === 'string' && obj.releaseUrl
        ? obj.releaseUrl
        : 'https://github.com/whitegivecraig/textai/releases/latest';
    const assets = (obj.assets && typeof obj.assets === 'object' ? obj.assets : {}) as Record<
      string,
      unknown
    >;
    const pick = (k: string) => (typeof assets[k] === 'string' ? (assets[k] as string) : '');
    let downloadUrl = releaseUrl;
    if (platform === 'android') downloadUrl = pick('androidApk') || releaseUrl;
    else if (platform === 'windows') {
      downloadUrl = pick('windowsSetup') || pick('windowsExe') || releaseUrl;
    } else {
      downloadUrl = pick('webUrl') || releaseUrl;
    }
    return {
      currentVersion,
      latestVersion,
      hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
      notes: typeof obj.notes === 'string' ? obj.notes : '',
      releaseUrl,
      downloadUrl,
      platform,
      source,
    };
  }

  // 2. GitHub Releases API 格式
  if (typeof obj.tag_name === 'string') {
    const latestVersion = normalizeVersion(obj.tag_name);
    const releaseUrl =
      typeof obj.html_url === 'string' && obj.html_url
        ? obj.html_url
        : 'https://github.com/whitegivecraig/textai/releases/latest';
    const assets = Array.isArray(obj.assets)
      ? (obj.assets as Array<{ name?: string; browser_download_url?: string }>)
      : [];
    const findAsset = (re: RegExp) =>
      assets.find((a) => typeof a?.name === 'string' && re.test(a.name))?.browser_download_url || '';

    let downloadUrl = releaseUrl;
    if (platform === 'android') {
      downloadUrl = findAsset(/\.apk$/i) || releaseUrl;
    } else if (platform === 'windows') {
      downloadUrl = findAsset(/setup.*\.exe$/i) || findAsset(/\.exe$/i) || releaseUrl;
    }

    return {
      currentVersion,
      latestVersion,
      hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
      notes: typeof obj.body === 'string' ? obj.body : '',
      releaseUrl,
      downloadUrl,
      platform,
      source,
    };
  }

  return null;
}

async function fetchJsonWithTimeout(url: string, timeoutMs: number): Promise<unknown> {
  const signal =
    typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  const res = await fetch(url, { signal, cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function checkForAppUpdate(options?: {
  mirrorUrl?: string;
  currentVersion?: string;
}): Promise<UpdateInfo | null> {
  const currentVersion = options?.currentVersion ?? getAppVersion();
  const platform = detectClientPlatform();
  const envMirror =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_UPDATE_URL
      ? String(import.meta.env.VITE_UPDATE_URL).trim()
      : '';
  const mirrorUrl = (options?.mirrorUrl ?? envMirror).trim();

  if (mirrorUrl) {
    try {
      const data = await fetchJsonWithTimeout(mirrorUrl, 4000);
      const parsed = parseUpdatePayload(data, currentVersion, platform, 'mirror');
      if (parsed) return parsed;
    } catch {
      // 镜像站不可达时自动回退到 GitHub Releases
    }
  }

  try {
    const data = await fetchJsonWithTimeout(GITHUB_LATEST_URL, 6000);
    return parseUpdatePayload(data, currentVersion, platform, 'github');
  } catch {
    return null;
  }
}
