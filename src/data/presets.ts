import type { Character, UserPersona, Worldbook } from '../types/index.ts';
import {
  TIDE_CHARACTERS,
  TIDE_PLAYER_PERSONA,
  TIDE_WORLDBOOK,
} from './tideBelow/index.ts';

export {
  DEFAULT_API_CONFIG,
  DEFAULT_MEDIA_CONFIG,
  DEFAULT_SYSTEM_DIRECTIVE,
} from './defaults.ts';

/**
 * 内置预设只保留《潮汐之下》一套完整跑团世界观：
 * 一本世界书 + 导演卡与 7 位关键 NPC + 玩家「新觉醒引潮者」面具。
 * 新装设备在启动后异步 hydrate；老存档已有的旧内置内容不受影响，
 * 仍由 stateNormalizer 按 id 去重合并。
 */
export const PRESET_WORLDBOOKS: Worldbook[] = [TIDE_WORLDBOOK];

export const PRESET_PERSONAS: UserPersona[] = [TIDE_PLAYER_PERSONA];

/** 默认开局角色为「潮汐之下 · 导演」，随后是七位关键 NPC */
export const PRESET_CHARACTERS: Character[] = [...TIDE_CHARACTERS];
