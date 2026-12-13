import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFeatureRecommendations,
  RECOMMENDATION_LIMIT,
  type FeatureRecommendationInput,
} from '../src/utils/featureRecommender.ts';

const base: FeatureRecommendationInput = {
  apiConfigured: true,
  autoSummary: false,
  autoRefineCards: false,
  autoRead: false,
  textRuleCount: 2,
  worldbookCount: 1,
};

test('featureRecommender: 未接模型时，第一优先级是去配置接口', () => {
  const recs = buildFeatureRecommendations({ ...base, apiConfigured: false });
  assert.equal(recs[0].id, 'api-connection');
  assert.equal(recs[0].action.kind, 'settings');
  if (recs[0].action.kind === 'settings') {
    assert.equal(recs[0].action.tab, 'api');
  }
});

test('featureRecommender: 只列未开启项；全部开启后返回空清单', () => {
  const allOn: FeatureRecommendationInput = {
    apiConfigured: true,
    autoSummary: true,
    autoRefineCards: true,
    autoRead: true,
    textRuleCount: 1,
    worldbookCount: 1,
  };
  assert.deepEqual(buildFeatureRecommendations(allOn), []);

  const recs = buildFeatureRecommendations(base);
  const ids = recs.map((r) => r.id);
  assert.deepEqual(ids, ['auto-summary', 'auto-refine-cards', 'voice-auto-read']);
});

test('featureRecommender: 按优先级排序并截断到上限，动作类型正确', () => {
  const recs = buildFeatureRecommendations({
    ...base,
    apiConfigured: false,
    textRuleCount: 0,
    worldbookCount: 0,
  });
  assert.equal(recs.length, RECOMMENDATION_LIMIT);
  assert.deepEqual(
    recs.map((r) => r.id),
    ['api-connection', 'text-rules', 'auto-summary', 'auto-refine-cards']
  );

  const summary = recs.find((r) => r.id === 'auto-summary');
  assert.ok(summary);
  assert.equal(summary.action.kind, 'toggle_api');
  if (summary.action.kind === 'toggle_api') {
    assert.equal(summary.action.key, 'autoSummary');
  }

  const rules = recs.find((r) => r.id === 'text-rules');
  assert.equal(rules?.action.kind, 'apply_default_text_rules');

  const wb = buildFeatureRecommendations({ ...base, worldbookCount: 0 }).find(
    (r) => r.id === 'worldbook'
  );
  assert.ok(wb);
  assert.equal(wb.action.kind, 'settings');
  if (wb.action.kind === 'settings') {
    assert.equal(wb.action.tab, 'characters');
  }
});

test('featureRecommender: 每条都带标题、理由与非空按钮文案', () => {
  const recs = buildFeatureRecommendations({
    apiConfigured: false,
    autoSummary: false,
    autoRefineCards: false,
    autoRead: false,
    textRuleCount: 0,
    worldbookCount: 0,
  });
  assert.ok(recs.length > 0);
  for (const rec of recs) {
    assert.ok(rec.title.trim().length > 0);
    assert.ok(rec.reason.trim().length > 0);
    assert.ok(rec.action.label.trim().length > 0);
  }
});
