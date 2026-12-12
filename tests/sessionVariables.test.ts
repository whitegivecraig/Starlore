import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage, ChatSession } from '../src/types/index.ts';
import type { PendingDelete, PersistedState } from '../src/store/useAppStore.ts';
import {
  deleteMessageInState,
  resolveVariablesBeforeMessage,
  restorePendingDeleteInState,
  updateMessageContentInState,
} from '../src/store/domains/sessionActions.ts';
import { extractVariableUpdates } from '../src/utils/macroEngine.ts';

function msg(id: string, variables?: Record<string, string | number>): ChatMessage {
  return { id, role: 'assistant', content: `正文 ${id}`, timestamp: 1, variables } as ChatMessage;
}

const AFFECTION_UPDATE =
  "<UpdateVariable>\n_.add('艾琳_好感', 2)\n</UpdateVariable>\n她把杯子推过来。";

test('resolveVariablesBeforeMessage: 重抽中间消息时用更早的快照', () => {
  const messages = [msg('m1', { 艾琳_好感: 32 }), msg('m2'), msg('m3', { 艾琳_好感: 34 })];
  assert.deepEqual(resolveVariablesBeforeMessage(messages, 'm3', { 艾琳_好感: 34 }), {
    艾琳_好感: 32,
  });
});

test('resolveVariablesBeforeMessage: 重抽最早产生变量的那条从零重算，不叠加旧值', () => {
  const messages = [msg('m1', { 艾琳_好感: 32 }), msg('m2')];
  const base = resolveVariablesBeforeMessage(messages, 'm1', { 艾琳_好感: 32 });
  assert.equal(base, undefined);

  const parsed = extractVariableUpdates(AFFECTION_UPDATE, base);
  // 旧逻辑会把 m1 自己的 32 当基线 -> 34；现在从零重算 -> 2（与原出生那次一致）
  assert.deepEqual(parsed.variables, { 艾琳_好感: 2 });
});

test('resolveVariablesBeforeMessage: 新生成 / 续写沿用存档最新变量', () => {
  const messages = [msg('m1', { 艾琳_好感: 32 }), msg('m2')];
  assert.deepEqual(resolveVariablesBeforeMessage(messages, 'm2', { 艾琳_好感: 32 }), {
    艾琳_好感: 32,
  });
  assert.equal(resolveVariablesBeforeMessage([], 'new', undefined), undefined);
});

test('resolveVariablesBeforeMessage: 存档变量与目标快照不同（如导入变量）时仍沿用存档', () => {
  const messages = [msg('m1', { 艾琳_好感: 32 })];
  assert.deepEqual(
    resolveVariablesBeforeMessage(messages, 'm1', { 艾琳_好感: 32, 钥匙: true }),
    { 艾琳_好感: 32, 钥匙: true }
  );
});

test('流式更新消息：其他会话、其他消息与未变化字段保持原引用', () => {
  const m1 = msg('m1');
  const m2 = msg('m2');
  const other = { id: 's2', messages: [msg('other')] } as ChatSession;
  const session = { id: 's1', messages: [m1, m2], updatedAt: 1 } as ChatSession;
  const prev = { sessions: [session, other] } as unknown as PersistedState;

  const next = updateMessageContentInState(prev, 's1', 'm2', '新内容');
  const nextSession = next.sessions[0];

  assert.equal(next.sessions[1], other);
  assert.equal(nextSession.messages[0], m1);
  assert.equal(nextSession.messages[1].content, '新内容');
  assert.equal(nextSession.messages[1].id, 'm2');
  assert.equal(updateMessageContentInState(next, 'missing', 'm2', 'x'), next);
  assert.equal(updateMessageContentInState(next, 's1', 'missing', 'x'), next);
});

test('删除消息后撤销：variables 跟着恢复到被删消息的快照', () => {
  const m1 = msg('m1', { 艾琳_好感: 32 });
  const m2 = msg('m2', { 艾琳_好感: 36, 艾琳_心情: '微动' });
  const session = {
    id: 's1',
    title: '测试',
    messages: [m1, m2],
    variables: { 艾琳_好感: 36, 艾琳_心情: '微动' },
    updatedAt: 1,
  } as unknown as ChatSession;
  const prev = {
    sessions: [session],
    activeSessionId: 's1',
    summaries: [],
  } as unknown as PersistedState;

  const { state, pending } = deleteMessageInState(prev, 's1', 'm2');
  assert.ok(pending);
  assert.deepEqual(state.sessions[0].variables, { 艾琳_好感: 32 });

  const restored = restorePendingDeleteInState(state, pending as PendingDelete);
  assert.deepEqual(
    restored.sessions[0].messages.map((m) => m.id),
    ['m1', 'm2']
  );
  assert.deepEqual(restored.sessions[0].variables, { 艾琳_好感: 36, 艾琳_心情: '微动' });
});

test('删除唯一带变量的消息后，撤销能恢复它自己的快照', () => {
  const m1 = msg('m1', { 艾琳_好感: 32 });
  const session = {
    id: 's1',
    title: '测试',
    messages: [m1],
    variables: { 艾琳_好感: 32 },
    updatedAt: 1,
  } as unknown as ChatSession;
  const prev = { sessions: [session], activeSessionId: 's1', summaries: [] } as unknown as PersistedState;

  const { state, pending } = deleteMessageInState(prev, 's1', 'm1');
  assert.equal(state.sessions[0].variables, undefined);
  const restored = restorePendingDeleteInState(state, pending as PendingDelete);
  assert.deepEqual(restored.sessions[0].variables, { 艾琳_好感: 32 });
});
