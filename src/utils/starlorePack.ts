import type {
  Character,
  PlotPlan,
  StarloreExtension,
  TrpgRulePreset,
  Worldbook,
} from '../types/index.ts';
import type { PromptBlock } from './promptPreset.ts';
import type { TextRule } from './regexRules.ts';
import { normalizePlotPlan } from './plotPlan.ts';
import { sha256Hex } from './sha256.ts';
import {
  normalizeThemeTokens,
  sanitizeCustomThemeCss,
  type CustomUiTheme,
} from './uiSkins.ts';

export { sha256Hex } from './sha256.ts';
export {
  INSTALLED_PACK_LEDGER_KEY,
  buildInstalledPackRecord,
  deleteInstalledPackRecord,
  readInstalledPackLedger,
  removeInstalledPackEntities,
  upsertInstalledPackRecord,
  writeInstalledPackLedger,
  type InstalledPackEntities,
  type InstalledPackRecord,
  type PackEntityStore,
} from './packLedger.ts';

export const STARLORE_PACK_FORMAT = 'starlorepack' as const;
export const STARLORE_PACK_VERSION = 2 as const;
export type StarlorePackSchemaVersion = 1 | 2;
const MEDIA_REF_PREFIX = 'media://sha256/';

export interface StarlorePack {
  format: typeof STARLORE_PACK_FORMAT;
  schemaVersion: StarlorePackSchemaVersion;
  createdAt: number;
  id?: string;
  version?: string;
  name: string;
  description?: string;
  /** 按 SHA-256 内容哈希去重的媒体池（头像 / 差分立绘 / 舞台模型 / 角色与世界书 BGM 等） */
  mediaPool: Record<string, string>;
  characters: Character[];
  worldbooks: Worldbook[];
  textRules: TextRule[];
  extensions: StarloreExtension[];
  trpgPreset?: TrpgRulePreset;
  uiSkinId?: string;
  /** v2：可选携带自定义 UI 主题（tokens / customCss），导入导出时均禁止外链 url() 与 @import */
  customTheme?: CustomUiTheme;
  /** v0.3.7：可选携带提示词预设（提示块数组），导入时可一键还原写作风格 */
  promptBlocks?: PromptBlock[];
  /** 提示词预设的展示名，仅用于导入确认摘要 */
  promptPresetName?: string;
  /**
   * 可选携带本包专属的「剧情玩法」规划（前提 / 玩法规则 / 阶段目标 / 严格度）。
   * 安装到已有存档时写入该存档的 plot；不替代角色与世界书内容。
   */
  plot?: PlotPlan;
  /**
   * 外部平台适配标记：安装摘要里注明「从哪来」，便于用户判断来源。
   * 仅元数据，不参与解析校验。
   */
  adaptedFrom?: { platform: string; note?: string };
}

export interface BuildStarlorePackInput {
  id?: string;
  version?: string;
  name: string;
  description?: string;
  /** v2 起允许省略或传空数组（支持纯世界书 / 纯主题 / 纯预设 / 纯扩展包） */
  characters?: Character[];
  worldbooks?: Worldbook[];
  textRules?: TextRule[];
  extensions?: StarloreExtension[];
  /** 可选传入已有媒体池，用于保留/去重已有的 media://sha256/<hash> 引用 */
  mediaPool?: Record<string, string>;
  trpgPreset?: TrpgRulePreset;
  uiSkinId?: string;
  customTheme?: CustomUiTheme;
  promptBlocks?: PromptBlock[];
  promptPresetName?: string;
  /** 包专属剧情规划；缺省时安装不会改动当前存档的 plot */
  plot?: Partial<PlotPlan>;
  /**
   * 外部平台适配标记（SillyTavern / TavernAI 等）。仅写入摘要，
   * 安装时会注明「已适配自哪个平台」。
   */
  adaptedFrom?: { platform: string; note?: string };
}

export interface ParsedStarlorePack {
  pack: StarlorePack;
  deduplicatedMediaCount: number;
  mediaRefsCount: number;
}

function isDeduplicatableMedia(val: string | undefined): val is string {
  return typeof val === 'string' && (val.startsWith('data:') || val.length > 256);
}

function isMediaRef(val: string | undefined): val is string {
  return typeof val === 'string' && val.startsWith(MEDIA_REF_PREFIX);
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

/** 校验并清洗自定义主题，确保 tokens 与 customCss 不包含外链 url() / @import */
export function sanitizePackCustomTheme(raw: unknown): CustomUiTheme | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const tokens = normalizeThemeTokens(raw.tokens);
  const customCss =
    typeof raw.customCss === 'string' ? sanitizeCustomThemeCss(raw.customCss) : '';
  if (Object.keys(tokens).length === 0 && !customCss) return undefined;
  const name =
    typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '自定义 UI 主题';
  const baseTheme =
    raw.baseTheme === 'light' || raw.baseTheme === 'dark' ? raw.baseTheme : undefined;
  return {
    name,
    ...(baseTheme ? { baseTheme } : {}),
    ...(Object.keys(tokens).length > 0 ? { tokens } : {}),
    ...(customCss ? { customCss } : {}),
  };
}

function hasAnyPackContent(obj: Record<string, unknown>): boolean {
  return (
    (Array.isArray(obj.worldbooks) && obj.worldbooks.length > 0) ||
    (Array.isArray(obj.textRules) && obj.textRules.length > 0) ||
    (Array.isArray(obj.extensions) && obj.extensions.length > 0) ||
    (Array.isArray(obj.promptBlocks) && obj.promptBlocks.length > 0) ||
    isPlainRecord(obj.customTheme) ||
    (typeof obj.uiSkinId === 'string' && obj.uiSkinId.trim().length > 0) ||
    (typeof obj.trpgPreset === 'string' && obj.trpgPreset.trim().length > 0) ||
    isPlainRecord(obj.plot)
  );
}

export async function buildStarlorePack(
  input: BuildStarlorePackInput
): Promise<{ pack: StarlorePack; mediaRefsCount: number; uniqueMediaCount: number }> {
  const mediaPool: Record<string, string> = {};
  const seedPool = isPlainRecord(input.mediaPool) ? input.mediaPool : {};
  const seenHashes = new Set<string>();
  let mediaRefsCount = 0;

  const internMedia = async (val: string | undefined): Promise<string | undefined> => {
    if (!val) return val;
    if (isMediaRef(val)) {
      const hash = val.slice(MEDIA_REF_PREFIX.length);
      if (hash && !isUnsafeKey(hash)) {
        const seeded = seedPool[hash];
        if (typeof seeded === 'string' && !mediaPool[hash]) mediaPool[hash] = seeded;
        seenHashes.add(hash);
        mediaRefsCount += 1;
        return `${MEDIA_REF_PREFIX}${hash}`;
      }
      return val;
    }
    if (!isDeduplicatableMedia(val)) return val;
    const hash = await sha256Hex(val);
    if (!mediaPool[hash]) mediaPool[hash] = val;
    seenHashes.add(hash);
    mediaRefsCount += 1;
    return `${MEDIA_REF_PREFIX}${hash}`;
  };

  const characters: Character[] = [];
  for (const ch of input.characters ?? []) {
    const avatar = (await internMedia(ch.avatar)) ?? ch.avatar;
    const bgmUrl = await internMedia(ch.bgmUrl);
    const modelUrl = await internMedia(ch.stageModel?.modelUrl);
    let emotionAvatars = ch.emotionAvatars;
    if (ch.emotionAvatars) {
      const nextSprites: NonNullable<Character['emotionAvatars']> = {};
      for (const [k, url] of Object.entries(ch.emotionAvatars)) {
        if (!url) continue;
        const ref = await internMedia(url);
        if (ref) nextSprites[k as keyof typeof nextSprites] = ref;
      }
      emotionAvatars = nextSprites;
    }
    characters.push({
      ...ch,
      avatar,
      ...(bgmUrl !== undefined ? { bgmUrl } : {}),
      ...(ch.stageModel
        ? { stageModel: { ...ch.stageModel, ...(modelUrl !== undefined ? { modelUrl } : {}) } }
        : {}),
      ...(emotionAvatars ? { emotionAvatars } : {}),
    });
  }

  const worldbooks: Worldbook[] = [];
  for (const wb of input.worldbooks ?? []) {
    const bgmUrl = await internMedia(wb.bgmUrl);
    worldbooks.push(bgmUrl !== undefined ? { ...wb, bgmUrl } : { ...wb });
  }

  const textRules = input.textRules ?? [];
  const extensions = input.extensions ?? [];
  const customTheme = sanitizePackCustomTheme(input.customTheme);
  const fallbackName =
    characters[0]?.name ||
    worldbooks[0]?.name ||
    customTheme?.name ||
    input.promptPresetName?.trim() ||
    extensions[0]?.name ||
    '星语模组包';

  return {
    pack: {
      format: STARLORE_PACK_FORMAT,
      schemaVersion: STARLORE_PACK_VERSION,
      createdAt: Date.now(),
      ...(input.id?.trim() ? { id: input.id.trim() } : {}),
      ...(input.version?.trim() ? { version: input.version.trim() } : {}),
      name: input.name.trim() || fallbackName,
      ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      mediaPool,
      characters,
      worldbooks,
      textRules,
      extensions,
      ...(input.trpgPreset ? { trpgPreset: input.trpgPreset } : {}),
      ...(input.uiSkinId ? { uiSkinId: input.uiSkinId } : {}),
      ...(customTheme ? { customTheme } : {}),
      ...(input.promptBlocks && input.promptBlocks.length > 0
        ? { promptBlocks: input.promptBlocks }
        : {}),
      ...(input.promptPresetName?.trim()
        ? { promptPresetName: input.promptPresetName.trim() }
        : {}),
      ...(input.plot ? { plot: normalizePlotPlan(input.plot) } : {}),
      ...(input.adaptedFrom?.platform?.trim()
        ? {
            adaptedFrom: {
              platform: input.adaptedFrom.platform.trim(),
              ...(input.adaptedFrom.note?.trim()
                ? { note: input.adaptedFrom.note.trim() }
                : {}),
            },
          }
        : {}),
    },
    mediaRefsCount,
    uniqueMediaCount: Math.max(Object.keys(mediaPool).length, seenHashes.size),
  };
}

export function isStarlorePackPayload(raw: unknown): raw is StarlorePack {
  if (!isPlainRecord(raw)) return false;
  if (raw.format !== STARLORE_PACK_FORMAT) return false;
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1 && raw.schemaVersion !== 2) {
    return false;
  }
  if (raw.characters !== undefined && !Array.isArray(raw.characters)) return false;
  return Array.isArray(raw.characters) || hasAnyPackContent(raw);
}

export function parseStarlorePack(rawInput: string | unknown): ParsedStarlorePack | null {
  let obj: unknown = rawInput;
  if (typeof rawInput === 'string') {
    try {
      obj = JSON.parse(rawInput);
    } catch {
      return null;
    }
  }
  if (!isStarlorePackPayload(obj)) return null;

  const mediaPool: Record<string, string> = {};
  if (isPlainRecord(obj.mediaPool)) {
    for (const [k, v] of Object.entries(obj.mediaPool)) {
      if (!isUnsafeKey(k) && typeof v === 'string') mediaPool[k] = v;
    }
  }
  const seenHashes = new Set<string>();
  let mediaRefsCount = 0;

  const resolveMedia = (val: string | undefined): string | undefined => {
    if (!isMediaRef(val)) return val;
    const hash = val.slice(MEDIA_REF_PREFIX.length);
    if (!hash || isUnsafeKey(hash)) return val;
    seenHashes.add(hash);
    mediaRefsCount += 1;
    return mediaPool[hash] ?? val;
  };

  const rawCharacters = Array.isArray(obj.characters) ? obj.characters : [];
  const characters = rawCharacters.map((ch) => {
    const avatar = resolveMedia(ch.avatar) ?? ch.avatar;
    const bgmUrl = resolveMedia(ch.bgmUrl);
    const modelUrl = resolveMedia(ch.stageModel?.modelUrl);
    let emotionAvatars = ch.emotionAvatars;
    if (ch.emotionAvatars) {
      const nextSprites: NonNullable<Character['emotionAvatars']> = {};
      for (const [k, url] of Object.entries(ch.emotionAvatars)) {
        if (!url) continue;
        const restored = resolveMedia(url);
        if (restored) nextSprites[k as keyof typeof nextSprites] = restored;
      }
      emotionAvatars = nextSprites;
    }
    return {
      ...ch,
      avatar,
      ...(bgmUrl !== undefined ? { bgmUrl } : {}),
      ...(ch.stageModel
        ? { stageModel: { ...ch.stageModel, ...(modelUrl !== undefined ? { modelUrl } : {}) } }
        : {}),
      ...(emotionAvatars ? { emotionAvatars } : {}),
    };
  });

  const rawWorldbooks = Array.isArray(obj.worldbooks) ? obj.worldbooks : [];
  const worldbooks = rawWorldbooks.map((wb) => {
    const bgmUrl = resolveMedia(wb.bgmUrl);
    return bgmUrl !== undefined ? { ...wb, bgmUrl } : wb;
  });

  const customTheme = sanitizePackCustomTheme(obj.customTheme);
  const { customTheme: _ignoredTheme, ...rest } = obj;
  const uniqueKeys = Math.max(Object.keys(mediaPool).length, seenHashes.size);
  const schemaVersion: StarlorePackSchemaVersion = obj.schemaVersion === 2 ? 2 : 1;

  return {
    pack: {
      ...rest,
      schemaVersion,
      name: typeof rest.name === 'string' && rest.name.trim() ? rest.name.trim() : '星语模组包',
      mediaPool,
      characters,
      worldbooks,
      textRules: Array.isArray(rest.textRules) ? rest.textRules : [],
      extensions: Array.isArray(rest.extensions) ? rest.extensions : [],
      ...(customTheme ? { customTheme } : {}),
    },
    deduplicatedMediaCount: Math.max(0, mediaRefsCount - uniqueKeys),
    mediaRefsCount,
  };
}

export interface StarlorePackSummary {
  name: string;
  schemaVersion: StarlorePackSchemaVersion;
  characters: number;
  worldbooks: number;
  textRules: number;
  extensions: number;
  promptBlocks: number;
  promptPresetName?: string;
  uiSkinId?: string;
  hasCustomTheme?: boolean;
  customThemeName?: string;
  trpgPreset?: string;
  /** 是否携带包专属剧情规划（前提 / 规则 / 阶段目标） */
  hasPlot?: boolean;
  /** 外部平台适配来源（SillyTavern / TavernAI 等），仅展示用 */
  adaptedFrom?: { platform: string; note?: string };
  /** 包内媒体引用总数 */
  mediaRefs: number;
  /** 因内容哈希去重而少传输的媒体次数 */
  deduplicatedMedia: number;
}

/** 导入确认摘要：只做统计展示，不修改任何状态 */
export function summarizeStarlorePack(parsed: ParsedStarlorePack): StarlorePackSummary {
  const { pack, mediaRefsCount, deduplicatedMediaCount } = parsed;
  return {
    name: pack.name,
    schemaVersion: pack.schemaVersion === 2 ? 2 : 1,
    characters: pack.characters.length,
    worldbooks: pack.worldbooks.length,
    textRules: pack.textRules.length,
    extensions: pack.extensions.length,
    promptBlocks: pack.promptBlocks?.length ?? 0,
    ...(pack.promptPresetName ? { promptPresetName: pack.promptPresetName } : {}),
    ...(pack.uiSkinId ? { uiSkinId: pack.uiSkinId } : {}),
    ...(pack.customTheme ? { hasCustomTheme: true, customThemeName: pack.customTheme.name } : {}),
    ...(pack.trpgPreset ? { trpgPreset: pack.trpgPreset } : {}),
    ...(pack.plot ? { hasPlot: true } : {}),
    ...(pack.adaptedFrom?.platform?.trim()
      ? {
          adaptedFrom: {
            platform: pack.adaptedFrom.platform.trim(),
            ...(pack.adaptedFrom.note?.trim() ? { note: pack.adaptedFrom.note.trim() } : {}),
          },
        }
      : {}),
    mediaRefs: mediaRefsCount,
    deduplicatedMedia: deduplicatedMediaCount,
  };
}
