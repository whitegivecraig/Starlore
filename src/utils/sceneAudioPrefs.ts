/**
 * 场景音频的「纯逻辑」部分（偏好读写 / 曲目匹配 / 声景推断）
 *
 * 为什么要拆出来：`bgmPlayer.ts` 里除了这些纯函数，还有两个体积不小的 WebAudio 控制器
 * （BGM 淡入淡出 + 环境声双声部交接），合计让主包白扛 25 KB。现在：
 * - 本文件不碰任何音频 API，聊天视图可以在首屏同步读取偏好、算出该放哪首曲；
 * - 真正的播放器只在**用户真的开启音频**时通过 `loadSceneAudio()` 动态加载；
 * - `bgmPlayer.ts` 继续 re-export 本文件符号，设置面板等既有调用点无需改动。
 */

import type { Character, Worldbook, WorldLedger } from '../types/index.ts';
import { detectEmotion } from './emotionSprite.ts';

/** 世界状态 flags 里可写的场景曲字段（按优先级从高到低） */
const SCENE_BGM_FLAG_KEYS = ['sceneBgmUrl', 'sceneBgm', 'bgmUrl', 'bgm'] as const;

function readUrl(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 场景 / 情绪 BGM 匹配（纯函数：只读参数，不触碰音频 API，便于测试与预渲染）。
 *
 * 优先级：
 * 1. 世界状态里显式写入的场景曲（worldState.flags.sceneBgmUrl / sceneBgm / bgmUrl / bgm）；
 * 2. 情绪鲜明（mood 命中 angry / sad / happy / shy / surprised）时，角色专属主题曲；
 * 3. 世界观环境声景（worldbook.bgmUrl），适合平静的场景铺底；
 * 4. 角色专属曲兜底；
 * 5. 空字符串——交给播放器合成氛围音，属于安全降级。
 */
export function resolveSceneBgmUrl(
  worldState?: WorldLedger | null,
  character?: Character | null,
  worldbook?: Worldbook | null,
  mood?: string
): string {
  const flags = worldState?.flags;
  if (flags) {
    for (const key of SCENE_BGM_FLAG_KEYS) {
      const flagUrl = readUrl(flags[key]);
      if (flagUrl) return flagUrl;
    }
  }

  const characterUrl = readUrl(character?.bgmUrl);
  const worldbookUrl = readUrl(worldbook?.bgmUrl);
  const emotion = detectEmotion('', typeof mood === 'string' ? mood : '');

  if (emotion !== 'neutral' && characterUrl) return characterUrl;
  return worldbookUrl || characterUrl || '';
}

/* ─────────────────── 声景 2.0：独立环境声景层 ─────────────────── */

/** 可选的环境声景：雨声 / 壁炉 / 风声 / 酒馆 */
export type AmbientKind = 'rain' | 'fire' | 'wind' | 'tavern';

export const AMBIENT_KINDS: AmbientKind[] = ['rain', 'fire', 'wind', 'tavern'];

export const AMBIENT_LABELS: Record<AmbientKind, string> = {
  rain: '雨声',
  fire: '壁炉',
  wind: '风声',
  tavern: '酒馆',
};

export const AMBIENT_STORAGE_KEY = 'starlore.ambient.v1';
export const AMBIENT_CHANGE_EVENT = 'starlore-ambient-change';

/** 环境层音量上限：环境声只做垫底，不能盖过对白与 BGM */
const AMBIENT_MAX_GAIN = 0.5;

export interface AmbientPrefs {
  /** 是否启用环境层 */
  enabled: boolean;
  /** 手动选定的声景（世界状态没推断出时用它） */
  kind: AmbientKind;
  /** 环境层单独音量（0~1） */
  kindVolume: number;
  /** 环境层总音量（0~1），与 BGM 完全独立 */
  masterVolume: number;
}

export const DEFAULT_AMBIENT_PREFS: AmbientPrefs = {
  enabled: false,
  kind: 'rain',
  kindVolume: 0.6,
  masterVolume: 0.45,
};

function clampUnit(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

/** 把任意来源的声景偏好收敛成合法结构；脏数据一律退回默认值 */
export function clampAmbientPrefs(raw: unknown): AmbientPrefs {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    enabled: source.enabled === true,
    kind: (AMBIENT_KINDS as string[]).includes(String(source.kind))
      ? (source.kind as AmbientKind)
      : DEFAULT_AMBIENT_PREFS.kind,
    kindVolume: clampUnit(source.kindVolume, DEFAULT_AMBIENT_PREFS.kindVolume),
    masterVolume: clampUnit(source.masterVolume, DEFAULT_AMBIENT_PREFS.masterVolume),
  };
}

/** 环境层最终增益 = 单层音量 × 总音量 × 上限；纯函数，便于单测 */
export function resolveAmbientGain(kindVolume: unknown, masterVolume: unknown): number {
  const perKind = clampUnit(kindVolume, DEFAULT_AMBIENT_PREFS.kindVolume);
  const master = clampUnit(masterVolume, DEFAULT_AMBIENT_PREFS.masterVolume);
  return clampUnit(perKind * master * AMBIENT_MAX_GAIN, 0);
}

/** 读取本地保存的声景偏好（Node / SSR 下返回默认值） */
export function readAmbientPrefs(): AmbientPrefs {
  if (typeof window === 'undefined') return DEFAULT_AMBIENT_PREFS;
  try {
    const raw = window.localStorage.getItem(AMBIENT_STORAGE_KEY);
    if (!raw) return DEFAULT_AMBIENT_PREFS;
    return clampAmbientPrefs(JSON.parse(raw));
  } catch {
    return DEFAULT_AMBIENT_PREFS;
  }
}

/** 保存声景偏好并广播变更事件，供聊天视图实时跟随 */
export function saveAmbientPrefs(patch: Partial<AmbientPrefs>): AmbientPrefs {
  const next = clampAmbientPrefs({ ...readAmbientPrefs(), ...patch });
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(AMBIENT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 隐私模式写不进去：本次会话仍然生效
    }
    window.dispatchEvent(new CustomEvent(AMBIENT_CHANGE_EVENT, { detail: next }));
  }
  return next;
}

const AMBIENT_KEYWORDS: Array<[AmbientKind, RegExp]> = [
  ['rain', /雨|雷|storm|rain/i],
  ['fire', /壁炉|炉火|篝火|火塘|fireplace|campfire/i],
  ['tavern', /酒馆|酒吧|客栈|食堂|tavern|pub|inn/i],
  ['wind', /风|沙暴|gale|wind/i],
];

/**
 * 按世界状态里的天气 / 地点推断环境声景：
 * 命中优先级 雨 → 炉火 → 酒馆 → 风；都没命中返回 null（不自动铺底噪）。
 */
export function resolveAmbientKindFromWorldState(
  worldState?: WorldLedger | null
): AmbientKind | null {
  if (!worldState) return null;
  const weather = typeof worldState.weather === 'string' ? worldState.weather.trim() : '';
  const location = typeof worldState.location === 'string' ? worldState.location.trim() : '';
  const text = `${weather} ${location}`;
  if (!text.trim()) return null;
  for (const [kind, pattern] of AMBIENT_KEYWORDS) {
    if (pattern.test(text)) return kind;
  }
  return null;
}