import assert from 'node:assert/strict';
import test from 'node:test';
import { pendingMetaStats } from '../src/utils/cardRefineState.ts';
import { buildArcHistoryDigest } from '../src/utils/sessionMemory.ts';
import { deleteMessageInState } from '../src/store/domains/sessionActions.ts';
import type { ChatSession, SessionSummary } from '../src/types/index.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';

test('pendingMetaStats isolates refine progress across sessions', () => {
  const sessionB: ChatSession = {
    id: 'sess-b',
    title: '新存档',
    characterId: 'c1',
    personaId: 'p1',
    messages: [
      { id: 'm0', role: 'assistant', content: '开场白', timestamp: 100 },
      { id: 'm1', role: 'user', content: '你好', timestamp: 200 },
      { id: 'm2', role: 'assistant', content: '你好啊', timestamp: 300 },
    ],
    updatedAt: 300,
  };
  // 面具在另一个大存档里曾记录到第 2500 条消息，切到新存档不能切片成空数组
  const stats = pendingMetaStats(
    { sessionId: 'sess-a', messageCount: 2500, lastMessageId: 'old', lastRefinedAt: 50 },
    sessionB
  );
  assert.equal(stats.newMessages.length, 3);
  assert.equal(stats.hasDialogue, true);
});

test('buildArcHistoryDigest keeps more facts for wide-span folded archives', () => {
  const folded: SessionSummary = {
    id: 'sum-1',
    sessionId: 's1',
    fromIndex: 1,
    toIndex: 240,
    messageCount: 240,
    content: [
      '【关键事件】',
      '事件一：主角抵达星港并租下房间。',
      '事件二：在七号门道发现异常灰线。',
      '事件三：与港务局巡检首次交锋。',
      '事件四：从罗嫂处拿到南巷货栈底单。',
      '事件五：查明账本连着三天数目异常。',
    ].join('\n'),
    createdAt: 100,
    source: 'auto',
    shareable: true,
  };
  const latest: SessionSummary = {
    id: 'sum-2',
    sessionId: 's1',
    fromIndex: 240,
    toIndex: 270,
    messageCount: 270,
    content: '【关键事件】\n事件六：双方决定明天去对账。',
    createdAt: 200,
    source: 'auto',
    shareable: true,
  };
  const digest = buildArcHistoryDigest([folded, latest], 's1');
  assert.ok(digest.includes('事件四'));
  assert.ok(digest.includes('事件五'));
});

test('deleteMessageInState shifts summary indices and drops empty summaries', () => {
  const state = {
    sessions: [
      {
        id: 's1',
        title: 't',
        characterId: 'c1',
        personaId: 'p1',
        messages: [
          { id: 'm0', role: 'assistant', content: 'a', timestamp: 1 },
          { id: 'm1', role: 'user', content: 'b', timestamp: 2 },
          { id: 'm2', role: 'assistant', content: 'c', timestamp: 3 },
          { id: 'm3', role: 'user', content: 'd', timestamp: 4 },
        ],
        updatedAt: 4,
      },
    ],
    summaries: [
      {
        id: 'sum-early',
        sessionId: 's1',
        fromIndex: 1,
        toIndex: 2,
        messageCount: 2,
        content: '早期',
        createdAt: 10,
        source: 'auto',
        shareable: true,
      },
      {
        id: 'sum-late',
        sessionId: 's1',
        fromIndex: 2,
        toIndex: 4,
        messageCount: 4,
        content: '后期',
        createdAt: 20,
        source: 'auto',
        shareable: true,
      },
    ],
  } as unknown as PersistedState;

  // 删除 m1（下标 1）：sum-early（1..2）变成 1..1 被移除；sum-late（2..4）前移为 1..3
  const { state: next } = deleteMessageInState(state, 's1', 'm1', { silent: true });
  assert.equal(next.summaries.length, 1);
  assert.equal(next.summaries[0].id, 'sum-late');
  assert.equal(next.summaries[0].fromIndex, 1);
  assert.equal(next.summaries[0].toIndex, 3);
});
