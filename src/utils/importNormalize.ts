import type { Character } from '../types/index.ts';

const EMOTION_KEYS = ['neutral', 'happy', 'sad', 'angry', 'shy', 'surprised'] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asStr(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asStrArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** 仅允许安全的媒体 URL 协议（拒绝 javascript: / 任意本地路径） */
export function isSafeMediaUrl(value: string): boolean {
  return /^(?:https?:\/\/|data:image\/|data:audio\/|blob:)/i.test(value.trim());
}

/** 只保留合法且不重复的 RegExp flags；u 与 v 互斥时保留 u；全空时回落到 g */
export function sanitizeRegexFlags(flags: string): string {
  const seen = new Set<string>();
  for (const ch of flags) {
    if ('dgimsuvy'.includes(ch)) seen.add(ch);
  }
  if (seen.has('u') && seen.has('v')) seen.delete('v');
  return seen.size ? [...seen].join('') : 'g';
}

/** 酒馆正则脚本 findRegex → 本应用文本规则字段（保留原始合法 flags） */
export function mapRegexScriptFind(findRaw: string): {
  find: string;
  isRegex: boolean;
  flags: string;
} {
  const match = /^\/(.+)\/([dgimsuvy]*)$/.exec(findRaw.trim());
  if (match) return { find: match[1], isRegex: true, flags: sanitizeRegexFlags(match[2]) };
  return { find: findRaw.trim(), isRegex: true, flags: 'g' };
}

/** 归一化媒体池字典，过滤数组、非字符串值与原型污染键 */
export function normalizeMediaPool(value: unknown): Record<string, string> | undefined {
  const raw = asRecord(value);
  if (!raw) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (typeof v === 'string') out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export function normalizeEmotionAvatars(value: unknown): Character['emotionAvatars'] | undefined {
  const raw = asRecord(value);
  if (!raw) return undefined;
  const out: NonNullable<Character['emotionAvatars']> = {};
  for (const key of EMOTION_KEYS) {
    const v = asStr(raw[key]).trim();
    if (v) out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export function normalizeStageModel(value: unknown): Character['stageModel'] | undefined {
  const raw = asRecord(value);
  if (!raw) return undefined;
  const type = asStr(raw.type);
  if (type !== 'none' && type !== 'sprite' && type !== 'vrm' && type !== 'live2d' && type !== 'rig') {
    return undefined;
  }
  const modelUrl = asStr(raw.modelUrl).trim();
  return { type, ...(modelUrl && isSafeMediaUrl(modelUrl) ? { modelUrl } : {}) };
}

/** 检测 .charx 扩展名或 ZIP PK 魔数 */
export function isCharxInput(fileName: string, head: Uint8Array): boolean {
  if (/\.charx$/i.test(fileName.trim())) return true;
  return head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
}

/** 懒加载 .charx 解析适配器并返回统一导入结构 */
export async function parseCharxAsImport<T>(file: File): Promise<T> {
  const { loadCharxAdapter } = await import('./packAdapters.ts');
  const { parseCharxFile } = await loadCharxAdapter();
  const parsed = await parseCharxFile(file);
  return {
    characters: parsed.characters,
    worldbooks: [],
    stories: [],
    warnings: parsed.warnings,
  } as T;
}

/** 提取角色卡与模组包往返时需保留的扩展字段 */
export function extractCharacterExtras(raw: Record<string, unknown>): Partial<Character> {
  const alternateGreetings = asStrArray(raw.alternateGreetings).filter((g) => g.trim());
  const tags = asStrArray(raw.tags).filter((t) => t.trim());
  const tavernExtensions = asRecord(raw.tavernExtensions);
  const emotionAvatars = normalizeEmotionAvatars(raw.emotionAvatars);
  const stageModel = normalizeStageModel(raw.stageModel);
  const bgmUrl = asStr(raw.bgmUrl).trim();
  const relationships = asStr(raw.relationships);
  const initialMood = asStr(raw.initialMood).trim();
  const creatorNotes = asStr(raw.creatorNotes);
  const initialAffection =
    typeof raw.initialAffection === 'number' && Number.isFinite(raw.initialAffection)
      ? Math.max(0, Math.min(100, raw.initialAffection))
      : undefined;
  return {
    ...(relationships ? { relationships } : {}),
    ...(initialAffection !== undefined ? { initialAffection } : {}),
    ...(initialMood ? { initialMood } : {}),
    ...(alternateGreetings.length ? { alternateGreetings } : {}),
    ...(tags.length ? { tags } : {}),
    ...(creatorNotes ? { creatorNotes } : {}),
    ...(tavernExtensions ? { tavernExtensions } : {}),
    ...(emotionAvatars ? { emotionAvatars } : {}),
    ...(stageModel ? { stageModel } : {}),
    ...(bgmUrl && isSafeMediaUrl(bgmUrl) ? { bgmUrl } : {}),
    ...(typeof raw.innerThought === 'boolean' ? { innerThought: raw.innerThought } : {}),
  };
}
