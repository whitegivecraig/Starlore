/**
 * 无后端静态订阅源 Feed v2 注册表与安全校验（纯逻辑层，零 UI 依赖）。
 *
 * 设计约束：
 * - 多源订阅列表仅持久化到 uiPrefs / 独立 localStorage，绝不扩充 PersistedState；
 * - 强制 HTTPS（仅豁免本机 http://localhost 与 http://127.0.0.1）；
 * - 全部拉取与更新均由用户手动触发，严禁静默后台轮询或执行远程脚本；
 * - 包级 SHA-256 校验失败与 minAppVersion 不兼容一律拒装并给出明确中文错误。
 */
import { uid } from './id.ts';
import { sha256Hex } from './sha256.ts';
import { readUiPrefJson, writeUiPref, type StorageLike } from './uiPrefs.ts';

export const FEED_SCHEMA_VERSION = 2 as const;
export type FeedSchemaVersion = 1 | 2;

export const FEED_SOURCES_KEY = 'starlore.feed.sources.v2';
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1']);

export interface FeedPackSummary {
  characters?: number;
  worldbooks?: number;
  textRules?: number;
  extensions?: number;
  promptBlocks?: number;
  hasCustomTheme?: boolean;
  hasPlot?: boolean;
}

export interface FeedSource {
  id: string;
  url: string;
  label?: string;
  enabled: boolean;
  addedAt: number;
  lastFetchedAt?: number;
  lastStatus?: 'ok' | 'error';
  lastError?: string;
  feedName?: string;
  schemaVersion?: FeedSchemaVersion;
  itemCount?: number;
  packCount?: number;
}

export type FeedUrlCheck =
  | { ok: true; url: string }
  | { ok: false; reason: string };

export interface Sha256VerifyResult {
  ok: boolean;
  expected?: string;
  actual?: string;
  reason?: string;
}

export interface AppVersionCompatResult {
  compatible: boolean;
  required?: string;
  current: string;
  reason?: string;
}

export interface PackDependencyStatus {
  declared: string[];
  satisfied: string[];
  missing: string[];
  hint?: string;
}

/* ───────────────── 语义化版本（单源，供 discoverFeed 复用） ───────────────── */

/** 解析 1.2.3 / v1.2 / 0.4.0-beta 这类版本号；非法输入返回 null */
export function parseSemver(value: unknown): [number, number, number] | null {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/i);
  if (!match) return null;
  return [Number(match[1]) || 0, Number(match[2]) || 0, Number(match[3]) || 0];
}

/** 语义化版本比较：a>b 返回 1，相等 0，a<b 返回 -1；无法解析时按相等处理 */
export function compareSemver(a: unknown, b: unknown): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (left[i] > right[i]) return 1;
    if (left[i] < right[i]) return -1;
  }
  return 0;
}

/** 强校验 minAppVersion：当前版本低于要求或格式非法时拦截并提示升级 */
export function checkMinAppVersion(
  minAppVersion: string | undefined,
  currentAppVersion: string
): AppVersionCompatResult {
  const required = typeof minAppVersion === 'string' ? minAppVersion.trim() : '';
  const current = typeof currentAppVersion === 'string' ? currentAppVersion.trim() : '';
  if (!required) return { compatible: true, current };
  if (!parseSemver(required)) {
    return {
      compatible: false,
      required,
      current,
      reason: `所需最低应用版本「${required}」格式无法识别，已拦截安装`,
    };
  }
  if (!parseSemver(current)) {
    return {
      compatible: false,
      required,
      current,
      reason: `当前应用版本「${current || '未知'}」无法用于比较（需要 ≥ v${required}），已拦截安装`,
    };
  }
  if (compareSemver(current, required) < 0) {
    return {
      compatible: false,
      required,
      current,
      reason: `此模组包需要星语剧场 ≥ v${required}（当前 v${current}），请先升级应用后再安装`,
    };
  }
  return { compatible: true, required, current };
}

/* ───────────────── HTTPS URL 强校验与相对地址解析 ───────────────── */

/** 强校验订阅源 / 模组包 URL：仅允许 https:// 或本机 http://localhost / http://127.0.0.1 */
export function validateFeedUrl(rawUrl: string): FeedUrlCheck {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) return { ok: false, reason: '订阅源地址不能为空' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: '订阅源地址不是合法的 URL' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: '订阅源地址不允许包含内嵌账号或密码' };
  }
  if (parsed.protocol === 'https:') {
    return { ok: true, url: parsed.toString() };
  }
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    if (LOCAL_HTTP_HOSTS.has(host)) {
      return { ok: true, url: parsed.toString() };
    }
    return {
      ok: false,
      reason: '出于安全考虑，仅允许 https:// 地址（或本机 http://localhost / http://127.0.0.1）',
    };
  }
  return {
    ok: false,
    reason: `不支持的协议「${parsed.protocol}」，仅允许 https:// 或本机 http://localhost / 127.0.0.1`,
  };
}

export function isAllowedFeedUrl(rawUrl: string): boolean {
  return validateFeedUrl(rawUrl).ok;
}

/** 若模组包 downloadUrl 为相对路径且存在订阅源 URL，则先解析为绝对 URL 再执行 HTTPS 强校验 */
export function resolvePackDownloadUrl(rawUrl: string, sourceUrl?: string): FeedUrlCheck {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) return { ok: false, reason: '模组包缺少下载地址' };
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return validateFeedUrl(trimmed);
  }
  if (sourceUrl) {
    const baseCheck = validateFeedUrl(sourceUrl);
    if (!baseCheck.ok) return baseCheck;
    try {
      const resolved = new URL(trimmed, baseCheck.url).toString();
      return validateFeedUrl(resolved);
    } catch {
      return { ok: false, reason: '模组包相对下载地址无法解析' };
    }
  }
  return validateFeedUrl(trimmed);
}

/* ───────────────── SHA-256 完整性校验与摘要字段归一化 ───────────────── */

/** 归一化可选 sha256 字段：剥离可选 sha256:/sha256- 前缀并转小写；非空非法串原样保留供校验显式拒装 */
export function normalizeSha256(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.trim().replace(/^sha256[:-]/i, '').trim().toLowerCase();
  return cleaned.length > 0 ? cleaned : undefined;
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** 校验下载后的模组包原始文本 SHA-256；未声明 sha256 时放行（兼容 v1），声明但不匹配/格式非法时拒装 */
export async function verifyPackSha256(
  rawText: string,
  expectedSha256?: string
): Promise<Sha256VerifyResult> {
  const expected = normalizeSha256(expectedSha256);
  if (!expected) return { ok: true };
  if (!isValidSha256Hex(expected)) {
    return {
      ok: false,
      expected,
      reason: '订阅源声明的 SHA-256 校验值格式无效（须为 64 位十六进制），已拒绝安装',
    };
  }
  const actual = (await sha256Hex(rawText)).toLowerCase();
  if (!timingSafeEqualStr(actual, expected)) {
    return {
      ok: false,
      expected,
      actual,
      reason: `SHA-256 完整性校验失败，包内容可能已被篡改，已拒绝安装（预期 ${expected.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…）`,
    };
  }
  return { ok: true, expected, actual };
}

export function parsePackDependencies(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function asNonNegInt(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined;
}

export function parsePackSummary(raw: unknown): FeedPackSummary | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: FeedPackSummary = {};
  const characters = asNonNegInt(obj.characters);
  const worldbooks = asNonNegInt(obj.worldbooks);
  const textRules = asNonNegInt(obj.textRules);
  const extensions = asNonNegInt(obj.extensions);
  const promptBlocks = asNonNegInt(obj.promptBlocks);
  if (characters !== undefined) out.characters = characters;
  if (worldbooks !== undefined) out.worldbooks = worldbooks;
  if (textRules !== undefined) out.textRules = textRules;
  if (extensions !== undefined) out.extensions = extensions;
  if (promptBlocks !== undefined) out.promptBlocks = promptBlocks;
  if (typeof obj.hasCustomTheme === 'boolean') out.hasCustomTheme = obj.hasCustomTheme;
  if (typeof obj.hasPlot === 'boolean') out.hasPlot = obj.hasPlot;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 简单依赖缺失提示（不做复杂求解器，仅比对已安装 ID 与可选的当前源可用 ID） */
export function checkPackDependencies(
  dependencies: readonly string[] | undefined,
  installedIds: Iterable<string>,
  availableIds?: Iterable<string>
): PackDependencyStatus {
  const declared = parsePackDependencies(dependencies);
  if (declared.length === 0) return { declared, satisfied: [], missing: [] };
  const installed = new Set(installedIds);
  const available = availableIds ? new Set(availableIds) : new Set<string>();
  const satisfied: string[] = [];
  const missing: string[] = [];
  for (const dep of declared) {
    if (installed.has(dep)) satisfied.push(dep);
    else missing.push(dep);
  }
  if (missing.length === 0) return { declared, satisfied, missing };
  const inFeed = missing.filter((id) => available.has(id));
  const suffix = inFeed.length > 0 ? `（其中 ${inFeed.join('、')} 可在当前订阅源中找到）` : '';
  return {
    declared,
    satisfied,
    missing,
    hint: `缺少依赖模组包：${missing.join('、')}${suffix}`,
  };
}

/* ───────────────── 多源订阅持久化（仅存 uiPrefs，不扩 PersistedState） ───────────────── */

function sanitizeFeedSourceList(raw: unknown): FeedSource[] {
  if (!Array.isArray(raw)) return [];
  const seenUrls = new Set<string>();
  const out: FeedSource[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const check = validateFeedUrl(typeof obj.url === 'string' ? obj.url : '');
    if (!check.ok || seenUrls.has(check.url)) continue;
    seenUrls.add(check.url);
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : uid('feedsrc');
    const source: FeedSource = {
      id,
      url: check.url,
      enabled: obj.enabled !== false,
      addedAt: typeof obj.addedAt === 'number' && Number.isFinite(obj.addedAt) ? obj.addedAt : Date.now(),
    };
    if (typeof obj.label === 'string' && obj.label.trim()) source.label = obj.label.trim();
    if (typeof obj.lastFetchedAt === 'number' && Number.isFinite(obj.lastFetchedAt)) {
      source.lastFetchedAt = obj.lastFetchedAt;
    }
    if (obj.lastStatus === 'ok' || obj.lastStatus === 'error') source.lastStatus = obj.lastStatus;
    if (typeof obj.lastError === 'string' && obj.lastError.trim()) source.lastError = obj.lastError.trim();
    if (typeof obj.feedName === 'string' && obj.feedName.trim()) source.feedName = obj.feedName.trim();
    if (obj.schemaVersion === 1 || obj.schemaVersion === 2) source.schemaVersion = obj.schemaVersion;
    const itemCount = asNonNegInt(obj.itemCount);
    const packCount = asNonNegInt(obj.packCount);
    if (itemCount !== undefined) source.itemCount = itemCount;
    if (packCount !== undefined) source.packCount = packCount;
    out.push(source);
  }
  return out;
}

export function readFeedSources(storage?: StorageLike | null): FeedSource[] {
  const parsed = readUiPrefJson<unknown>(FEED_SOURCES_KEY, [], storage);
  return sanitizeFeedSourceList(parsed);
}

export function writeFeedSources(
  sources: readonly FeedSource[],
  storage?: StorageLike | null
): FeedSource[] {
  const clean = sanitizeFeedSourceList(sources);
  writeUiPref(FEED_SOURCES_KEY, JSON.stringify(clean), storage);
  return clean;
}

export function addFeedSource(
  rawUrl: string,
  options?: { label?: string; storage?: StorageLike | null }
): { ok: true; source: FeedSource; sources: FeedSource[] } | { ok: false; error: string; sources: FeedSource[] } {
  const current = readFeedSources(options?.storage);
  const check = validateFeedUrl(rawUrl);
  if (!check.ok) return { ok: false, error: check.reason, sources: current };
  if (current.some((s) => s.url === check.url)) {
    return { ok: false, error: '该订阅源已在列表中', sources: current };
  }
  const label = options?.label?.trim();
  const source: FeedSource = {
    id: uid('feedsrc'),
    url: check.url,
    ...(label ? { label } : {}),
    enabled: true,
    addedAt: Date.now(),
  };
  const next = writeFeedSources([...current, source], options?.storage);
  return { ok: true, source, sources: next };
}

export function removeFeedSource(idOrUrl: string, storage?: StorageLike | null): FeedSource[] {
  const target = idOrUrl.trim();
  const normalized = validateFeedUrl(target);
  const matchUrl = normalized.ok ? normalized.url : '';
  const current = readFeedSources(storage);
  return writeFeedSources(
    current.filter((s) => s.id !== target && (!matchUrl || s.url !== matchUrl)),
    storage
  );
}

export function updateFeedSourceMeta(
  id: string,
  patch: Partial<
    Pick<
      FeedSource,
      | 'label'
      | 'enabled'
      | 'lastFetchedAt'
      | 'lastStatus'
      | 'lastError'
      | 'feedName'
      | 'schemaVersion'
      | 'itemCount'
      | 'packCount'
    >
  >,
  storage?: StorageLike | null
): FeedSource[] {
  const current = readFeedSources(storage);
  const next = current.map((s) => (s.id === id ? { ...s, ...patch, url: s.url } : s));
  return writeFeedSources(next, storage);
}

/* ───────────────── 手动拉取与多源合并（无轮询、防重定向降级） ───────────────── */

export type FetchLike = (url: string) => Promise<Response>;

export async function fetchValidatedFeed(
  url: string,
  fetchImpl: FetchLike = globalThis.fetch
): Promise<{ url: string; rawText: string }> {
  const check = validateFeedUrl(url);
  if (!check.ok) throw new Error(check.reason);
  const res = await fetchImpl(check.url);
  if (res.url) {
    const finalCheck = validateFeedUrl(res.url);
    if (!finalCheck.ok) throw new Error(`订阅源重定向到不安全地址：${finalCheck.reason}`);
  }
  if (!res.ok) throw new Error(`拉取订阅源失败（HTTP ${res.status}）`);
  return { url: check.url, rawText: await res.text() };
}

export async function fetchAndVerifyPackText(
  pack: { downloadUrl?: string; sha256?: string; sourceUrl?: string },
  fetchImpl: FetchLike = globalThis.fetch
): Promise<{ rawText: string; url: string; verification: Sha256VerifyResult }> {
  const check = resolvePackDownloadUrl(pack.downloadUrl ?? '', pack.sourceUrl);
  if (!check.ok) throw new Error(check.reason);
  const res = await fetchImpl(check.url);
  if (res.url) {
    const finalCheck = validateFeedUrl(res.url);
    if (!finalCheck.ok) throw new Error(`模组包重定向到不安全地址：${finalCheck.reason}`);
  }
  if (!res.ok) throw new Error(`下载模组包失败（HTTP ${res.status}）`);
  const rawText = await res.text();
  const verification = await verifyPackSha256(rawText, pack.sha256);
  if (!verification.ok) throw new Error(verification.reason ?? 'SHA-256 校验失败，已拒绝安装');
  return { rawText, url: check.url, verification };
}

/** 统一校验模组包载荷：远程包下载后强校验 SHA-256，内联包若声明 sha256 同样校验 */
export async function resolveAndVerifyPackPayload(
  item: { pack?: unknown; downloadUrl?: string; sha256?: string; sourceUrl?: string },
  fetchImpl: FetchLike = globalThis.fetch
): Promise<{ payload: unknown; verification: Sha256VerifyResult }> {
  if (!item.pack && item.downloadUrl) {
    const fetched = await fetchAndVerifyPackText(item, fetchImpl);
    return { payload: fetched.rawText, verification: fetched.verification };
  }
  if (item.pack && item.sha256) {
    const rawText = typeof item.pack === 'string' ? item.pack : JSON.stringify(item.pack);
    const verification = await verifyPackSha256(rawText, item.sha256);
    if (!verification.ok) throw new Error(verification.reason ?? 'SHA-256 校验失败，已拒绝安装');
    return { payload: item.pack, verification };
  }
  return { payload: item.pack, verification: { ok: true } };
}

export function formatPackSize(sizeBytes?: number): string | null {
  if (typeof sizeBytes !== 'number') return null;
  return sizeBytes >= 1024 * 1024
    ? `${(sizeBytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
}

/** 合并多源拉取结果：附加来源 URL，模组包按 id 去重并优先保留较新的 semver */
export function mergeFeedResults<
  TItem extends { id: string; name: string; author?: string },
  TPack extends { id: string; version: string; sourceUrl?: string },
>(
  feeds: ReadonlyArray<{ sourceUrl: string; feed: { items: TItem[]; packs: TPack[] } }>
): { items: Array<TItem & { sourceUrl: string }>; packs: Array<TPack & { sourceUrl: string }> } {
  const items: Array<TItem & { sourceUrl: string }> = [];
  const seenItems = new Set<string>();
  const packsById = new Map<string, TPack & { sourceUrl: string }>();

  for (const { sourceUrl, feed } of feeds) {
    for (const item of feed.items) {
      const key = `${sourceUrl}::${item.id}`;
      if (seenItems.has(key)) continue;
      seenItems.add(key);
      items.push({ ...item, sourceUrl });
    }
    for (const pack of feed.packs) {
      const tagged = { ...pack, sourceUrl: pack.sourceUrl || sourceUrl };
      const existing = packsById.get(pack.id);
      if (!existing || compareSemver(pack.version, existing.version) > 0) {
        packsById.set(pack.id, tagged);
      }
    }
  }
  return { items, packs: Array.from(packsById.values()) };
}
