import type { ImportedCharacter } from './cardImport.ts';
import { uid } from './id.ts';
import { isLocalBaseUrl } from './llmClient.ts';
import { normalizePlotPlan } from './plotPlan.ts';
import { compareSemver, normalizeSha256, parsePackDependencies, parsePackSummary, parseSemver, type FeedPackSummary, type FeedSchemaVersion } from './feedRegistry.ts';
export * from './feedRegistry.ts';
import { readUiPrefJson, writeUiPref } from './uiPrefs.ts';
import type {
  ApiConfig,
  PlotPlan,
  SidecarTaskType,
  TrpgRulePreset,
  Worldbook,
} from '../types/index.ts';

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
  /** 多源合并时标记来源订阅 URL */
  sourceUrl?: string;
  worldbook?: {
    name: string;
    description?: string;
    globalLore?: string;
    entries: DiscoverFeedEntryInput[];
  };
}

export interface DiscoverFeed {
  /** 订阅源 schema 版本：1（兼容旧清单）或 2（支持 sha256/依赖/摘要） */
  schemaVersion?: FeedSchemaVersion;
  name: string; license: string; description?: string; homepage?: string; generatedAt?: string;
  items: DiscoverCardItem[];
  /** 模组工坊索引：可直接安装的 .starlorepack 列表（可缺省） */
  packs: DiscoverPackItem[];
}

/* ───────────────── 模组工坊：包索引 / 版本检测 / 硬件预设 ───────────────── */

/** 硬件预设：一键把接口配置调成对应档位 */
export type HardwarePresetId =
  | 'local8g'
  | 'igpuTimeout'
  | 'cloudSaver'
  | 'coc7e'
  | 'dnd5e';

export interface DiscoverHardwarePreset {
  id: HardwarePresetId;
  label: string;
  description: string;
  /** 场景标签：本地硬件 / 云端 / 跑团，用于分组展示 */
  group: 'hardware' | 'cloud' | 'trpg';
  /** 套用后写入 ApiConfig 的补丁（不含接口地址与密钥） */
  apiPatch: Partial<ApiConfig>;
  /**
   * 旁路分流策略：只覆盖任务开关，保留用户已填的旁路地址与密钥。
   * 没配旁路模型时只是把策略存下来，等用户填了自动生效。
   */
  sidecarTasks?: Partial<Record<SidecarTaskType, boolean>>;
  /** 跑团预设：套用时写入当前存档的 plot.trpgPreset（仅影响当前存档） */
  trpgPreset?: TrpgRulePreset;
}

/**
 * 五档一键预设：覆盖「本地 8G 均衡 / 核显防超时 / 云端省流 / CoC / DND」五种常见起手式。
 * 采样、超时、后台任务与旁路任务一次配齐，接口地址与密钥永不改动。
 */
export const HARDWARE_PRESETS: DiscoverHardwarePreset[] = [
  {
    id: 'local8g',
    label: '8G 显存均衡档',
    description: '本地 Q4 7B：8K 上下文、输出上限 768、抗复读 mild，关闭思考与后台自动任务，稳而不爆显存。',
    group: 'hardware',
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
    sidecarTasks: {
      summary: true,
      cardRefine: false,
      innerThought: true,
      worldEvolve: true,
      mediaDirector: false,
      characterGen: false,
      extensionGen: false,
    },
  },
  {
    id: 'igpuTimeout',
    label: '核显防超时档',
    description:
      '核显 / 小显存跑本地模型：首字等待放宽到 300 秒、字间空闲 120 秒，上下文与输出压短，关掉思考与后台任务，优先保证「不半路超时」。',
    group: 'hardware',
    apiPatch: {
      contextWindow: 4096,
      maxTokens: 512,
      temperature: 0.7,
      topP: 0.9,
      minP: 0.05,
      antiRepeat: 'mild',
      repeatWindow: 192,
      samplerBackend: 'auto',
      disableThinking: true,
      firstTokenTimeoutSec: 300,
      idleTimeoutSec: 120,
      maxPromptChars: 6000,
      autoRefineCards: false,
      autoSummary: false,
    },
    sidecarTasks: {
      summary: true,
      cardRefine: false,
      innerThought: true,
      worldEvolve: true,
      mediaDirector: false,
      characterGen: true,
      extensionGen: false,
    },
  },
  {
    id: 'cloudSaver',
    label: '云端省流档',
    description: '云端中转：64K 上下文、输出上限 1200、抗复读关闭，关闭自动精修与自动摘要，按量付费更省。',
    group: 'cloud',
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
    sidecarTasks: {
      summary: true,
      cardRefine: false,
      innerThought: true,
      worldEvolve: true,
      mediaDirector: false,
      characterGen: false,
      extensionGen: false,
    },
  },
  {
    id: 'coc7e',
    label: 'CoC 调查跑团',
    description:
      '克苏鲁的呼唤 7e：低温低发散（0.6）、输出 900，开启世界账本自动演化与内心独白，旁路只保留摘要与账本，把跑团规则写进当前存档。',
    group: 'trpg',
    apiPatch: {
      temperature: 0.6,
      topP: 0.9,
      minP: 0.05,
      maxTokens: 900,
      antiRepeat: 'mild',
      repeatWindow: 256,
      autoWorldState: true,
      autoCast: true,
    },
    sidecarTasks: {
      summary: true,
      cardRefine: false,
      innerThought: true,
      worldEvolve: true,
      mediaDirector: false,
      characterGen: false,
      extensionGen: false,
    },
    trpgPreset: 'coc7',
  },
  {
    id: 'dnd5e',
    label: 'DND 冒险跑团',
    description:
      '龙与地下城 5e：节奏更活（0.8）、输出 1200，开启自动登场人物与世界账本演化，跑团规则写进当前存档。',
    group: 'trpg',
    apiPatch: {
      temperature: 0.8,
      topP: 0.95,
      maxTokens: 1200,
      antiRepeat: 'mild',
      repeatWindow: 256,
      autoWorldState: true,
      autoCast: true,
    },
    sidecarTasks: {
      summary: true,
      cardRefine: false,
      innerThought: true,
      worldEvolve: true,
      mediaDirector: false,
      characterGen: false,
      extensionGen: false,
    },
    trpgPreset: 'dnd5e',
  },
];

export function resolveHardwarePreset(id: unknown): DiscoverHardwarePreset | null {
  if (typeof id !== 'string') return null;
  return HARDWARE_PRESETS.find((preset) => preset.id === id) ?? null;
}

/** 预设分组标题：向导与管家按这三组展示 */
export const HARDWARE_PRESET_GROUPS: Array<{
  group: DiscoverHardwarePreset['group'];
  label: string;
}> = [
  { group: 'hardware', label: '本地硬件' },
  { group: 'cloud', label: '云端省流' },
  { group: 'trpg', label: '跑团场景' },
];

/**
 * 生成「一键套用」的配置补丁：
 * - 接口地址与当前档位同族（本地 ↔ 云端）时才改模型名，避免把云端模型名写进本地服务；
 * - 旁路只合并任务开关，保留用户已经填好的地址与密钥；
 * - 其余字段原样套用，用户之后仍可手动微调。
 */
export function buildHardwarePresetPatch(
  id: unknown,
  apiConfig?: Pick<ApiConfig, 'baseUrl' | 'sidecar'> | null
): Partial<ApiConfig> | null {
  const preset = resolveHardwarePreset(id);
  if (!preset) return null;
  const patch: Partial<ApiConfig> = { ...preset.apiPatch };
  const local = apiConfig ? isLocalBaseUrl(apiConfig.baseUrl) : false;
  const presetIsLocal = preset.id === 'local8g' || preset.id === 'igpuTimeout';
  if (apiConfig && local !== presetIsLocal) {
    delete patch.model;
  }
  if (preset.sidecarTasks) {
    const current = apiConfig?.sidecar;
    patch.sidecar = {
      enabled: current?.enabled ?? false,
      fallbackToPrimary: current?.fallbackToPrimary !== false,
      ...(current?.protocol ? { protocol: current.protocol } : {}),
      ...(current?.baseUrl ? { baseUrl: current.baseUrl } : {}),
      ...(current?.apiKey ? { apiKey: current.apiKey } : {}),
      ...(current?.model ? { model: current.model } : {}),
      tasks: { ...(current?.tasks ?? {}), ...preset.sidecarTasks },
    };
  }
  return patch;
}

/**
 * 跑团预设套用到当前存档时生成 plot：跑团规则只影响这一个存档，
 * 因此单独返回给调用方写 updateSessionMeta，避免污染全局配置。
 */
export function buildHardwarePresetPlotPatch(
  id: unknown,
  currentPlot?: Partial<PlotPlan> | null
): PlotPlan | null {
  const preset = resolveHardwarePreset(id);
  if (!preset?.trpgPreset) return null;
  return normalizePlotPlan({
    ...(currentPlot ?? {}),
    trpgPreset: preset.trpgPreset,
    enabled: true,
  });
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
  /** v2：包原始文本 SHA-256（安装前强校验）与依赖包 ID 列表 */
  sha256?: string; dependencies?: string[]; summary?: FeedPackSummary; updatedAt?: string;
  /** 多源合并时标记来源订阅 URL */
  sourceUrl?: string;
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
  const known = new Set(HARDWARE_PRESETS.map((p) => p.id));
  const ids = v.filter((id): id is HardwarePresetId => typeof id === 'string' && known.has(id as HardwarePresetId));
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
  const schemaVersion: FeedSchemaVersion = root?.schemaVersion === 2 ? 2 : 1;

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
    const deps = parsePackDependencies(obj.dependencies);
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
      sha256: normalizeSha256(obj.sha256),
      ...(deps.length > 0 ? { dependencies: deps } : {}),
      summary: parsePackSummary(obj.summary),
      updatedAt: asStr(obj.updatedAt) || undefined,
      pack: inlinePack,
      hardwarePresets: asPresetIds(obj.hardwarePresets),
    });
  }

  return {
    schemaVersion, name: feedName, license: feedLicense,
    description: asStr(root?.description) || undefined,
    homepage: asStr(root?.homepage) || undefined,
    generatedAt: asStr(root?.generatedAt) || undefined,
    items, packs,
  };
}

/* ───────────────── 版本检测（语义化版本，纯函数） ───────────────── */

export type PackUpdateState = 'new' | 'update' | 'same' | 'downgrade' | 'unknown';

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
  const parsed = readUiPrefJson<unknown>(INSTALLED_PACKS_KEY, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const id = key.trim();
    const version = asStr(value);
    if (id && version) out[id] = version;
  }
  return out;
}

/** 记录一个已安装包的版本，返回最新的完整版本表 */
export function recordInstalledPackVersion(id: string, version: string): Record<string, string> {
  const table = readInstalledPackVersions();
  const cleanId = id.trim();
  if (!cleanId) return table;
  table[cleanId] = asStr(version, '0.0.0');
  if (typeof window !== 'undefined') {
    writeUiPref(INSTALLED_PACKS_KEY, JSON.stringify(table));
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
