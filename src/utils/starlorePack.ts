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

export { sha256Hex } from './sha256.ts';

export const STARLORE_PACK_FORMAT = 'starlorepack' as const;
export const STARLORE_PACK_VERSION = 1 as const;
const MEDIA_REF_PREFIX = 'media://sha256/';

export interface StarlorePack {
  format: typeof STARLORE_PACK_FORMAT;
  schemaVersion: typeof STARLORE_PACK_VERSION;
  createdAt: number;
  name: string;
  description?: string;
  /** 按 SHA-256 内容哈希去重的媒体池（头像 / 差分立绘 / 舞台模型等） */
  mediaPool: Record<string, string>;
  characters: Character[];
  worldbooks: Worldbook[];
  textRules: TextRule[];
  extensions: StarloreExtension[];
  trpgPreset?: TrpgRulePreset;
  uiSkinId?: string;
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
  name: string;
  description?: string;
  characters: Character[];
  worldbooks?: Worldbook[];
  textRules?: TextRule[];
  extensions?: StarloreExtension[];
  trpgPreset?: TrpgRulePreset;
  uiSkinId?: string;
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

export async function buildStarlorePack(
  input: BuildStarlorePackInput
): Promise<{ pack: StarlorePack; mediaRefsCount: number; uniqueMediaCount: number }> {
  const mediaPool: Record<string, string> = {};
  let mediaRefsCount = 0;

  const internMedia = async (val: string | undefined): Promise<string | undefined> => {
    if (!isDeduplicatableMedia(val)) return val;
    const hash = await sha256Hex(val);
    if (!mediaPool[hash]) mediaPool[hash] = val;
    mediaRefsCount += 1;
    return `${MEDIA_REF_PREFIX}${hash}`;
  };

  const characters: Character[] = [];
  for (const ch of input.characters) {
    const avatar = (await internMedia(ch.avatar)) ?? ch.avatar;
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
      ...(ch.stageModel
        ? { stageModel: { ...ch.stageModel, ...(modelUrl !== undefined ? { modelUrl } : {}) } }
        : {}),
      ...(emotionAvatars ? { emotionAvatars } : {}),
    });
  }

  return {
    pack: {
      format: STARLORE_PACK_FORMAT,
      schemaVersion: STARLORE_PACK_VERSION,
      createdAt: Date.now(),
      name: input.name.trim() || characters[0]?.name || '星语模组包',
      ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      mediaPool,
      characters,
      worldbooks: input.worldbooks ?? [],
      textRules: input.textRules ?? [],
      extensions: input.extensions ?? [],
      ...(input.trpgPreset ? { trpgPreset: input.trpgPreset } : {}),
      ...(input.uiSkinId ? { uiSkinId: input.uiSkinId } : {}),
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
    uniqueMediaCount: Object.keys(mediaPool).length,
  };
}

export function isStarlorePackPayload(raw: unknown): raw is StarlorePack {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return obj.format === STARLORE_PACK_FORMAT && Array.isArray(obj.characters);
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

  const mediaPool =
    obj.mediaPool && typeof obj.mediaPool === 'object' ? (obj.mediaPool as Record<string, string>) : {};
  let mediaRefsCount = 0;

  const resolveMedia = (val: string | undefined): string | undefined => {
    if (!val || !val.startsWith(MEDIA_REF_PREFIX)) return val;
    mediaRefsCount += 1;
    const hash = val.slice(MEDIA_REF_PREFIX.length);
    return mediaPool[hash] ?? val;
  };

  const characters = obj.characters.map((ch) => {
    const avatar = resolveMedia(ch.avatar) ?? ch.avatar;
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
      ...(ch.stageModel
        ? { stageModel: { ...ch.stageModel, ...(modelUrl !== undefined ? { modelUrl } : {}) } }
        : {}),
      ...(emotionAvatars ? { emotionAvatars } : {}),
    };
  });

  const uniqueKeys = Object.keys(mediaPool).length;
  return {
    pack: {
      ...obj,
      characters,
      worldbooks: Array.isArray(obj.worldbooks) ? obj.worldbooks : [],
      textRules: Array.isArray(obj.textRules) ? obj.textRules : [],
      extensions: Array.isArray(obj.extensions) ? obj.extensions : [],
    },
    deduplicatedMediaCount: Math.max(0, mediaRefsCount - uniqueKeys),
    mediaRefsCount,
  };
}

export interface StarlorePackSummary {
  name: string;
  characters: number;
  worldbooks: number;
  textRules: number;
  extensions: number;
  promptBlocks: number;
  promptPresetName?: string;
  uiSkinId?: string;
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
    characters: pack.characters.length,
    worldbooks: pack.worldbooks.length,
    textRules: pack.textRules.length,
    extensions: pack.extensions.length,
    promptBlocks: pack.promptBlocks?.length ?? 0,
    ...(pack.promptPresetName ? { promptPresetName: pack.promptPresetName } : {}),
    ...(pack.uiSkinId ? { uiSkinId: pack.uiSkinId } : {}),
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
