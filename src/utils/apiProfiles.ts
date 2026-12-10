import type { ApiConfig, ApiConnection, ApiProfile } from '../types/index.ts';
import { uid } from './id.ts';

/**
 * 接口配置档（v0.3.9）：一个 ApiConfig 顶层字段始终是「当前生效档位」的镜像，
 * profiles 里另存其它档位的完整连接参数。这样所有读 apiConfig 的运行时代码零改动，
 * 旧存档、同步包、保险库也只需 spread 即可天然兼容。
 */

function connectionOf(config: ApiConfig): ApiConnection {
  const { profiles: _profiles, activeProfileId: _activeProfileId, ...rest } = config;
  return rest;
}

function validProfiles(config: ApiConfig): ApiProfile[] {
  return Array.isArray(config.profiles)
    ? config.profiles.filter(
        (p): p is ApiProfile =>
          !!p && typeof p.id === 'string' && typeof p.name === 'string' && !!p.config
      )
    : [];
}

function uniqueName(base: string, used: Set<string>): string {
  const name = base.trim() || '新接口';
  if (!used.has(name)) return name;
  let i = 2;
  while (used.has(`${name}（${i}）`)) i += 1;
  return `${name}（${i}）`;
}

/** 按 Base URL / 协议猜一个看得懂的档位名前缀 */
export function suggestProfileName(config: ApiConfig): string {
  const url = (config.baseUrl || '').trim().toLowerCase();
  const protocol = (config.protocol || '').toLowerCase();
  if (url.includes('deepseek')) return 'DeepSeek';
  if (url.includes('openai.com')) return 'OpenAI';
  if (url.includes('anthropic')) return 'Claude 原生';
  if (url.includes('generativelanguage') || url.includes('gemini')) return 'Gemini 原生';
  if (url.includes('bigmodel.cn') || url.includes('z.ai')) return '智谱 GLM';
  if (url.includes('siliconflow')) return '硅基流动';
  if (/127\.0\.0\.1|localhost|0\.0\.0\.0/.test(url)) return '本地服务';
  if (protocol === 'anthropic') return 'Claude 原生';
  if (protocol === 'gemini') return 'Gemini 原生';
  try {
    const host = new URL(url).hostname.replace(/^api\./, '');
    if (host) return host;
  } catch {
    // 非法/空 URL 走兜底
  }
  return '自定义接口';
}

/** 旧存档首次使用时自动建一个当前配置的档位；脏数据也会在这里收敛 */
export function ensureApiProfiles(config: ApiConfig): ApiConfig {
  const profiles = validProfiles(config);
  if (!profiles.length) {
    const now = Date.now();
    const profile: ApiProfile = {
      id: uid('api'),
      name: suggestProfileName(config),
      config: connectionOf(config),
      createdAt: now,
      updatedAt: now,
    };
    return { ...config, profiles: [profile], activeProfileId: profile.id };
  }
  const activeId =
    profiles.find((p) => p.id === config.activeProfileId)?.id ?? profiles[0].id;
  return profiles.length === config.profiles?.length && activeId === config.activeProfileId
    ? config
    : { ...config, profiles, activeProfileId: activeId };
}

/** 当前档位ID（永远指向一个真实存在的档位） */
export function activeProfileOf(config: ApiConfig): ApiProfile | undefined {
  const profiles = validProfiles(config);
  return profiles.find((p) => p.id === config.activeProfileId) ?? profiles[0];
}

/** 把顶层字段回写进当前档位——每次编辑接口参数后调用 */
export function mirrorActiveProfile(config: ApiConfig): ApiConfig {
  const withProfiles = ensureApiProfiles(config);
  const profiles = withProfiles.profiles!;
  const activeId = withProfiles.activeProfileId!;
  const next = profiles.map((p) =>
    p.id === activeId ? { ...p, config: connectionOf(withProfiles), updatedAt: Date.now() } : p
  );
  return { ...withProfiles, profiles: next };
}

/** 把当前配置另存为一档，并切过去（新档与当前档内容相同） */
export function saveApiProfile(config: ApiConfig, name?: string): ApiConfig {
  const withProfiles = ensureApiProfiles(config);
  const profiles = withProfiles.profiles!;
  const used = new Set(profiles.map((p) => p.name));
  const now = Date.now();
  const profile: ApiProfile = {
    id: uid('api'),
    name: uniqueName(name || suggestProfileName(config), used),
    config: connectionOf(withProfiles),
    createdAt: now,
    updatedAt: now,
  };
  return {
    ...withProfiles,
    profiles: [...profiles, profile],
    activeProfileId: profile.id,
  };
}

/** 切换档位：先保存当前编辑，再把目标档位整组载入顶层字段 */
export function switchApiProfile(config: ApiConfig, id: string): ApiConfig {
  const synced = mirrorActiveProfile(config);
  const profiles = synced.profiles!;
  const target = profiles.find((p) => p.id === id);
  if (!target) return config;
  return {
    ...target.config,
    profiles,
    activeProfileId: target.id,
  };
}

/** 重命名档位（重名自动加后缀），不影响顶层生效配置 */
export function renameApiProfile(config: ApiConfig, id: string, name: string): ApiConfig {
  const trimmed = name.trim();
  const profiles = validProfiles(config);
  const target = profiles.find((p) => p.id === id);
  if (!trimmed || !target || target.name === trimmed) return config;
  const used = new Set(profiles.filter((p) => p.id !== id).map((p) => p.name));
  const finalName = uniqueName(trimmed, used);
  return {
    ...config,
    profiles: profiles.map((p) =>
      p.id === id ? { ...p, name: finalName, updatedAt: Date.now() } : p
    ),
  };
}

/** 删除档位；删掉当前档位时自动切到剩余第一档，最后一档不允许删除 */
export function deleteApiProfile(config: ApiConfig, id: string): ApiConfig {
  const profiles = validProfiles(config);
  if (profiles.length <= 1) return config;
  const remaining = profiles.filter((p) => p.id !== id);
  if (remaining.length === profiles.length) return config;
  if (config.activeProfileId !== id) return { ...config, profiles: remaining };
  const first = remaining[0];
  return {
    ...first.config,
    profiles: remaining,
    activeProfileId: first.id,
  };
}
