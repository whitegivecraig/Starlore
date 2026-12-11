import type { ApiConfig, ApiConnection, MediaConfig } from '../types/index.ts';
import type { PersistedState } from '../store/useAppStore.ts';

/**
 * 同步包里的凭据处理
 *
 * 同步码本来是给「自己另一台设备」用的，但实际经常被贴到群里、发给朋友。
 * 密钥跟着同步包走等于把 key 一起送人，所以导出时统一剥掉，接收端再用本机
 * 已有的同名配置档密钥补回来——换设备仍然要自己填一次，但不会误伤本机。
 */

const CONNECTION_SECRETS = ['apiKey', 'proxyToken', 'embeddingApiKey'] as const;

type AnyConnection = ApiConfig | ApiConnection;

function blankMissingSecrets<T extends AnyConnection>(conn: T): T {
  const next = { ...conn } as unknown as Record<string, unknown>;
  for (const field of CONNECTION_SECRETS) {
    if (typeof next[field] === 'string' && next[field]) next[field] = '';
  }
  const sidecar = next.sidecar as Record<string, unknown> | undefined;
  if (sidecar && typeof sidecar === 'object') {
    next.sidecar = { ...sidecar, apiKey: '' };
  }
  return next as unknown as T;
}

function fillFromLocal<T extends AnyConnection>(next: T, local: T | undefined): T {
  if (!local) return next;
  const out = { ...next } as unknown as Record<string, unknown>;
  const source = local as unknown as Record<string, unknown>;
  for (const field of CONNECTION_SECRETS) {
    if (!out[field] && source[field]) out[field] = source[field];
  }
  const sidecar = out.sidecar as Record<string, unknown> | undefined;
  const localSidecar = source.sidecar as Record<string, unknown> | undefined;
  if (sidecar && localSidecar && !sidecar.apiKey && localSidecar.apiKey) {
    out.sidecar = { ...sidecar, apiKey: localSidecar.apiKey };
  }
  return out as unknown as T;
}

/** 导出前清空接口凭据（含各配置档与旁路模型） */
export function stripApiSecrets(config: ApiConfig): ApiConfig {
  const stripped = blankMissingSecrets(config);
  return {
    ...stripped,
    profiles: Array.isArray(stripped.profiles)
      ? stripped.profiles.map((profile) => ({
          ...profile,
          config: blankMissingSecrets(profile.config),
        }))
      : stripped.profiles,
  };
}

/** 导出前清空生图 / 语音凭据 */
export function stripMediaSecrets(media: MediaConfig): MediaConfig {
  return {
    image: { ...media.image, apiKey: '' },
    voice: { ...media.voice, ttsApiKey: '', sttApiKey: '' },
  };
}

/** 整个存档出去之前过一遍 */
export function stripStateSecrets(state: PersistedState): PersistedState {
  return {
    ...state,
    apiConfig: stripApiSecrets(state.apiConfig),
    mediaConfig: stripMediaSecrets(state.mediaConfig),
  };
}

/** 接收端：同步包里没带密钥的字段，用本机同位置的值补回来 */
export function inheritApiSecrets(next: ApiConfig, local: ApiConfig | undefined): ApiConfig {
  if (!local) return next;
  const merged = fillFromLocal(next, local);
  if (!Array.isArray(merged.profiles)) return merged;
  const byId = new Map((local.profiles ?? []).map((profile) => [profile.id, profile]));
  return {
    ...merged,
    profiles: merged.profiles.map((profile) => {
      const localProfile = byId.get(profile.id);
      return localProfile ? { ...profile, config: fillFromLocal(profile.config, localProfile.config) } : profile;
    }),
  };
}

export function inheritMediaSecrets(next: MediaConfig, local: MediaConfig | undefined): MediaConfig {
  if (!local) return next;
  return {
    image: { ...next.image, apiKey: next.image.apiKey || local.image.apiKey },
    voice: {
      ...next.voice,
      ttsApiKey: next.voice.ttsApiKey || local.voice.ttsApiKey,
      sttApiKey: next.voice.sttApiKey || local.voice.sttApiKey,
    },
  };
}
