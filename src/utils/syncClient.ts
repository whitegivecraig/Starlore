import {
  decodeOfflineSyncCode,
  encryptAndPackBundle,
  parseSyncInput,
  unpackAndDecryptBundle,
  type SyncBundle,
} from './syncBundle.ts';
import { extractSyncCodeFromUrl } from './syncUrl.ts';

export interface CloudSyncUploadResult {
  code: string;
  id: string;
  expiresAt?: number;
  sizeBytes: number;
  usedLanRelay?: boolean;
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
  const base = normalizeRelayUrl(relayUrl) || getLanRelayUrl();
  if (!base) return { ok: false, detail: '还没填地址' };
  try {
    const res = await fetch(`${base}/sync`, { method: 'GET' });
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
    const data = (await res.json().catch(() => null)) as { service?: string; ttl?: number } | null;
    if (!data) return { ok: false, detail: '返回的不是 JSON，地址可能填错了' };
    const days = data.ttl ? `，保留 ${Math.round(data.ttl / 86400)} 天` : '';
    return { ok: true, detail: `${data.service || '服务正常'}${days}` };
  } catch (err) {
    // 跨域被拦、地址写错、服务没起来都会走到这里
    return { ok: false, detail: err instanceof Error ? err.message : '网络不可达' };
  }
}

export async function uploadSyncBundle(
  bundle: SyncBundle,
  relayUrl: string
): Promise<CloudSyncUploadResult> {
  const explicitBase = normalizeRelayUrl(relayUrl);
  const lanBase = getLanRelayUrl();
  const base = explicitBase || lanBase;
  const usedLanRelay = !explicitBase || explicitBase === lanBase;
  if (!base) {
    throw new Error('请先填写同步中转服务地址（Cloudflare Worker 等），或改用「离线压缩码」');
  }

  const { payload, keyStr } = await encryptAndPackBundle(bundle);
  const bodyStr = JSON.stringify({ payload });

  const res = await fetch(`${base}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: bodyStr,
  });

  if (!res.ok) {
    if (!explicitBase && res.status === 404) {
      throw new Error('未填写同步中转地址，且当前站点未启用内置局域网中转；请填写中转地址或改用「离线压缩码」');
    }
    const detail = await res.text().catch(() => '');
    throw new Error(`上传同步包失败 (${res.status}): ${detail || res.statusText}`);
  }

  const data = (await res.json()) as { id?: string; expiresAt?: number };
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

/**
 * 统一解析入口：自动识别
 * 1) 云端加密短码（SL-<id>.<key> 或含 #sync= 的链接，兼容旧 ?sync= 链接）
 * 2) 离线压缩码（SL1:...）
 * 3) 原始 JSON 字符串
 */
export async function resolveSyncInput(
  raw: string,
  relayUrl: string
): Promise<SyncBundle> {
  const token = extractSyncToken(raw);
  if (!token) {
    throw new Error('请输入同步码或粘贴备份内容');
  }

  if (token.startsWith('SL1:')) {
    return decodeOfflineSyncCode(token);
  }

  if (token.startsWith('{')) {
    const parsed = parseSyncInput(token);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.bundle;
  }

  const cloud = parseCloudSyncCode(token);
  if (!cloud) {
    throw new Error('无法识别同步码格式（应为 SL-xxx.yyy、SL1:... 或 JSON）');
  }

  const explicitBase = normalizeRelayUrl(relayUrl);
  const base = explicitBase || getLanRelayUrl();
  if (!base) {
    throw new Error('导入云端同步码需要先填写「同步中转服务地址」');
  }

  const res = await fetch(`${base}/sync/${encodeURIComponent(cloud.id)}`);
  if (res.status === 404) {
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

  const data = (await res.json()) as { payload?: string };
  if (!data?.payload) {
    throw new Error('中转服务返回数据不完整，缺少密文载荷');
  }

  return unpackAndDecryptBundle(data.payload, cloud.keyStr);
}
