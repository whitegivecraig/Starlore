import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pendingSummaryStats,
  summarizeSession,
  type SessionSummaryDraft,
} from '../src/utils/sessionMemory.ts';
import type { ChatMessage, ChatSession, SessionSummary } from '../src/types/index.ts';

const FIVE_SECTIONS = `【角色与人设锚点】
林雾冷静克制，在意旧怀表。
【关系现状】
与沈墨仍互相试探。
【关键事件】
两人在星港交换了钥匙。
【未解决悬念】
第三枚钥匙下落不明。
【世界变化】
北境冰原的航道解冻。`;

const API_CONFIG = {
  baseUrl: 'http://127.0.0.1:1234/v1',
  apiKey: '',
  model: 'test',
  temperature: 0.3,
  maxTokens: 512,
  contextWindow: 8192,
  systemDirective: '',
};

function makeMessages(count: number, chars = 600): ChatMessage[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `第${i}条：${'剧情推进。'.repeat(Math.ceil(chars / 5))}`,
    createdAt: i,
  })) as unknown as ChatMessage[];
}

function makeSession(messages: ChatMessage[]): ChatSession {
  return {
    id: 's1',
    title: '测试存档',
    characterId: 'c1',
    personaId: 'p1',
    messages,
    updatedAt: 0,
  };
}

const requester = async (params: { onFinishReason?: (reason: string) => void }) => {
  params.onFinishReason?.('stop');
  return FIVE_SECTIONS;
};

async function summarize(session: ChatSession, messages: ChatMessage[], fromIndex: number) {
  return summarizeSession({
    apiConfig: API_CONFIG,
    session,
    previousSummary: null,
    messages,
    fromIndex,
    requester: requester as never,
  });
}

test('incremental: over-budget batch only covers the oldest messages and reports a real watermark', async () => {
  const session = makeSession(makeMessages(20));
  const stats = pendingSummaryStats(session, []);
  const draft = await summarize(session, stats.messages, stats.firstIndex);

  // 9000 字预算装不下 20 条 600 字消息
  assert.ok(draft.toIndex < 20, `水位应停在覆盖到的位置，实际 ${draft.toIndex}`);
  assert.ok(draft.toIndex > 5, '一次不该只覆盖一两条');
  assert.equal(draft.fromIndex, stats.firstIndex);
  assert.equal(draft.covered, draft.toIndex - draft.fromIndex);
});

test('incremental: next round resumes exactly where the last one stopped', async () => {
  const messages = makeMessages(20);
  const session = makeSession(messages);
  const first = await summarize(session, messages.slice(1), 1);
  assert.ok(first.toIndex < 20);

  const summaries: SessionSummary[] = [
    {
      id: 'sum-1',
      sessionId: 's1',
      fromIndex: first.fromIndex,
      toIndex: first.toIndex,
      messageCount: first.toIndex,
      content: first.content,
      createdAt: 1,
      source: 'auto',
      shareable: true,
    },
  ];
  const stats = pendingSummaryStats(session, summaries);
  // 水位之后的剧情仍在待总结队列里，没有缺口
  assert.equal(stats.fromIndex, first.toIndex);
  assert.equal(stats.count, 20 - first.toIndex);

  const second = await summarize(session, stats.messages, stats.firstIndex);
  assert.equal(second.fromIndex, first.toIndex, '第二轮必须从上一轮的水位接着走');
  assert.ok(second.toIndex > first.toIndex);
});

test('incremental: placeholder messages advance the watermark without being fed to the model', async () => {
  const messages = [
    { id: 'm0', role: 'assistant', content: '开场白。', createdAt: 0 },
    { id: 'm1', role: 'user', content: '   ', createdAt: 1 },
    { id: 'm2', role: 'assistant', content: '...', createdAt: 2 },
    { id: 'm3', role: 'assistant', content: '星港的灯一盏盏亮起。', createdAt: 3 },
  ] as unknown as ChatMessage[];
  const session = makeSession(messages);
  const draft = await summarize(session, messages, 0);
  // 空消息与省略号没有正文，但不能把水位卡在它们前面
  assert.equal(draft.toIndex, 4);
  assert.equal(draft.covered, 4);
});

test('incremental: repeated auto summaries tile the whole session without gaps', async () => {
  const messages = makeMessages(45);
  const session = makeSession(messages);
  const summaries: SessionSummary[] = [];
  let rounds = 0;

  while (rounds < 20) {
    const stats = pendingSummaryStats(session, summaries);
    if (stats.count === 0) break;
    const draft: SessionSummaryDraft = await summarize(session, stats.messages, stats.firstIndex);
    summaries.push({
      id: `sum-${rounds}`,
      sessionId: 's1',
      fromIndex: draft.fromIndex,
      toIndex: draft.toIndex,
      messageCount: draft.toIndex,
      content: draft.content,
      createdAt: rounds,
      source: 'auto',
      shareable: true,
    });
    rounds += 1;
  }

  const sorted = [...summaries].sort((a, b) => a.fromIndex - b.fromIndex);
  assert.ok(sorted.length > 1, '长剧情应该分多轮增量总结');
  for (let i = 1; i < sorted.length; i += 1) {
    assert.equal(sorted[i].fromIndex, sorted[i - 1].toIndex, '相邻两轮的区间必须首尾相接');
  }
  assert.equal(sorted[sorted.length - 1].toIndex, messages.length, '最终要覆盖到最新一条');
});

test('pendingSummaryStats: firstIndex skips leading empty messages so the watermark stays accurate', () => {
  const messages = [
    { id: 'm0', role: 'assistant', content: '开场白。', createdAt: 0 },
    { id: 'm1', role: 'user', content: '  ', createdAt: 1 },
    { id: 'm2', role: 'assistant', content: '真正的剧情。', createdAt: 2 },
  ] as unknown as ChatMessage[];
  const session = makeSession(messages);
  const stats = pendingSummaryStats(session, [
    {
      id: 'sum-0',
      sessionId: 's1',
      fromIndex: 0,
      toIndex: 1,
      messageCount: 1,
      content: FIVE_SECTIONS,
      createdAt: 0,
      source: 'auto',
      shareable: true,
    },
  ]);
  assert.equal(stats.fromIndex, 1);
  assert.equal(stats.firstIndex, 2);
  assert.equal(stats.count, 1);
});
