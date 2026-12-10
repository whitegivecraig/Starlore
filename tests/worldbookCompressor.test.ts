import test from 'node:test';
import assert from 'node:assert/strict';
import type { ApiConfig, Worldbook } from '../src/types/index.ts';
import { matchWorldbook } from '../src/utils/worldbookMatch.ts';
import {
  analyzeWorldbookSize,
  chunkTextSafely,
  compactWorldbookLossless,
  compressWorldbookWithAi,
  deriveMeaningfulKeywords,
  validateCompressedOutput,
} from '../src/utils/worldbookCompressor.ts';

const dummyApi: ApiConfig = {
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'gpt-4o-mini',
  temperature: 0.7,
  maxTokens: 1024,
  contextWindow: 20,
  systemDirective: '',
};

function makeHugeWorldbook(): Worldbook {
  return {
    id: 'wb-huge',
    name: '80万字超大型奇幻世界观',
    description: '测试大卡',
    globalLore: `${'世界背景设定段落。'.repeat(150)}\n\n<!-- hidden comment -->\n\n\n`,
    entries: [
      {
        id: 'e1',
        title: '【帝国】星尘帝国编年史',
        keywords: [],
        alwaysActive: true,
        enabled: true,
        content: '星尘帝国建国历史与制度细节。'.repeat(120),
      },
      {
        id: 'e2',
        title: '短条目',
        keywords: ['酒馆'],
        alwaysActive: false,
        enabled: true,
        content: '街角的小酒馆。',
      },
    ],
  };
}

test('worldbookCompressor: analyzes huge worldbooks and flags always-active bloat', () => {
  const wb = makeHugeWorldbook();
  const report = analyzeWorldbookSize(wb);
  assert.equal(report.isHuge, true);
  assert.ok(report.alwaysActiveChars > 1000);
  assert.equal(report.heavyEntries[0]?.title, '【帝国】星尘帝国编年史');
});

test('worldbookCompressor: lossless compact cleans comments and demotes heavy alwaysActive', () => {
  const wb = makeHugeWorldbook();
  const res = compactWorldbookLossless(wb);
  assert.notEqual(res.worldbook.id, wb.id);
  assert.match(res.worldbook.name, /精简版/);
  assert.ok(res.afterChars < res.beforeChars);
  assert.equal(res.demotedCount, 1);
  assert.equal(res.worldbook.entries[0]?.alwaysActive, false);
  assert.ok((res.worldbook.entries[0]?.keywords.length ?? 0) > 0);
  // 原卡保持不变
  assert.equal(wb.entries[0]?.alwaysActive, true);
});

test('worldbookCompressor: chunkTextSafely keeps every chunk <= maxChunkChars on 50k text', () => {
  const hugeText = `${'这是一段很长的世界观设定。'.repeat(150)}\n`.repeat(30);
  assert.ok(hugeText.length > 50_000);
  const chunks = chunkTextSafely(hugeText, 5_000);
  assert.ok(chunks.length >= 10);
  for (const c of chunks) {
    assert.ok(c.length <= 5_000, `chunk length ${c.length} exceeded 5000`);
  }
});

test('worldbookCompressor: batch AI compression shrinks huge entries into a new copy safely', async () => {
  const wb = makeHugeWorldbook();
  let calls = 0;
  const res = await compressWorldbookWithAi({
    worldbook: wb,
    apiConfig: dummyApi,
    minEntryChars: 500,
    targetEntryChars: 200,
    chunkSize: 1_000,
    requester: async ({ messages }) => {
      calls += 1;
      const userPrompt = messages[messages.length - 1]?.content ?? '';
      assert.ok(userPrompt.length < 2_500, 'each batch prompt must stay bounded');
      return '提炼要点：星尘帝国建国历史、制度细节与核心规则保留。'.repeat(2);
    },
  });

  assert.ok(calls >= 2);
  assert.equal(res.compressedCount, 2);
  assert.equal(res.fallbackCount, 0);
  assert.ok(res.afterChars < res.beforeChars / 3);
  assert.match(res.worldbook.name, /提炼版/);
  assert.notEqual(res.worldbook.id, wb.id);
  // 原先是常驻、压缩后 <= 1200 字的核心设定应恢复常驻，避免丢失触发
  assert.equal(res.worldbook.entries[0]?.alwaysActive, true);
});

test('worldbookCompressor: guards against model refusals, short junk, and dead keywords', async () => {
  const kws = deriveMeaningfulKeywords(
    'Full Lore - Condensed',
    'The world uses **Qi** and **Sect** cultivation across **Realm** tiers.'
  );
  assert.ok(!kws.some((k) => /full|lore|condensed/i.test(k)));
  assert.ok(kws.includes('Qi') && kws.includes('Sect'));

  assert.equal(validateCompressedOutput('长原文'.repeat(200), '抱歉，我无法处理该内容。'), null);
  assert.equal(validateCompressedOutput('长原文'.repeat(200), '太短了'), null);
  assert.equal(validateCompressedOutput('原设定', '比原设定更长的废话'.repeat(5)), null);

  const wb = makeHugeWorldbook();
  const res = await compressWorldbookWithAi({
    worldbook: wb,
    apiConfig: dummyApi,
    minEntryChars: 500,
    chunkSize: 5_000,
    requester: async () => '抱歉，请提供需要提炼的文本。',
  });
  assert.equal(res.fallbackCount, 2);
  assert.equal(res.compressedCount, 0);
  // 拒答时自动保留原文，绝不丢数据
  assert.ok(res.worldbook.entries[0].content.includes('星尘帝国建国历史'));
});

test('worldbookCompressor: 800k-char massive worldbook stress benchmark & zero original mutation', () => {
  const entries = Array.from({ length: 200 }, (_, i) => ({
    id: `massive-${i}`,
    title: `条目 ${i}`,
    keywords: i === 0 ? ['星港'] : [],
    alwaysActive: i < 10,
    enabled: i !== 199,
    content: `第${i}区星港历史档案与舰队编制记录。`.repeat(220),
  }));
  const wb80w: Worldbook = {
    id: 'wb-80w',
    name: '80万字测试世界书（精简版）',
    description: '',
    globalLore: '银河历元基本法则。'.repeat(1000),
    entries,
  };
  assert.ok(entries.reduce((s, e) => s + e.content.length, 0) > 750_000);

  const t0 = Date.now();
  const report = analyzeWorldbookSize(wb80w);
  const compact = compactWorldbookLossless(wb80w);
  const matched = matchWorldbook(compact.worldbook, {
    fullText: '我们到达了星港',
    recent: ['我们到达了星港'],
    seed: 's1',
  });
  const elapsedMs = Date.now() - t0;

  assert.ok(report.totalChars > 750_000);
  assert.equal(report.isHuge, true);
  assert.equal(compact.worldbook.name, '80万字测试世界书（精简版）');
  assert.equal(compact.worldbook.entries[199]?.enabled, false);
  assert.ok(matched.entries.some((e) => e.id === compact.worldbook.entries[0]?.id));
  assert.ok(elapsedMs < 1500, `80w char pipeline took ${elapsedMs}ms`);
});

test('worldbookCompressor: chunkTextSafely edge cases, Chinese keyword fallback, partial error & abort', async () => {
  assert.deepEqual(chunkTextSafely('   '), []);
  // 无标点连续长串 + 非法 maxChunkChars 兜底（不死循环）
  const unbroken = 'A'.repeat(1200);
  const safeChunks = chunkTextSafely(unbroken, -5);
  assert.ok(safeChunks.length >= 2);
  for (const c of safeChunks) assert.ok(c.length <= 200);

  // 纯中文无格式标记 + 泛化标题「条目 12」提取高频中文词根
  const cnKws = deriveMeaningfulKeywords(
    '条目 12',
    '一年战争期间吉翁公国在宇宙要塞部署了大量机动战士，吉翁公国舰队随后展开突袭。'
  );
  assert.ok(!cnKws.includes('条目') && !cnKws.includes('12'));
  assert.ok(cnKws.some((k) => k.includes('吉翁')));

  // 单条网络报错保底不丢整批，AbortError 立即中断
  const wb = makeHugeWorldbook();
  let n = 0;
  const partial = await compressWorldbookWithAi({
    worldbook: wb,
    apiConfig: dummyApi,
    minEntryChars: 500,
    chunkSize: 5_000,
    requester: async () => {
      n += 1;
      if (n === 1) throw new Error('HTTP 429 rate limit');
      return '提炼后的第二条高密度设定内容，保留所有关键规则与专有名词。'.repeat(2);
    },
  });
  assert.equal(partial.fallbackCount, 1);
  assert.equal(partial.compressedCount, 1);
  assert.ok(partial.worldbook.globalLore.includes('世界背景设定段落'));

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      compressWorldbookWithAi({
        worldbook: wb,
        apiConfig: dummyApi,
        minEntryChars: 500,
        signal: ac.signal,
      }),
    /已取消提炼/
  );
});
