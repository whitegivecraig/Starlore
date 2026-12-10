import test from 'node:test';
import assert from 'node:assert/strict';
import { searchManual } from '../src/data/manualKnowledge.ts';
import { planOffline } from '../src/utils/agentWorkbench.ts';

test('fuzzyMatch: searchManual handles typos and colloquial synonyms', () => {
  const typoHits = searchManual('傍路莫型', 3);
  assert.ok(typoHits.length > 0, 'typo query should fall back to fuzzy matching');
  assert.ok(
    typoHits.some((h) => /旁路|模型/.test(h.title)),
    'should recall sidecar/model manual slice'
  );

  const costHits = searchManual('怎么省钱少花钱', 3);
  assert.ok(costHits.length > 0, 'colloquial cost query should hit manual');

  const charFallbackHits = searchManual('好感渡怎么看', 3);
  assert.ok(
    charFallbackHits.some((h) => /好感/.test(h.title)),
    'character fuzzy fallback should recall affection slice'
  );
});

test('fuzzyMatch: planOffline handles colloquial toggles and navigation without exact wording', () => {
  const darkPlan = planOffline('切换到夜间模式');
  assert.equal(darkPlan.actions[0]?.type, 'update_ui_prefs');

  const readPlan = planOffline('打开语音播报');
  assert.equal(readPlan.actions[0]?.type, 'update_media_config');

  const summaryPlan = planOffline('开启自动摘要，并关闭思考');
  assert.equal(summaryPlan.actions.length, 2);

  const navPlan = planOffline('傍路在哪配置');
  assert.equal(navPlan.actions[0]?.type, 'open_settings_tab');
  if (navPlan.actions[0]?.type === 'open_settings_tab') {
    assert.equal(navPlan.actions[0].tab, 'api');
  }
});

test('fuzzyMatch: negation guard still blocks negated colloquial requests', () => {
  const darkBlocked = planOffline('不要夜间模式，也别开启自动摘要');
  assert.equal(darkBlocked.actions.length, 0);

  const readOff = planOffline('别打开语音播报');
  assert.deepEqual(readOff.actions[0], {
    type: 'update_media_config',
    patch: { 'voice.autoRead': false },
  });
});
