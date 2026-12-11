import type { ImportedCharacter } from './cardImport.ts';
import { uid } from './id.ts';
import { isLocalBaseUrl } from './llmClient.ts';
import type { ApiConfig, Worldbook } from '../types/index.ts';

export interface DiscoverFeedEntryInput {
  title: string;
  keywords: string[];
  content: string;
  order?: number;
  alwaysActive?: boolean;
}

export interface DiscoverCardItem {
  id: string;
  name: string;
  avatar: string;
  tagline: string;
  tags: string[];
  license: string;
  author?: string;
  personality: string;
  speakingStyle: string;
  scenario: string;
  firstMessage: string;
  exampleDialogue?: string;
  relationships?: string;
  worldbook?: {
    name: string;
    description?: string;
    globalLore?: string;
    entries: DiscoverFeedEntryInput[];
  };
}

export interface DiscoverFeed {
  name: string;
  license: string;
  items: DiscoverCardItem[];
  /** 模组工坊索引：可直接安装的 .starlorepack 列表（可缺省） */
  packs: DiscoverPackItem[];
}

/* ───────────────── 模组工坊：包索引 / 版本检测 / 硬件预设 ───────────────── */

/** 硬件预设：一键把接口配置调成对应档位 */
export type HardwarePresetId = 'local8g' | 'cloudSaver';

export interface DiscoverHardwarePreset {
  id: HardwarePresetId;
  label: string;
  description: string;
  /** 套用后写入 ApiConfig 的补丁（不含接口地址与密钥） */
  apiPatch: Partial<ApiConfig>;
}

/**
 * 两档常用预设：
 * - local8g：8G 显存本地推理，缩上下文与输出长度、关掉额外后台任务，避免爆显存；
 * - cloudSaver：云端中转按量付费，拉长上下文但关掉自动精修/自动摘要，省 Token。
 */
export const HARDWARE_PRESETS: DiscoverHardwarePreset[] = [
  {
    id: 'local8g',
    label: '8G 显存本地档',
    description: '本地 Q4 7B：8K 上下文、输出上限 768、抗复读 mild，关闭思考与后台自动任务，稳而不爆显存。',
    apiPatch: {
      model: 'qwen2.5-7b-instruct',
      contextWindow: 8192,
      maxTokens: 768,
      temperature: 0.75,
      topP: 0.9,
      minP: 0.05,
      antiRepeat: 'mild',
      repeatWindow: 256,
      samplerBackend: 'lmstudio',
      disableThinking: true,
      autoRefineCards: false,
      autoSummary: false,
      maxPromptChars: 9000,
    },
  },
  {
    id: 'cloudSaver',
    label: '云端省流档',
    description: '云端中转：64K 上下文、输出上限 1200、抗复读关闭，关闭自动精修与自动摘要，按量付费更省。',
    apiPatch: {
      model: 'deepseek-chat',
      contextWindow: 65536,
      maxTokens: 1200,
      temperature: 0.8,
      topP: 0.95,
      antiRepeat: 'off',
      samplerBackend: 'generic',
      disableThinking: false,
      autoRefineCards: false,
      autoSummary: false,
      maxPromptChars: 16000,
    },
  },
];

export function resolveHardwarePreset(id: unknown): DiscoverHardwarePreset | null {
  if (typeof id !== 'string') return null;
  return HARDWARE_PRESETS.find((preset) => preset.id === id) ?? null;
}

/**
 * 生成「一键套用」的配置补丁：
 * - 接口地址与当前档位同族（本地 ↔ 云端）时才改模型名，避免把云端模型名写进本地服务；
 * - 其余字段原样套用，用户之后仍可手动微调。
 */
export function buildHardwarePresetPatch(
  id: unknown,
  apiConfig?: Pick<ApiConfig, 'baseUrl'> | null
): Partial<ApiConfig> | null {
  const preset = resolveHardwarePreset(id);
  if (!preset) return null;
  const patch: Partial<ApiConfig> = { ...preset.apiPatch };
  const local = apiConfig ? isLocalBaseUrl(apiConfig.baseUrl) : false;
  const presetIsLocal = preset.id === 'local8g';
  if (apiConfig && local !== presetIsLocal) {
    delete patch.model;
  }
  return patch;
}

/** 工坊索引里的一个模组包条目 */
export interface DiscoverPackItem {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  license: string;
  tags: string[];
  /** 运行本包所需的最低应用版本（可缺省 = 不限制） */
  minAppVersion?: string;
  /** 包体积（字节），用于展示下载成本 */
  sizeBytes?: number;
  /** 远程 .starlorepack 地址；与内联 pack 二选一 */
  downloadUrl?: string;
  /** 订阅源内联的完整 .starlorepack（离线直装） */
  pack?: unknown;
  /** 该包推荐的硬件预设 */
  hardwarePresets: HardwarePresetId[];
}

function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback;
}

function asTags(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    : [];
}

function asPresetIds(v: unknown): HardwarePresetId[] {
  if (!Array.isArray(v)) return HARDWARE_PRESETS.map((p) => p.id);
  const ids = v.filter(
    (id): id is HardwarePresetId =>
      id === 'local8g' || id === 'cloudSaver'
  );
  return ids.length > 0 ? Array.from(new Set(ids)) : HARDWARE_PRESETS.map((p) => p.id);
}

export function parseDiscoverFeedJson(rawText: string): DiscoverFeed {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('订阅源不是合法的 JSON 格式');
  }

  const root =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;

  const rawItems = Array.isArray(parsed)
    ? parsed
    : Array.isArray(root?.items)
      ? root.items
      : null;
  const rawPacks = Array.isArray(root?.packs) ? root.packs : [];

  if (!rawItems && rawPacks.length === 0) {
    throw new Error('订阅源缺少 items 或 packs 数组');
  }

  const feedLicense = asStr(root?.license, '未声明（导入前请自行确认授权）');
  const feedName = asStr(root?.name, '自定义订阅源');

  const items: DiscoverCardItem[] = [];
  for (let i = 0; i < (rawItems?.length ?? 0); i += 1) {
    const row = rawItems?.[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const obj = row as Record<string, unknown>;
    const name = asStr(obj.name);
    if (!name) continue;

    const tags = Array.isArray(obj.tags)
      ? obj.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [];

    let worldbook: DiscoverCardItem['worldbook'];
    if (obj.worldbook && typeof obj.worldbook === 'object' && !Array.isArray(obj.worldbook)) {
      const wb = obj.worldbook as Record<string, unknown>;
      const wbName = asStr(wb.name);
      const rawEntries = Array.isArray(wb.entries) ? wb.entries : [];
      const entries: DiscoverFeedEntryInput[] = [];
      for (const e of rawEntries) {
        if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
        const eo = e as Record<string, unknown>;
        const title = asStr(eo.title);
        const content = asStr(eo.content);
        if (!title || !content) continue;
        entries.push({
          title,
          keywords: Array.isArray(eo.keywords)
            ? eo.keywords.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
            : [],
          content,
          order: typeof eo.order === 'number' ? eo.order : 100,
          alwaysActive: Boolean(eo.alwaysActive),
        });
      }
      if (wbName || entries.length > 0) {
        worldbook = {
          name: wbName || `${name}的世界观`,
          description: asStr(wb.description),
          globalLore: asStr(wb.globalLore),
          entries,
        };
      }
    }

    items.push({
      id: asStr(obj.id, `feed-${i}`),
      name,
      avatar: asStr(obj.avatar, '🌟'),
      tagline: asStr(obj.tagline),
      tags,
      license: asStr(obj.license, feedLicense),
      author: asStr(obj.author) || undefined,
      personality: asStr(obj.personality),
      speakingStyle: asStr(obj.speakingStyle),
      scenario: asStr(obj.scenario),
      firstMessage: asStr(obj.firstMessage, `*${name} 看向 {{user}}。*\n\n“你好，{{user}}。”`),
      exampleDialogue: asStr(obj.exampleDialogue) || undefined,
      relationships: asStr(obj.relationships) || undefined,
      worldbook,
    });
  }

  const packs: DiscoverPackItem[] = [];
  for (let i = 0; i < rawPacks.length; i += 1) {
    const row = rawPacks[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const obj = row as Record<string, unknown>;
    const name = asStr(obj.name);
    if (!name) continue;
    const downloadUrl = asStr(obj.downloadUrl);
    const inlinePack =
      obj.pack && typeof obj.pack === 'object' && !Array.isArray(obj.pack) ? obj.pack : undefined;
    // 既没有内联包也没有下载地址的条目无法直装，直接跳过
    if (!downloadUrl && !inlinePack) continue;
    const size = typeof obj.sizeBytes === 'number' && Number.isFinite(obj.sizeBytes)
      ? Math.max(0, Math.round(obj.sizeBytes))
      : undefined;
    packs.push({
      id: asStr(obj.id, `pack-${i}`),
      name,
      version: asStr(obj.version, '0.0.0'),
      description: asStr(obj.description),
      author: asStr(obj.author) || undefined,
      license: asStr(obj.license, feedLicense),
      tags: asTags(obj.tags),
      minAppVersion: asStr(obj.minAppVersion) || undefined,
      sizeBytes: size,
      downloadUrl: downloadUrl || undefined,
      pack: inlinePack,
      hardwarePresets: asPresetIds(obj.hardwarePresets),
    });
  }

  return { name: feedName, license: feedLicense, items, packs };
}

/* ───────────────── 版本检测（语义化版本，纯函数） ───────────────── */

export type PackUpdateState = 'new' | 'update' | 'same' | 'downgrade' | 'unknown';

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

export function isNewerVersion(candidate: unknown, base: unknown): boolean {
  return compareSemver(candidate, base) > 0;
}

/** 远程版本相对于本地已装版本处于什么状态（用于工坊卡片上的「可更新」角标） */
export function resolvePackUpdateState(
  remoteVersion: unknown,
  installedVersion?: unknown
): PackUpdateState {
  if (!parseSemver(remoteVersion)) return 'unknown';
  if (!parseSemver(installedVersion)) return 'new';
  const cmp = compareSemver(remoteVersion, installedVersion);
  return cmp > 0 ? 'update' : cmp < 0 ? 'downgrade' : 'same';
}

/** 把索引和本地已装版本对齐，给每个包打上更新状态 */
export function annotatePackIndex(
  packs: readonly DiscoverPackItem[],
  installed: Record<string, string> = {}
): Array<DiscoverPackItem & { updateState: PackUpdateState; installedVersion?: string }> {
  return packs.map((pack) => {
    const installedVersion = installed[pack.id];
    return {
      ...pack,
      installedVersion,
      updateState: resolvePackUpdateState(pack.version, installedVersion),
    };
  });
}

const INSTALLED_PACKS_KEY = 'starlore.packs.v1';

/** 读取本地已安装模组包的 id → 版本表（Node / SSR 下返回空表） */
export function readInstalledPackVersions(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(INSTALLED_PACKS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const id = key.trim();
      const version = asStr(value);
      if (id && version) out[id] = version;
    }
    return out;
  } catch {
    return {};
  }
}

/** 记录一个已安装包的版本，返回最新的完整版本表 */
export function recordInstalledPackVersion(id: string, version: string): Record<string, string> {
  const table = readInstalledPackVersions();
  const cleanId = id.trim();
  if (!cleanId) return table;
  table[cleanId] = asStr(version, '0.0.0');
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(INSTALLED_PACKS_KEY, JSON.stringify(table));
    } catch {
      // 隐私模式写不进去：本次会话仍按已安装处理
    }
  }
  return table;
}

export function toImportedCharacter(item: DiscoverCardItem): ImportedCharacter {
  let attachWorldbook: Worldbook | undefined;
  if (item.worldbook) {
    attachWorldbook = {
      id: uid('wb'),
      name: item.worldbook.name,
      description: item.worldbook.description || '',
      globalLore: item.worldbook.globalLore || '',
      entries: item.worldbook.entries.map((e) => ({
        id: uid('wbe'),
        title: e.title,
        keywords: e.keywords,
        content: e.content,
        enabled: true,
        order: e.order ?? 100,
        alwaysActive: Boolean(e.alwaysActive),
      })),
    };
  }

  return {
    id: uid('char'),
    name: item.name,
    avatar: item.avatar || '🌟',
    tagline: item.tagline,
    personality: item.personality,
    scenario: item.scenario,
    speakingStyle: item.speakingStyle,
    firstMessage: item.firstMessage,
    exampleDialogue: item.exampleDialogue ?? '',
    relationships: item.relationships,
    createdAt: Date.now(),
    origin: 'manual',
    attachWorldbook,
  };
}
