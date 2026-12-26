import {
  decodeOfflineSyncCode,
  encryptAndPackPayload,
  loadSyncBaseline,
  parseSyncPayload,
  unpackAndDecryptPayload,
  type SyncBundle,
  type SyncPayload,
} from './syncBundle.ts';
import type { PersistedState } from '../store/useAppStore.ts';
import type { SyncManifest } from './syncDelta.ts';
import { extractSyncCodeFromUrl, extractSyncInviteFromUrl } from './syncUrl.ts';
import { readRelayJson } from './relayJson.ts';
import { createTimeoutSignal } from './apiRequestGuard.ts';

export interface CloudSyncUploadResult {
  code: string;
  id: string;
  expiresAt?: number;
  sizeBytes: number;
  usedLanRelay?: boolean;
}

/** 本次同步的形态：增量（有可用基准）或全量（首次 / 强制 / 基准失效） */
export type SyncPayloadKind = 'delta' | 'bundle';

export interface PreparedSyncPayload {
  payload: SyncPayload;
  kind: SyncPayloadKind;
  /** 增量模式下真正发生变更的会话数；全量模式为总会话数 */
  changedSessions: number;
  /** 本次发送后的新基准，上传成功后写入 localStorage */
  nextManifest: SyncManifest;
  /** 是否命中了本地基准清单 */
  baseUsed: boolean;
  baseCreatedAt: number | null;
}


function normalizeRelayUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/**
 * 获取当前站点内置局域网同步中转地址（仅在 Vite dev / preview 或配置了 /__lan_sync 反代的环境下可用）
 */
export function getLanRelayUrl(): string {
  if (typeof window === 'undefined') return '';
  const baseEnv =
    typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
      ? String(import.meta.env.BASE_URL)
      : '/';
  const baseClean = baseEnv === '/' ? '' : `/${baseEnv.replace(/^\/+|\/+$/g, '')}`;
  return `${window.location.origin}${baseClean}/__lan_sync`;
}

/**
 * 同源反代中转地址：个人站（http://<host>/rp/）在 nginx 里把 /sync-relay/ 反代到
 * 自托管 relay，因此生产构建下「零配置」应当优先用它——旧的默认值 ${base}/__lan_sync
 * 在生产环境会被 SPA 回退成 HTML（GET 200 / PUT 405），导致房间假开播、成员永远为空。
 */
export function getSameOriginRelayUrl(): string {
  if (typeof window === 'undefined') return '';
  return `${window.location.origin}/sync-relay`;
}

/**
 * 未显式配置「同步中转地址」时的候选列表，按优先级去重：
 * 1) 同源 /sync-relay 反代（生产站点零配置可用）
 * 2) 内置 __lan_sync（vite dev / preview）
 */
export function getRelayCandidates(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of [getSameOriginRelayUrl(), getLanRelayUrl()]) {
    const norm = normalizeRelayUrl(url);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

/**
 * 探测当前站点是否支持零配置局域网同步中转，并顺带返回本机的局域网 IPv4 列表
 */
export async function probeLanRelay(): Promise<{ ok: boolean; lanHosts: string[]; url: string }> {
  const url = getLanRelayUrl();
  if (!url) return { ok: false, lanHosts: [], url: '' };
  try {
    const res = await fetch(`${url}/sync`, {
      method: 'GET',
      signal:
        typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
          ? AbortSignal.timeout(1500)
          : undefined,
    });
    if (!res.ok) return { ok: false, lanHosts: [], url };
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      lanHosts?: unknown;
    } | null;
    if (!data?.ok) return { ok: false, lanHosts: [], url };
    const lanHosts = Array.isArray(data.lanHosts)
      ? data.lanHosts.filter((h): h is string => typeof h === 'string' && !!h)
      : [];
    return { ok: true, lanHosts, url };
  } catch {
    return { ok: false, lanHosts: [], url };
  }
}

/**
 * 解析云端同步码：格式为 SL-<id>.<key>
 * （兼容新旧完整链接：https://xxx/#sync=SL-xxxx.yyyy 或旧版 ?sync=SL-xxxx.yyyy）
 */
export function extractSyncToken(raw: string): string {
  const trimmed = raw.trim();
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const token = extractSyncCodeFromUrl(trimmed);
      if (token) return token;
    }
  } catch {
    // 非 URL，按普通字符串处理
  }
  return trimmed;
}

export function parseCloudSyncCode(raw: string): { id: string; keyStr: string } | null {
  const token = extractSyncToken(raw);
  if (!token.startsWith('SL-')) return null;
  const body = token.slice(3);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= body.length - 1) return null;
  return {
    id: body.slice(0, dotIdx),
    keyStr: body.slice(dotIdx + 1),
  };
}

/** 探测中转服务是否可用（只打健康检查，不上传数据） */
export async function pingRelay(
  relayUrl: string
): Promise<{ ok: boolean; detail: string }> {
  const explicit = normalizeRelayUrl(relayUrl);
  const candidates = explicit ? [explicit] : getRelayCandidates();
  if (candidates.length === 0) return { ok: false, detail: '还没填地址' };

  let lastResult: { ok: boolean; detail: string } = { ok: false, detail: '网络不可达' };
  for (const base of candidates) {
    try {
      const res = await fetch(`${base}/sync`, {
        method: 'GET',
        signal:
          typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
            ? AbortSignal.timeout(4000)
            : undefined,
      });
      if (!res.ok) {
        lastResult = { ok: false, detail: `HTTP ${res.status}` };
        continue;
      }
      const data = (await res.json().catch(() => null)) as {
        service?: string;
        ttl?: number;
        capabilities?: { sync?: boolean; room?: boolean; llmProxy?: boolean };
      } | null;
      if (!data) {
        lastResult = { ok: false, detail: '返回的不是 JSON，地址可能填错了' };
        continue;
      }
      if (data.capabilities && data.capabilities.sync === false) {
        lastResult = {
          ok: false,
          detail: 'Worker 已上线，但尚未绑定 KV 命名空间 SYNC_KV',
        };
        continue;
      }
      const days = data.ttl ? `，保留 ${Math.round(data.ttl / 86400)} 天` : '';
      const proxyHint = data.capabilities?.llmProxy ? ' · 支持跨域代理' : '';
      return { ok: true, detail: `${data.service || '服务正常'}${days}${proxyHint}` };
    } catch (err) {
      lastResult = { ok: false, detail: err instanceof Error ? err.message : '网络不可达' };
    }
  }
  return lastResult;
}

export interface PrepareSyncPayloadOptions {
  /** 中转通道地址；留空表示使用内置局域网中转（两者各自维护独立基准） */
  relayUrl?: string;
  includeImages?: boolean;
  /** 用户勾选「强制全量同步」时跳过错开基准 */
  forceFull?: boolean;
  /**
   * 对端已持有的媒体哈希（来自对端清单 / 配对信封）：命中部分只发 `media://sha256/<hash>`
   * 引用，缺失分片自动从本机 OPFS 补进 `mediaPool`。旧版对端场景不传即可。
   */
  remoteMediaHashes?: ReadonlySet<string>;
}

/**
 * 按本地基准决定本次发送形态：
 * - 有可用基准 → 只算差异，产出 starlore-sync-delta（会话级最小差异 + 删除集）
 * - 首次同步 / 用户勾选强制全量 / 无可用存储 → 走原有全量 SyncBundle
 * 两种载荷共用同一条 ChaCha20-Poly1305 加密通道，中转端只见到密文；
 * 加解密经 `workerBridge` 的异步包装（`aeadSealAsync` / `aeadOpenAsync`）完成：
 * 大密文走 Worker 不阻塞 UI，小载荷在 bridge 内同步直算，密文格式与旧版完全一致。
 */
export async function prepareSyncPayload(
  state: PersistedState,
  options: PrepareSyncPayloadOptions = {}
): Promise<PreparedSyncPayload> {
  const includeImages = options.includeImages !== false;
  const relayUrl = options.relayUrl ?? '';
  const baseline = options.forceFull ? null : loadSyncBaseline(relayUrl);

  if (baseline) {
    const { computeSyncDelta } = await import('./syncDelta.ts');
    const { delta, nextManifest } = await computeSyncDelta(state, baseline, includeImages);
    // 基准存在但本地与基准完全一致时仍然发空增量：对端得到「无变化」确认，
    // 比悄悄退化成全量更符合预期（也避免刚同步完又传一整个包）。
    return {
      payload: delta,
      kind: 'delta',
      changedSessions: delta.sessions.length,
      nextManifest,
      baseUsed: true,
      baseCreatedAt: baseline.createdAt,
    };
  }

  const [{ buildSyncBundle }, { buildSyncManifest }, { dedupeSyncBundleMedia }] = await Promise.all([
    import('./syncBundle.ts'),
    import('./syncDelta.ts'),
    import('./syncMediaDedup.ts'),
  ]);
  // 已知对端媒体哈希时按引用发送，缺失分片从本机 OPFS 补传；否则保持原全量内嵌
  const base = buildSyncBundle(state, includeImages);
  const bundle = options.remoteMediaHashes
    ? await dedupeSyncBundleMedia(base, options.remoteMediaHashes)
    : base;
  const nextManifest = await buildSyncManifest(state, includeImages);
  return {
    payload: bundle,
    kind: 'bundle',
    changedSessions: state.sessions.length,
    nextManifest,
    baseUsed: false,
    baseCreatedAt: null,
  };
}

/** 上传任意同步载荷（全量或增量），密文封装与旧版完全一致 */
export async function uploadSyncPayload(
  payload: SyncPayload,
  relayUrl: string
): Promise<CloudSyncUploadResult> {
  const explicitBase = normalizeRelayUrl(relayUrl);
  const candidates = explicitBase ? [explicitBase] : getRelayCandidates();
  const usedLanRelay = !explicitBase;
  if (candidates.length === 0) {
    throw new Error('请先填写同步中转服务地址（Cloudflare Worker 等），或改用「离线压缩码」');
  }

  const packed = await encryptAndPackPayload(payload);
  const keyStr = packed.keyStr;
  const bodyStr = JSON.stringify({ payload: packed.payload });

  let res: Response | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const base = candidates[i];
    const attempt = await fetch(`${base}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyStr,
      signal: createTimeoutSignal(60_000),
    });
    res = attempt;
    if (attempt.ok) break;
    if (!explicitBase && attempt.status === 404 && i < candidates.length - 1) continue;
    break;
  }

  if (!res || !res.ok) {
    if (!explicitBase && res?.status === 404) {
      throw new Error('未填写同步中转地址，且当前站点未启用内置局域网中转；请填写中转地址或改用「离线压缩码」');
    }
    const detail = res ? await res.text().catch(() => '') : '';
    throw new Error(`上传同步包失败 (${res?.status ?? 0}): ${detail || res?.statusText || '网络不可达'}`);
  }

  const data = await readRelayJson<{ id?: string; expiresAt?: number }>(res, '上传同步包');
  if (!data?.id) {
    throw new Error('中转服务返回格式异常，缺少同步 ID');
  }

  return {
    id: data.id,
    code: `SL-${data.id}.${keyStr}`,
    expiresAt: data.expiresAt,
    sizeBytes: bodyStr.length,
    usedLanRelay,
  };
}

/** 兼容入口：上传全量包（旧调用方语义不变） */
export function uploadSyncBundle(
  bundle: SyncBundle,
  relayUrl: string
): Promise<CloudSyncUploadResult> {
  return uploadSyncPayload(bundle, relayUrl);
}

/**
 * 统一解析入口：自动识别
 * 1) 云端加密短码（SL-<id>.<key> 或含 #sync= 的链接，兼容旧 ?sync= 链接）
 * 2) 离线压缩码（SL1:...）
 * 3) 原始 JSON 字符串
 */
export async function resolveSyncInput(
  raw: string,
  relayUrl: string
): Promise<SyncPayload> {
  const token = extractSyncToken(raw);
  if (!token) {
    throw new Error('请输入同步码或粘贴备份内容');
  }

  if (token.startsWith('SL1:')) {
    return decodeOfflineSyncCode(token);
  }

  if (token.startsWith('{')) {
    const parsed = parseSyncPayload(token);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.payload;
  }

  const cloud = parseCloudSyncCode(token);
  if (!cloud) {
    throw new Error('无法识别同步码格式（应为 SL-xxx.yyy、SL1:... 或 JSON）');
  }

  const embeddedRelay = /^https?:\/\//i.test(raw.trim())
    ? extractSyncInviteFromUrl(raw.trim())?.relayUrl
    : undefined;
  const explicitBase = normalizeRelayUrl(embeddedRelay || relayUrl);
  const candidates = explicitBase ? [explicitBase] : getRelayCandidates();
  if (candidates.length === 0) {
    throw new Error('导入云端同步码需要先填写「同步中转服务地址」');
  }

  let res: Response | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const base = candidates[i];
    const attempt = await fetch(`${base}/sync/${encodeURIComponent(cloud.id)}`, {
      signal: createTimeoutSignal(30_000),
    });
    res = attempt;
    if (attempt.ok) break;
    if (!explicitBase && attempt.status === 404 && i < candidates.length - 1) continue;
    break;
  }
  if (!res || res.status === 404) {
    throw new Error(
      !explicitBase
        ? '同步码不存在、已过期，或当前未连接局域网同步中转'
        : '同步码不存在或已过期'
    );
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`拉取同步包失败 (${res.status}): ${detail || res.statusText}`);
  }

  const data = await readRelayJson<{ payload?: string }>(res, '拉取同步包');
  if (!data?.payload) {
    throw new Error('中转服务返回数据不完整，缺少密文载荷');
  }

  return unpackAndDecryptPayload(data.payload, cloud.keyStr);
}
