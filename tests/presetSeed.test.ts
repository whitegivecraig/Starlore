import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FALLBACK_CHARACTER, FALLBACK_PERSONA } from '../src/data/defaults.ts';
import {
  PRESET_CHARACTERS,
  PRESET_PERSONAS,
  PRESET_WORLDBOOKS,
} from '../src/data/presets.ts';
import { applyPresetSeeds, needsPresetHydration } from '../src/utils/presetSeed.ts';

describe('presetSeed', () => {
  it('占位卡状态判定需要异步 hydrate', () => {
    const fresh = {
      characters: [FALLBACK_CHARACTER],
      worldbooks: [],
      personas: [FALLBACK_PERSONA],
      seededPresetIds: [],
    };
    assert.equal(needsPresetHydration(fresh), true);
  });

  it('幂等合并《潮汐之下》预设并替换首屏占位卡', () => {
    const fresh = {
      characters: [FALLBACK_CHARACTER],
      worldbooks: [],
      personas: [FALLBACK_PERSONA],
      seededPresetIds: [],
    };
    const seeds = {
      characters: PRESET_CHARACTERS,
      worldbooks: PRESET_WORLDBOOKS,
      personas: PRESET_PERSONAS,
    };
    const next = applyPresetSeeds(fresh, seeds);
    assert.ok(next);
    assert.equal(next.characters.length, PRESET_CHARACTERS.length);
    assert.equal(next.characters[0].name, PRESET_CHARACTERS[0].name);
    assert.equal(next.worldbooks.length, PRESET_WORLDBOOKS.length);
    assert.equal(next.personas[0].name, PRESET_PERSONAS[0].name);
    assert.equal(needsPresetHydration(next), false);
    assert.equal(applyPresetSeeds(next, seeds), null);
  });
});
