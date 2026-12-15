/**
 * 应用内版本检查与更新引导（非静默）：
 * - 优先请求个人镜像站的 version.json（若配置了 VITE_UPDATE_URL），失败则回退到 GitHub Releases API；
 * - 发布方用清单里的 policy / minSupportedVersion 决定这一版是静默、提醒还是强制更新；
 * - 同一版本号仅在首次检测到时自动弹出一次提醒，用户关闭后写入 localStorage 不再打扰；
 * - 支持在「设置 → 模型与数据」里随时手动检查更新。
 */

import { nativeFetch } from './nativeHttp.ts';

export type ClientPlatform = 'windows' | 'android' | 'web';

/** 发布方对某个版本的推送意图；缺省视为 notice，避免旧清单被误判成强制 */
export type UpdatePolicy = 'silent' | 'notice' | 'force';

/**
 * 客户端最终执行档位，由 policy 与版本底线共同算出：
 * - none：无更新或已是最新
 * - silent：有更新但不主动推送，只在手动检查时出现
 * - optional：自动弹一次，可关闭
 * - forced：不可关闭，须升级（或显式延后）才能继续
 */
export type UpdateLevel = 'none' | 'silent' | 'optional' | 'forced';

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  /** 本次更新该怎么处理，UI 只认这个字段 */
  level: UpdateLevel;
  /** 清单声明的原始策略，便于关于页展示来源 */
  policy: UpdatePolicy;
  /** 强制更新时给用户看的原因，如「存档结构变更」 */
  forceHint: string;
  notes: string;
  releaseUrl: string;
  downloadUrl: string;
  platform: ClientPlatform;
  source: 'mirror' | 'github' | 'cdn';
}

const GITHUB_LATEST_URL = 'https://api.github.com/repos/whitegivecraig/textai/releases/latest';
export const GITHUB_RELEASES_PAGE = 'https://github.com/whitegivecraig/textai/releases/latest';
/** api.github.com 在部分移动网络/境内网络不可达时的兜底：jsDelivr 的仓库文件带 CORS，能直接读到版本号 */
const CDN_PACKAGE_URL = 'https://cdn.jsdelivr.net/gh/whitegivecraig/textai@main/package.json';
const SEEN_VERSION_KEY = 'starlore.seenUpdateVersion';
const SNOOZE_KEY = 'starlore.updateSnoozeUntil';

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

/**
 * 策略判定：自上而下命中即停。
 * 版本底线优先于 policy —— 某个版本可能只想轻轻提醒，但它之前的版本已经读不了新数据时，
 * 抬 minSupportedVersion 就能让老客户端自动进入强制态，不依赖每次发版都记得标 force。
 */
export function resolveUpdateLevel(
  current: string,
  latest: string,
  minSupported: string | undefined,
  policy: UpdatePolicy
): UpdateLevel {
  if (compareSemver(latest, current) <= 0) return 'none';
  if (minSupported && compareSemver(current, minSupported) < 0) return 'forced';
  if (policy === 'force') return 'forced';
  if (policy === 'silent') return 'silent';
  return 'optional';
}

/** 只接受三个已知值，其余（含拼错、旧清单缺失）一律按 notice 处理 */
export function normalizePolicy(value: unknown): UpdatePolicy {
  return value === 'force' || value === 'silent' ? value : 'notice';
}

/** GitHub Releases API 拿不到自定义字段，改为从 release body 里的 HTML 注释读取 */
const GITHUB_POLICY_RE = /<!--\s*starlore:policy=(silent|notice|force)\s*-->/i;

export function readGitHubPolicy(body: string): UpdatePolicy {
  const hit = GITHUB_POLICY_RE.exec(body);
  return hit ? normalizePolicy(hit[1].toLowerCase()) : 'notice';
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

/**
 * 强制更新的逃生口：下载源不可达时（例如国内拉不动 GitHub Releases）不能让用户被彻底锁死，
 * 允许延后再提醒，期间主界面用常驻横幅持续提示。
 * 注意只有 forced 档能走到这里，notice 档关掉就是永不再弹。
 */
export function snoozeUpdate(hours = 24): void {
  try {
    localStorage.setItem(SNOOZE_KEY, String(Date.now() + hours * 3600_000));
  } catch {
    /* ignore */
  }
}

export function isUpdateSnoozed(): boolean {
  try {
    const raw = localStorage.getItem(SNOOZE_KEY);
    if (!raw) return false;
    const until = Number(raw);
    return Number.isFinite(until) && until > Date.now();
  } catch {
    return false;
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
    const policy = normalizePolicy(obj.policy);
    const minSupported =
      typeof obj.minSupportedVersion === 'string' ? normalizeVersion(obj.minSupportedVersion) : '';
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
      level: resolveUpdateLevel(currentVersion, latestVersion, minSupported, policy),
      policy,
      forceHint: typeof obj.forceHint === 'string' ? obj.forceHint : '',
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

    // GitHub 拿不到自定义字段，策略只能从 body 的注释标记里读；读不到按 notice
    const body = typeof obj.body === 'string' ? obj.body : '';
    const policy = readGitHubPolicy(body);
    return {
      currentVersion,
      latestVersion,
      hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
      level: resolveUpdateLevel(currentVersion, latestVersion, '', policy),
      policy,
      forceHint: '',
      notes: body,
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
  const res = await nativeFetch(url, { signal, cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** 各平台的发布产物名由 release.yml 固定，拿到版本号就能拼出直链，不必再请求 API */
export function buildReleaseAssetUrl(version: string, platform: ClientPlatform): string {
  const tag = `v${normalizeVersion(version)}`;
  const base = `https://github.com/whitegivecraig/textai/releases/download/${tag}`;
  if (platform === 'android') return `${base}/Starlore-Android-arm64.apk`;
  if (platform === 'windows') return `${base}/Starlore-Setup-x64.exe`;
  return `${base}/starlore-${tag}-web.zip`;
}

/**
 * 兜底清单：CDN 上的 package.json 只有版本号，没有发布说明与自定义策略。
 * 因此按 silent 处理，避免在用户没主动检查时凭空弹更新提示。
 */
export function parseCdnPackage(
  raw: unknown,
  currentVersion: string,
  platform: ClientPlatform
): UpdateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const version = (raw as { version?: unknown }).version;
  if (typeof version !== 'string' || !version.trim()) return null;
  const latestVersion = normalizeVersion(version);
  return {
    currentVersion,
    latestVersion,
    hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
    level: resolveUpdateLevel(currentVersion, latestVersion, '', 'silent'),
    policy: 'silent',
    forceHint: '',
    notes: '',
    releaseUrl: GITHUB_RELEASES_PAGE,
    downloadUrl: buildReleaseAssetUrl(latestVersion, platform),
    platform,
    source: 'cdn',
  };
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
      const data = await fetchJsonWithTimeout(mirrorUrl, 6000);
      const parsed = parseUpdatePayload(data, currentVersion, platform, 'mirror');
      if (parsed) return parsed;
    } catch {
      // 镜像站不可达时自动回退到 GitHub Releases
    }
  }

  try {
    // 移动网络首次 DNS + TLS 经常超过 6 秒，给足时间再判失败
    const data = await fetchJsonWithTimeout(GITHUB_LATEST_URL, 12000);
    return parseUpdatePayload(data, currentVersion, platform, 'github');
  } catch {
    // api.github.com 被屏蔽 / 超时：试一次 CDN 上的版本清单
    try {
      const pkg = await fetchJsonWithTimeout(CDN_PACKAGE_URL, 8000);
      const fallback = parseCdnPackage(pkg, currentVersion, platform);
      if (fallback) return fallback;
    } catch {
      /* 两个通道都不通，交给界面提示手动前往 Releases */
    }
    return null;
  }
}
