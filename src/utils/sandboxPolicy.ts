/**
 * 沙箱卡片的安全策略
 *
 * 模型输出的「状态栏」是任意 HTML，卡片来源可能是别人写的角色卡，所以：
 * - 默认用最严的 CSP：不允许任何外部请求（外部图片、字体、脚本、fetch 一律拦掉），
 *   卡片脚本读到的会话变量因此没法拼进 URL 带出去；
 * - 卡片确实要用外链装饰时，由用户在卡片上方显式点「允许加载」，按域名记住同意；
 * - 即使允许外链，connect-src 仍为 'none'：能用 <img> 拉图，不能用 fetch/XHR 批量外发。
 */

/** 默认策略：除了内联脚本与内联样式，其他外部资源一律不许 */
export const SANDBOX_CSP_STRICT =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; media-src data: blob:; " +
  "connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

/** 用户同意加载外部装饰资源后的策略：放行图片/字体/样式，网络请求仍然全禁 */
export const SANDBOX_CSP_RELAXED =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https: http:; " +
  "img-src data: blob: https: http:; font-src data: https: http:; media-src data: blob: https: http:; " +
  "connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

export function buildSandboxCsp(allowExternal: boolean): string {
  return allowExternal ? SANDBOX_CSP_RELAXED : SANDBOX_CSP_STRICT;
}

/* ── 舞台 iframe（VRM / Live2D / 2D Rig）专用策略 ── */

/** 舞台 iframe 实际用到的渲染引擎 CDN 白名单（与 stageBridge.ts 保持一致） */
export const STAGE_CDN_HOSTS: readonly string[] = [
  'https://cdn.jsdelivr.net',
  'https://cubism.live2d.com',
  'https://unpkg.com',
];

const STAGE_ASSET_SOURCES = 'data: blob: http://asset.localhost https://asset.localhost asset:';

function extractHttpOrigin(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.hostname.toLowerCase() === 'asset.localhost') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** 构造舞台专用 CSP：白名单放行常用 VRM/Live2D CDN、本地 asset/blob/data 及（可选）模型所在单一源 */
export function buildStageCsp(modelUrl?: string): string {
  const extraOrigin = extractHttpOrigin(modelUrl);
  const cdns = STAGE_CDN_HOSTS.join(' ');
  const media = extraOrigin ? `${STAGE_ASSET_SOURCES} ${extraOrigin}` : STAGE_ASSET_SOURCES;
  const connect = extraOrigin ? `${STAGE_ASSET_SOURCES} ${cdns} ${extraOrigin}` : `${STAGE_ASSET_SOURCES} ${cdns}`;
  return (
    `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' ${cdns}; ` +
    `style-src 'unsafe-inline'; img-src ${media}; font-src data:; ` +
    `media-src ${media}; worker-src blob:; connect-src ${connect}; ` +
    `frame-src 'none'; form-action 'none'; base-uri 'none'`
  );
}

/** 基础舞台策略（不含额外的远程模型源） */
export const STAGE_CSP = buildStageCsp();

/** 生成可直接注入舞台 iframe <head> 的 CSP <meta> 标签 */
export function buildStageCspMeta(modelUrl?: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${buildStageCsp(modelUrl)}">`;
}

const ATTR_URL_RE = /(?:src|href|poster|srcset|data-src|background)\s*=\s*("|')?\s*((?:https?:)?\/\/[^"'\s>)]+)/gi;
const CSS_URL_RE = /url\(\s*("|')?\s*((?:https?:)?\/\/[^"')]+)/gi;
const IMPORT_RE = /@import\s+(?:url\()?\s*("|')?\s*((?:https?:)?\/\/[^"')\s]+)/gi;

function hostOf(raw: string): string {
  try {
    return new URL(raw.startsWith('//') ? `https:${raw}` : raw).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export interface ExternalRefScan {
  /** 外部资源引用数量（同一地址重复出现只算一处） */
  count: number;
  /** 去重后的域名，用于按域名记住用户的选择 */
  hosts: string[];
}

/** 扫一遍卡片 HTML，看看它想从哪些域名加载东西 */
export function detectExternalRefs(html: string): ExternalRefScan {
  const found = new Set<string>();
  const hosts = new Set<string>();
  const push = (url: string) => {
    const clean = url.trim();
    if (!clean) return;
    found.add(clean);
    const host = hostOf(clean);
    if (host) hosts.add(host);
  };
  for (const re of [ATTR_URL_RE, CSS_URL_RE, IMPORT_RE]) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(html)) !== null) push(match[2]);
  }
  return { count: found.size, hosts: [...hosts].sort() };
}

/** 把 CSP 注入卡片 HTML：优先塞进 <head>，没有就紧跟 <html>，再没有就放在最前面 */
export function injectSandboxCsp(html: string, csp: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
  if (/<head(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${meta}`);
  }
  if (/<html(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<html(\s[^>]*)?>/i, (m) => `${m}${meta}`);
  }
  const doctype = html.match(/^<!doctype[^>]*>/i);
  if (doctype) return `${doctype[0]}${meta}${html.slice(doctype[0].length)}`;
  return `${meta}${html}`;
}

/* ── 每个域名的授权记忆：用户点一次「允许加载」，同一域名以后不再打扰 ── */

const CONSENT_KEY = 'starlore.cardExternalAllowed';
const listeners = new Set<() => void>();
let cache: string[] | null = null;

function readConsent(): string[] {
  if (cache) return cache;
  try {
    const raw = globalThis.localStorage?.getItem(CONSENT_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    cache = Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === 'string') : [];
  } catch {
    cache = [];
  }
  return cache;
}

export function allowedCardHosts(): string[] {
  return readConsent();
}

export function isCardHostAllowed(host: string): boolean {
  return readConsent().includes(host.toLowerCase());
}

export function allowCardHosts(hosts: string[]): void {
  const next = new Set(readConsent());
  for (const host of hosts) if (host) next.add(host.toLowerCase());
  cache = [...next].sort();
  try {
    globalThis.localStorage?.setItem(CONSENT_KEY, JSON.stringify(cache));
  } catch {
    // 隐私模式写不进去也没关系，本次会话内仍然算同意
  }
  listeners.forEach((fn) => fn());
}

export function resetCardHostConsent(): void {
  cache = [];
  try {
    globalThis.localStorage?.removeItem(CONSENT_KEY);
  } catch {
    // 忽略
  }
  listeners.forEach((fn) => fn());
}

export function subscribeCardConsent(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
