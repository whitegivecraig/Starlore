import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compactPreviousSummaryRef,
  EPISODE_PREV_REF_MAX_CHARS,
  localMemoryText,
  refineSummary,
  summarizeSession,
} from '../src/utils/sessionMemory.ts';
import { addSummaryInState } from '../src/store/domains/personaAndSummaryActions.ts';
import type { ApiConfig, ChatMessage, ChatSession, SessionSummary } from '../src/types/index.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';

const API_CONFIG: ApiConfig = {
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-chat',
  temperature: 0.3,
  maxTokens: 1024,
  contextWindow: 16384,
  systemDirective: '',
  summaryCharLimit: 1400,
};

const EPISODE_1 = `【角色与人设锚点】
林雾冷静克制，随身携带旧怀表。
【关系现状】
林雾与沈墨初次结伴调查码头失踪案。
【关键事件】
两人在三号泊位发现带有盐霜的铁匣，约定夜半开匣。
【未解决悬念】
铁匣刻字含义尚未破译。
【世界变化】
港务局封锁了外港航道。`;

const EPISODE_2 = `【角色与人设锚点】
林雾对旧怀表的异常停摆保持警觉。
【关系现状】
沈墨主动交出半枚铜钥，双方信任加深。
【关键事件】
夜半开匣触发微涌，钟楼旧账本现世，记录着七年前的沉船名单。
【未解决悬念】
名单末页被撕去的那个人是谁。
【世界变化】
外港浓雾提前降临，轮渡停航。`;

function makeSession(count = 20): ChatSession {
  const messages: ChatMessage[] = Array.from({ length: count }, (_, i) => ({
    id: `m-${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `第 ${i} 条剧情推进对话。`,
    timestamp: i + 1,
  }));
  return {
    id: 'sess-ep',
    title: '雾港调查',
    characterId: 'c1',
    personaId: 'p1',
    messages,
    updatedAt: 100,
  };
}

test('summarizeSession(mode=episode): 旧摘要仅作只读参考，生成独立分段卡片且不被 addSummaryInState 吸收', async () => {
  const session = makeSession(24);
  const prevSummary: SessionSummary = {
    id: 'sum-ep-1',
    sessionId: session.id,
    fromIndex: 1,
    toIndex: 12,
    messageCount: 12,
    content: EPISODE_1,
    createdAt: 10,
    source: 'manual',
    shareable: true,
    kind: 'episode',
  };

  let capturedUserPrompt = '';
  const draft = await summarizeSession({
    apiConfig: API_CONFIG,
    session,
    previousSummary: prevSummary,
    messages: session.messages.slice(12),
    fromIndex: 12,
    mode: 'episode',
    requester: (async (params: { messages: Array<{ role: string; content: string }>; onFinishReason?: (r: string) => void }) => {
      capturedUserPrompt = params.messages.find((m) => m.role === 'user')?.content ?? '';
      params.onFinishReason?.('stop');
      return EPISODE_2;
    }) as never,
  });

  assert.equal(draft.kind, 'episode');
  assert.ok(capturedUserPrompt.includes('前情参考（只读背景'), '独立模式应提示模型不要重复抄写旧摘要');
  assert.ok(!capturedUserPrompt.includes('旧摘要（请合并'), '独立模式不应要求合并覆写旧摘要');

  const baseState = { summaries: [prevSummary] } as unknown as PersistedState;
  const { state: nextState } = addSummaryInState(baseState, {
    sessionId: session.id,
    fromIndex: draft.fromIndex,
    toIndex: draft.toIndex,
    messageCount: draft.toIndex,
    content: draft.content,
    source: 'manual',
    shareable: true,
    kind: draft.kind,
  });

  assert.equal(nextState.summaries.length, 2, '两张独立分段卡片必须同时保留，不能吞掉旧卡片');
  assert.equal(nextState.summaries[0].id, 'sum-ep-1');
  assert.equal(nextState.summaries[1].kind, 'episode');
});

test('localMemoryText: 多张独立分段卡片按时间正序拼接注入，不丢前一段剧情', () => {
  const s1: SessionSummary = {
    id: 'sum-1',
    sessionId: 'sess-ep',
    fromIndex: 1,
    toIndex: 30,
    messageCount: 30,
    content: EPISODE_1,
    createdAt: 1,
    source: 'auto',
    shareable: true,
    kind: 'episode',
  };
  const s2: SessionSummary = {
    id: 'sum-2',
    sessionId: 'sess-ep',
    fromIndex: 30,
    toIndex: 60,
    messageCount: 60,
    content: EPISODE_2,
    createdAt: 2,
    source: 'auto',
    shareable: true,
    kind: 'episode',
  };

  const text = localMemoryText(s2, [s1, s2]);
  assert.ok(text.includes('第 1–30 条剧情摘要'));
  assert.ok(text.includes('第 30–60 条剧情摘要'));
  assert.ok(text.includes('三号泊位发现带有盐霜的铁匣'), '早期独立卡片核心事件仍被完整保留');
  assert.ok(text.includes('钟楼旧账本现世'), '最新独立卡片核心事件完整保留');
  assert.ok(text.indexOf('第 1–30 条') < text.indexOf('第 30–60 条'), '按时间正序注入');
});

test('refineSummary: 对单条冗长摘要做 AI 语义提炼压缩并保留五段结构', async () => {
  const verbose: SessionSummary = {
    id: 'sum-long',
    sessionId: 'sess-ep',
    fromIndex: 1,
    toIndex: 50,
    messageCount: 50,
    content: `${EPISODE_1}\n${'这段描写非常冗长反复铺陈同一件旧事。'.repeat(40)}`,
    createdAt: 1,
    source: 'manual',
    shareable: true,
    kind: 'episode',
  };

  const refined = await refineSummary({
    apiConfig: API_CONFIG,
    summary: verbose,
    requester: (async () => EPISODE_1) as never,
  });

  assert.ok(refined.afterChars < refined.beforeChars, '提炼后字数应明显小于原文');
  assert.ok(refined.content.includes('【角色与人设锚点】'));
  assert.ok(refined.content.includes('【关键事件】'));
  assert.ok(refined.content.includes('【世界变化】'));
});

test('summarizeSession(mode=episode): 使用精炼分段系统提示词，前情参考被压缩以节省输入 Token', async () => {
  const session = makeSession(24);
  const bloatedPrev: SessionSummary = {
    id: 'sum-bloated',
    sessionId: session.id,
    fromIndex: 1,
    toIndex: 12,
    messageCount: 12,
    content: `${EPISODE_1}\n${'冗长背景细节。'.repeat(200)}`,
    createdAt: 10,
    source: 'manual',
    shareable: true,
    kind: 'episode',
  };

  let capturedSystem = '';
  let capturedUser = '';
  await summarizeSession({
    apiConfig: { ...API_CONFIG, summaryCharLimit: 3000 },
    session,
    previousSummary: bloatedPrev,
    messages: session.messages.slice(12),
    fromIndex: 12,
    mode: 'episode',
    requester: (async (params: { messages: Array<{ role: string; content: string }>; onFinishReason?: (r: string) => void }) => {
      capturedSystem = params.messages.find((m) => m.role === 'system')?.content ?? '';
      capturedUser = params.messages.find((m) => m.role === 'user')?.content ?? '';
      params.onFinishReason?.('stop');
      return EPISODE_2;
    }) as never,
  });

  assert.ok(capturedSystem.includes('分段剧情记录员'), '独立模式应使用专属精炼系统提示词');
  assert.ok(capturedSystem.includes('850 字以内'), '默认 3000 上限下单张独立卡目标应收敛在 850 字内');
  assert.ok(capturedSystem.includes('无新变化'), '无变化段落应允许直写无新变化而不水字数');
  const compactRef = compactPreviousSummaryRef(bloatedPrev.content);
  assert.ok(compactRef.length <= EPISODE_PREV_REF_MAX_CHARS + 2, '前情参考应压进 450 字内');
  assert.ok(capturedUser.length < bloatedPrev.content.length, '用户提示词不再整张塞入超长旧摘要');
});
