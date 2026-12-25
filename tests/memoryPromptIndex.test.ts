import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildEverMemorySection } from '../src/utils/memory/memoryPrompt.ts';
import type { SessionFact } from '../src/utils/memory/factStore.ts';

test('buildEverMemorySection: 大账本(>24条)走倒排索引预筛，仍精准触发目标事实与别名', () => {
  const facts: SessionFact[] = [];
  for (let i = 0; i < 30; i += 1) {
    facts.push({
      id: `f-${i}`,
      sessionId: 's1',
      kind: 'clue',
      subject: `普通线索${i}`,
      aliases: [`代号甲${i}`],
      statement: `这是第 ${i} 条无关背景线索。`,
      status: 'active',
      origin: 'guard',
      pinned: false,
      firstMsgIndex: i,
      lastMsgIndex: i,
    });
  }
  facts.push({
    id: 'f-target',
    sessionId: 's1',
    kind: 'item',
    subject: '青铜星盘',
    aliases: ['旧浑天仪'],
    statement: '藏在灯塔地窖第三块松动石板下。',
    status: 'active',
    origin: 'llm',
    pinned: false,
    firstMsgIndex: 12,
    lastMsgIndex: 40,
  });
  facts.push({
    id: 'f-secret',
    sessionId: 's1',
    kind: 'clue',
    subject: '青铜星盘秘钥',
    aliases: ['星盘暗纹'],
    statement: '只有守塔人知晓的开启口令。',
    status: 'active',
    origin: 'llm',
    pinned: false,
    firstMsgIndex: 15,
    lastMsgIndex: 42,
    visibleToCharacterIds: ['keeper'],
  });

  const publicRes = buildEverMemorySection({
    summaries: [],
    sessionId: 's1',
    facts,
    recentMessages: [{ content: '我拿起了那件旧浑天仪，准备检查刻度。' }],
    targetCharacterId: 'traveler',
  });
  assert.ok(publicRes.text.includes('青铜星盘'), '别名应经由倒排索引命中主事实');
  assert.ok(publicRes.text.includes('藏在灯塔地窖第三块松动石板下'), '应展开完整陈述');
  assert.ok(!publicRes.text.includes('开启口令'), '战争迷雾不可见事实不得泄露');
  assert.equal(publicRes.stats.triggeredFactCount, 1);

  const keeperRes = buildEverMemorySection({
    summaries: [],
    sessionId: 's1',
    facts,
    recentMessages: [{ content: '青铜星盘秘钥还在吗？' }],
    targetCharacterId: 'keeper',
  });
  assert.ok(keeperRes.text.includes('开启口令'), '知情角色应正常看到私密事实');
});
