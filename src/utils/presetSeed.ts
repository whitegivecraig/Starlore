import type { Character, UserPersona, Worldbook } from '../types/index.ts';

export interface PresetSeedBundle {
  characters: Character[];
  worldbooks: Worldbook[];
  personas: UserPersona[];
}

export interface PresetMergeTarget {
  characters: Character[];
  worldbooks: Worldbook[];
  personas: UserPersona[];
  seededPresetIds?: string[];
}

function mergeById<T extends { id: string }>(
  existing: T[],
  presets: T[],
  seeded: Set<string>,
  replacePlaceholder: (item: T) => boolean
): { items: T[]; changed: boolean } {
  const next = [...existing];
  let changed = false;

  for (const preset of presets) {
    const idx = next.findIndex((item) => item.id === preset.id);
    if (idx >= 0) {
      if (replacePlaceholder(next[idx])) {
        next[idx] = preset;
        changed = true;
      }
      seeded.add(preset.id);
      continue;
    }
    if (!seeded.has(preset.id)) {
      next.push(preset);
      seeded.add(preset.id);
      changed = true;
    }
  }

  return { items: next, changed };
}

/** 判断是否需要异步拉取《潮汐之下》演示预设（老用户已 seed 完毕则零请求） */
export function needsPresetHydration(state: PresetMergeTarget): boolean {
  const hasPlaceholderChar = state.characters.some((c) => c.id === 'char-tide-director' && c.createdAt === 0);
  const hasPlaceholderPersona = state.personas.some((p) => p.id === 'persona-tide-awakened' && p.name === '旅人' && !p.description);
  const hasAnySeed = (state.seededPresetIds?.length ?? 0) > 0;
  return hasPlaceholderChar || hasPlaceholderPersona || (!hasAnySeed && state.worldbooks.length === 0);
}

/** 把异步加载的《潮汐之下》预设幂等合并进状态，并替换首屏占位卡 */
export function applyPresetSeeds<T extends PresetMergeTarget>(
  state: T,
  seeds: PresetSeedBundle
): T | null {
  const seeded = new Set(state.seededPresetIds ?? []);
  const chars = mergeById(state.characters, seeds.characters, seeded, (c) => c.createdAt === 0);
  const wbs = mergeById(state.worldbooks, seeds.worldbooks, seeded, () => false);
  const personas = mergeById(
    state.personas,
    seeds.personas,
    seeded,
    (p) => p.name === '旅人' && !p.description
  );
  if (!chars.changed && !wbs.changed && !personas.changed && seeded.size === (state.seededPresetIds?.length ?? 0)) {
    return null;
  }
  return {
    ...state,
    characters: chars.items,
    worldbooks: wbs.items,
    personas: personas.items,
    seededPresetIds: Array.from(seeded),
  };
}

/** 异步拉取《潮汐之下》预设包并合并 */
export async function hydratePresetSeeds<T extends PresetMergeTarget>(state: T): Promise<T | null> {
  if (!needsPresetHydration(state)) return null;
  const m = await import('../data/presets.ts');
  return applyPresetSeeds(state, {
    characters: m.PRESET_CHARACTERS,
    worldbooks: m.PRESET_WORLDBOOKS,
    personas: m.PRESET_PERSONAS,
  });
}
