import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiConfig, Character, SessionSummary } from '../src/types/index.ts';
import type { BuiltPromptResult } from '../src/utils/promptBuilder.ts';
import {
  buildArcHistoryDigest,
  foldOlderSummaries,
  localMemoryText,
} from '../src/utils/sessionMemory.ts';
import {
  diagnoseContextCost,
  estimateContextCost,
  isLocalInferenceUrl,
} from '../src/utils/contextDiagnostics.ts';
import { sanitizeCardRefinementPatch } from '../src/utils/cardRefiner.ts';

const baseApiConfig: ApiConfig = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-test',
  model: 'gpt-4o-mini',
  temperature: 0.7,
  maxTokens: 1000,
  autoSummary: false,
  enableRag: true,
};

function makeSummary(
  id: string,
  fromIndex: number,
  toIndex: number,
  events: string[],
  world = '无重要变化'
): SessionSummary {
  return {
    id,
    sessionId: 's1',
    fromIndex,
    toIndex,
    messageCount: toIndex,
    createdAt: toIndex * 1000,
    source: 'auto',
    shareable: true,
    content: [
      '【角色与人设锚点】\n艾琳保持冷静理智，习惯先观察再开口。',
      '【关系现状】\n与旅人维持合作。',
      `【关键事件】\n${events.join('\n')}`,
      '【未解决悬念】\n黑塔顶层的信号来源尚未查明。',
      `【世界变化】\n${world}`,
    ].join('\n\n'),
  };
}

test('sessionMemory: buildArcHistoryDigest recovers early non-duplicate milestones', () => {
  const summaries = [
    makeSummary('sum1', 1, 30, ['- 在星尘酒馆外围救下受伤的机械师。', '- 拿到旧港区通行密钥。'], '旧港区封锁解除'),
    makeSummary('sum2', 31, 60, ['- 潜入钟楼地下档案室拿到残缺图纸。']),
    makeSummary('sum3', 61, 90, ['- 在星尘酒馆外围救下受伤的机械师。', '- 与黑塔守卫正面对峙并开启主闸门。']),
  ];

  const digest = buildArcHistoryDigest(summaries, 's1');
  assert.ok(digest.includes('第 1–30 条'));
  assert.ok(digest.includes('拿到旧港区通行密钥'));
  assert.ok(digest.includes('第 31–60 条'));
  assert.ok(!digest.includes('与黑塔守卫正面对峙'));

  const fullText = localMemoryText(summaries[2], summaries);
  assert.ok(fullText.includes('【本存档长期记忆（已总结前 90 条消息）'));
  assert.ok(fullText.includes('【往期幕纲要'));
  assert.equal(localMemoryText(summaries[2]).includes('往期幕纲要'), false);
});

test('sessionMemory: foldOlderSummaries merges oldest checkpoints while keeping recent ones', () => {
  const summaries = [
    makeSummary('sum1', 1, 30, ['- 事件一：抵达港湾。'], '港湾戒严'),
    makeSummary('sum2', 31, 60, ['- 事件二：潜入仓库。']),
    makeSummary('sum3', 61, 90, ['- 事件三：突破防线。']),
    makeSummary('sum4', 91, 120, ['- 事件四：直面幕后黑手。']),
  ];

  const { archive, removeIds } = foldOlderSummaries(summaries, 's1', 2);
  assert.ok(archive);
  assert.deepEqual(removeIds, ['sum1', 'sum2']);
  assert.equal(archive.fromIndex, 1);
  assert.equal(archive.toIndex, 60);
  assert.ok(archive.content.includes('事件一：抵达港湾'));
  assert.ok(archive.content.includes('事件二：潜入仓库'));
  assert.ok(archive.content.includes('港湾戒严'));
});

test('contextDiagnostics: differentiates local zero-cost vs cloud tier and emits actionable tips', () => {
  assert.equal(isLocalInferenceUrl('http://127.0.0.1:1234/v1'), true);
  assert.equal(isLocalInferenceUrl('http://192.168.1.25:11434/v1'), true);
  assert.equal(isLocalInferenceUrl('https://api.deepseek.com/v1'), false);

  const localCost = estimateContextCost({
    inputTokens: 4000,
    apiConfig: { ...baseApiConfig, baseUrl: 'http://127.0.0.1:1234/v1', model: 'gemma-4-12b-it' },
  });
  assert.equal(localCost.isLocal, true);
  assert.equal(localCost.roundUsd, 0);

  const cloudCost = estimateContextCost({
    inputTokens: 10_000,
    apiConfig: { ...baseApiConfig, model: 'claude-3.7-sonnet' },
    outputTokensEst: 500,
  });
  assert.equal(cloudCost.isLocal, false);
  assert.ok(cloudCost.roundUsd > 0);
  assert.ok(cloudCost.hundredRoundsUsd > cloudCost.roundUsd * 99);

  const preview: BuiltPromptResult = {
    messages: [],
    matchedEntries: ['设定A'],
    budgetMode: 'tokens',
    breakdown: {
      sections: [{ key: 'worldbook', label: '世界书', chars: 12000, tokens: 6000 }],
      history: { kept: 12, omitted: 24, chars: 8000, tokens: 4000, limit: 8192 },
      worldbook: { matched: 4, used: 6000, budget: 1800, droppedTitles: ['超长条目'] },
      rag: { configured: false, enabled: false, hits: 0 },
      total: { chars: 26000, tokens: 13000 },
    },
  };

  const diags = diagnoseContextCost({
    preview,
    apiConfig: baseApiConfig,
    totalMessages: 45,
    worldbookTotalChars: 120_000,
  });
  const ids = diags.map((d) => d.id);
  assert.ok(ids.includes('wb-heavy'));
  assert.ok(ids.includes('sidecar-missing'));
  assert.ok(ids.includes('rag-off'));
  assert.ok(ids.includes('context-large'));
});

test('cardRefiner: sanitizeCardRefinementPatch blocks placeholders, refusals, shrinkage and no-op diffs', () => {
  const original: Character = {
    id: 'c1',
    name: '艾琳',
    tagline: '星尘酒馆老板娘',
    personality: '外冷内热，嘴硬心软，表面斤斤计较实际十分护短，对旧帝国秘闻极其敏感，绝不轻易向陌生人交底。',
    speakingStyle: '语速偏慢，喜欢用反问句试探对方底线。',
    scenario: '深夜的星尘酒馆吧台后，正在擦拭玻璃杯并打量来客。',
    appearance: '酒红色长发松松挽起，左腕戴着一只停走多年的银色怀表。',
    relationships: '对旅人保持警惕但愿意提供情报。',
    firstMessage: '欢迎光临。',
  };

  const { patch, skippedFields } = sanitizeCardRefinementPatch(original, {
    tagline: '无变化',
    personality: '她很温柔。',
    speakingStyle: '语速偏慢喜欢用反问句试探对方底线',
    scenario: '深夜的星尘酒馆吧台后，刚送走一批走私客，空气中弥漫着硝烟与陈年麦芽酒的味道。',
    appearance: '抱歉，我无法生成此类内容',
    relationships: '同上。',
  });

  assert.deepEqual(Object.keys(patch), ['scenario']);
  assert.ok(skippedFields.includes('tagline'));
  assert.ok(skippedFields.includes('personality'));
  assert.ok(skippedFields.includes('appearance'));
  assert.ok(skippedFields.includes('relationships'));
});
