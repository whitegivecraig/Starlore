import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_API_CONFIG } from '../src/data/defaults.ts';
import { buildAffectionHistory } from '../src/utils/affectionHistory.ts';
import { parseDiscoverFeedJson, verifyPackSha256 } from '../src/utils/discoverFeed.ts';
import { extractVariableUpdates } from '../src/utils/macroEngine.ts';
import { buildEverMemorySection } from '../src/utils/memory/memoryPrompt.ts';
import { mergeSessionFacts, normalizeSessionFact } from '../src/utils/memory/factStore.ts';
import type { ChatMessage, SessionFact } from '../src/types/index.ts';

test('v0.8 M1: DEFAULT_API_CONFIG.maxTokens raised to 2048 to reduce truncation', () => {
  assert.equal(DEFAULT_API_CONFIG.maxTokens, 2048);
});

test('v0.8 M1: extractVariableUpdates rescues complete ops and strips unclosed/partial UpdateVariable tags', () => {
  const truncated =
    "阿砾压低声音：“停了。”\n\n<UpdateVariable>\n_.add('阿砾_好感', 2)\n_.set('阿砾_心情', '戒";
  const res = extractVariableUpdates(truncated, { 阿砾_好感: 30, 阿砾_心情: '紧张' });
  assert.equal(res.changed, true);
  assert.equal(res.variables['阿砾_好感'], 32);
  assert.equal(res.variables['阿砾_心情'], '紧张');
  assert.equal(res.cleanedText.includes('UpdateVariable'), false);
  assert.equal(res.cleanedText.includes('_.add'), false);
  assert.equal(res.cleanedText, '阿砾压低声音：“停了。”');

  const withAttr = "她点头。\n<UpdateVariable mode=\"mvu\">\n_.set('钥匙', 1)\n</UpdateVariable>";
  const resAttr = extractVariableUpdates(withAttr, {});
  assert.equal(resAttr.variables['钥匙'], 1);
  assert.equal(resAttr.cleanedText, '她点头。');

  const partialTag = '门外脚步停住了。\n<UpdateVar';
  const resPartial = extractVariableUpdates(partialTag, {});
  assert.equal(resPartial.cleanedText.includes('<Update'), false);
  assert.equal(resPartial.cleanedText, '门外脚步停住了。');
});

test('v0.8 M1: buildAffectionHistory excerpt strips unclosed UpdateVariable tail', () => {
  const messages: ChatMessage[] = [
    {
      id: 'm1',
      role: 'assistant',
      content: "他抬眼看你。\n\n<UpdateVariable>\n_.add('沈默_好感', 3)\n_.set('",
      timestamp: 1000,
      variables: { 沈默_好感: 23, 沈默_心情: '缓和' },
    },
  ];
  const entries = buildAffectionHistory(messages, [{ name: '沈默', initialAffection: 20 }]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].excerpt.includes('UpdateVariable'), false);
  assert.equal(entries[0].excerpt.includes('_.add'), false);
});

test('v0.8 M1: buildEverMemorySection prioritizes pinned/active/recent anchors under tight roster budget', () => {
  const facts: SessionFact[] = [];
  // 模拟 160 条早期低优先 guard 噪声锚点
  for (let i = 0; i < 160; i += 1) {
    facts.push({
      id: `f-old-${i}`,
      kind: 'clue',
      subject: `早期旧线索编号零零${i}`,
      aliases: [],
      statement: `这是第 ${i} 条较早的常规线索记录，内容略长用于挤占锚点速览预算。`,
      status: 'active',
      origin: 'guard',
      firstMsgIndex: i,
      lastMsgIndex: i,
      pinned: false,
    });
  }
  // 模拟关键锚点：pinned 旧锚点 + 最新 active 非 guard 锚点
  facts.push({
    id: 'f-pinned',
    kind: 'item',
    subject: '青铜密钥·零七',
    aliases: ['零七密钥'],
    statement: '开启白盐钟楼底层闸门的唯一钥匙。',
    status: 'active',
    origin: 'model',
    firstMsgIndex: 10,
    lastMsgIndex: 120,
    pinned: true,
  });
  facts.push({
    id: 'f-recent',
    kind: 'clue',
    subject: '霜痕协议',
    aliases: ['封缝旧约'],
    statement: '退潮会二十年前签署的封缝协议。',
    status: 'active',
    origin: 'model',
    firstMsgIndex: 260,
    lastMsgIndex: 290,
    pinned: false,
  });

  const { text, stats } = buildEverMemorySection({
    summaries: [
      {
        id: 'ep-1',
        sessionId: 's1',
        kind: 'episode',
        fromIndex: 260,
        toIndex: 276,
        content: '众人核对了旧档案与潮位记录，确认了接下来要前往盐民聚居区暗道排查封缝痕迹。'.repeat(12),
        createdAt: 1000,
      },
    ],
    sessionId: 's1',
    facts,
    recentMessages: [{ content: '我们再确认一下霜痕协议和青铜密钥。' }],
  });

  assert.ok(stats.totalChars <= 2300, `memoryChars ${stats.totalChars} exceeds hard cap 2300`);
  const rosterStart = text.indexOf('【锚点速览】');
  assert.ok(rosterStart >= 0, 'expected 【锚点速览】 section');
  const roster = text.slice(rosterStart);
  assert.ok(roster.includes('青铜密钥·零七'), 'pinned anchor must stay at the front of roster');
  assert.ok(roster.includes('霜痕协议'), 'recent active non-guard anchor must stay at the front of roster');
});

test('v0.8 M2: generated packs/feed.v2.json is valid Feed v2 and matches tide-below pack SHA-256', async () => {
  const feedPath = path.resolve('packs/feed.v2.json');
  const packPath = path.resolve('packs/tide-below.starlorepack.json');
  const rawFeed = readFileSync(feedPath, 'utf8');
  const parsed = parseDiscoverFeedJson(rawFeed);

  assert.equal(parsed.schemaVersion, 2);
  assert.ok(parsed.packs.length >= 1, 'feed.v2.json should include at least one pack');
  const tidePack = parsed.packs[0];
  assert.ok(tidePack.sha256 && tidePack.sha256.length === 64, 'expected 64-char sha256');
  assert.ok((tidePack.sizeBytes ?? 0) > 0, 'expected positive sizeBytes');
  assert.ok(tidePack.summary && (tidePack.summary.characters ?? 0) > 0, 'expected character summary');

  const rawPack = readFileSync(packPath, 'utf8');
  const verify = await verifyPackSha256(rawPack, tidePack.sha256);
  assert.equal(verify.ok, true, verify.reason);
});

test('v0.8 M1: factStore drops internal variable keys mistakenly extracted by LLM', () => {
  assert.equal(normalizeSessionFact({ subject: '星语向导_好感', kind: 'promise', statement: '30' }), null);
  assert.equal(normalizeSessionFact({ subject: '星语向导_心情', kind: 'promise', statement: '平静' }), null);
  assert.equal(normalizeSessionFact({ subject: 'ext_ctx:行囊', kind: 'item', statement: '火折子' }), null);
  assert.equal(normalizeSessionFact({ subject: '__global__:flag', kind: 'clue', statement: '1' }), null);
  assert.ok(normalizeSessionFact({ subject: '青铜密钥·零七', kind: 'item', statement: '闸门钥匙' }));

  const merged = mergeSessionFacts([], [
    { kind: 'promise', subject: '阿砾_好感', aliases: [], statement: '35', status: 'active', origin: 'llm', firstMsgIndex: 1, lastMsgIndex: 1 },
    { kind: 'place', subject: '铁锚客栈', aliases: [], statement: '接头地点', status: 'active', origin: 'llm', firstMsgIndex: 1, lastMsgIndex: 1 },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].subject, '铁锚客栈');
});
