import assert from 'node:assert/strict';
import test from 'node:test';
import { restoreDroppedClauses, sanitizeCardRefinementPatch } from '../src/utils/cardRefiner.ts';
import type { Character } from '../src/types/index.ts';

test('appends original clauses the model dropped', () => {
    const prev = '表面冷淡，实则怕黑。幼年曾被困在矿洞，从此不敢下洞。真实身份是失落王族的后裔。';
    const next = '表面冷淡，实则怕黑。最近开始信任同伴。';
    const out = restoreDroppedClauses(prev, next);
    assert.ok(out.includes('真实身份是失落王族的后裔'));
    assert.ok(out.includes('最近开始信任同伴'));
  });

test('does not duplicate clauses that survive', () => {
    const prev = '表面冷淡，实则怕黑。';
    assert.equal(restoreDroppedClauses(prev, '表面冷淡，实则怕黑。多了新习惯。'), '表面冷淡，实则怕黑。多了新习惯。');
  });

test('sanitize restores hidden settings', () => {
    const character = {
      personality: '嘴硬心软，习惯独自扛事。隐藏设定：她其实是龙族后裔，血脉尚未觉醒。',
    } as Character;
    const { patch } = sanitizeCardRefinementPatch(character, {
      personality: '嘴硬心软，开始依赖同伴，并学会求助。',
    });
    assert.ok(patch.personality.includes('龙族后裔'));
  });

test('only protects manualBase, not model-added episodes', () => {
    const character = {
      personality: '嘴硬心软。她其实是龙族后裔。每次下洞前先逼他答话再放绳。',
      cardRefine: { manualBase: { personality: '嘴硬心软。她其实是龙族后裔。' } },
    } as unknown as Character;
    const { patch } = sanitizeCardRefinementPatch(character, {
      personality: '嘴硬心软，学会信任同伴。',
    });
    assert.ok(patch.personality.includes('龙族后裔'));
    assert.ok(!patch.personality.includes('下洞'));
  });

test('rejects truncated and bloated output', () => {
    const character = { personality: '嘴硬心软。'.repeat(10) } as Character;
    const cut = sanitizeCardRefinementPatch(character, { personality: '嘴硬心软，学会信任同' });
    assert.equal(cut.patch.personality, undefined);
    const long = sanitizeCardRefinementPatch(character, {
      personality: '嘴硬心软，' + '又添一件事。'.repeat(80),
    });
    assert.equal(long.patch.personality, undefined);
  });

test('protects long hidden subplot even without manualBase and blocks unrevealed excuse', () => {
    const longScenario =
      '表面上是港口酒馆的普通老板娘。'.repeat(20) +
      '暗线：她其实是王室派来的卧底，正在暗中调查港口走私案。';
    const character = { scenario: longScenario } as Character;
    const { patch } = sanitizeCardRefinementPatch(character, {
      scenario: '表面上是港口酒馆的普通老板娘。'.repeat(12) + '目前正在擦桌子。',
    });
    assert.ok(patch.scenario?.includes('王室派来的卧底'));

    const shrunk = sanitizeCardRefinementPatch(character, {
      scenario: '表面上是港口酒馆的普通老板娘，目前正在擦桌子。',
    });
    assert.equal(shrunk.patch.scenario, undefined);

    const excuse = sanitizeCardRefinementPatch(character, {
      scenario: '普通酒馆老板娘，暗线尚未出现，暂不写入。',
    });
    assert.equal(excuse.patch.scenario, undefined);
  });

test('strips episodic events added into personality', () => {
    const character = {
      personality: '冷静克制，极少表露情绪。',
    } as Character;
    const { patch } = sanitizeCardRefinementPatch(character, {
      personality: '冷静克制，极少表露情绪。刚才前往地下室拿取钥匙并帮对方包扎了伤口。',
    });
    assert.ok(!patch.personality?.includes('地下室'));
  });
