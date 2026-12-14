import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SESSION_PERSIST_THROTTLE_MS,
  appendUniqueDirective,
  buildRoomSessionRecord,
  currentBeatOf,
  mergeFogEvents,
  shouldPersistSession,
  toCharacterSummaries,
} from '../src/hooks/room/roomChannelHelpers.ts';
import type { RoomTurnEndEvent } from '../src/utils/roomProtocol.ts';

function fog(turn: number, messageId: string): RoomTurnEndEvent {
  return {
    kind: 'turnEnd',
    turn,
    messageId,
    sessionId: 's1',
    content: `c-${messageId}`,
  };
}

test('mergeFogEvents: dedupes by messageId and keeps turn order', () => {
  const existing = [fog(2, 'm2'), fog(1, 'm1')];
  const incoming = [fog(3, 'm3'), fog(1, 'm1')];

  const merged = mergeFogEvents(existing, incoming);

  assert.deepEqual(
    merged.map((e) => e.messageId),
    ['m1', 'm2', 'm3']
  );
  // 重复 messageId（m1）必须被丢弃，结果按回合升序
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((e) => e.turn),
    [1, 2, 3]
  );
});

test('mergeFogEvents: sorts newly appended events by turn', () => {
  const existing = [fog(5, 'a'), fog(9, 'b')];
  const incoming = [fog(7, 'c'), fog(1, 'd')];

  const merged = mergeFogEvents(existing, incoming);

  assert.deepEqual(
    merged.map((e) => e.turn),
    [1, 5, 7, 9]
  );
  assert.deepEqual(
    merged.map((e) => e.messageId),
    ['d', 'a', 'c', 'b']
  );
});

test('mergeFogEvents: empty-input boundaries do not mutate inputs', () => {
  const existing = [fog(1, 'a')];
  const incoming = [fog(2, 'b')];

  // 空 existing：全部并入
  const fromEmpty = mergeFogEvents([], incoming);
  assert.equal(fromEmpty.length, 1);
  assert.equal(fromEmpty[0].messageId, 'b');

  // 空 incoming：返回等价副本
  const withEmpty = mergeFogEvents(existing, []);
  assert.deepEqual(withEmpty, existing);
  assert.notEqual(withEmpty, existing, '应返回新数组而不是原引用');

  // 双方都空
  assert.deepEqual(mergeFogEvents([], []), []);

  // 原数组不被修改
  assert.equal(existing.length, 1);
  assert.equal(incoming.length, 1);
});

test('mergeFogEvents: all-duplicate incoming yields a copy with same length', () => {
  const existing = [fog(1, 'a'), fog(2, 'b')];
  const merged = mergeFogEvents(existing, [fog(9, 'a')]);
  assert.equal(merged.length, 2);
  assert.deepEqual(
    merged.map((e) => e.messageId),
    ['a', 'b']
  );
});

test('currentBeatOf: returns last beat event and ignores private turnEnd', () => {
  assert.equal(currentBeatOf(null), null);
  assert.equal(
    currentBeatOf({ events: [{ kind: 'turnEnd' }] } as never),
    null
  );
  const beat = { tone: 'tense', location: '灯塔' } as never;
  assert.deepEqual(
    currentBeatOf({ events: [{ kind: 'beat', beat }, { kind: 'worldPatch' }] } as never),
    beat
  );
});

test('toCharacterSummaries / appendUniqueDirective: mapping and inbox dedupe', () => {
  const summaries = toCharacterSummaries([
    { id: 'c1', name: '林晚', tagline: '守灯人' },
    { id: 'c2', name: '阿岚', tagline: '' },
  ] as never);
  assert.deepEqual(summaries, [
    { id: 'c1', name: '林晚', epithet: '守灯人' },
    { id: 'c2', name: '阿岚', epithet: undefined },
  ]);

  const d = {
    kind: 'directive' as const,
    directiveId: 'd1',
    authorPeerId: 'p1',
    authorName: '玩家',
    text: '行动',
    mode: 'ic' as const,
    at: 1,
  };
  const next = appendUniqueDirective([d], { ...d });
  assert.equal(next.length, 1, '同 id 不重复入箱');
  const grown = appendUniqueDirective([d], { ...d, directiveId: 'd2' });
  assert.equal(grown.length, 2);
});

test('shouldPersistSession / buildRoomSessionRecord: throttle + record assembly', () => {
  const now = 10_000;
  assert.equal(shouldPersistSession(now, now - SESSION_PERSIST_THROTTLE_MS, true), true);
  assert.equal(
    shouldPersistSession(now, now - SESSION_PERSIST_THROTTLE_MS + 1, true),
    false,
    '窗口内的高频快照应跳过'
  );
  assert.equal(shouldPersistSession(now, 0, false), true, '关键节点立即落盘');

  const rec = buildRoomSessionRecord(
    {
      phase: 'guest',
      roomId: 'r1',
      keyStr: 'k',
      peerId: 'p1',
      name: '旅人',
      characterId: 'c1',
      requestedRoleId: null,
      ready: false,
      activeSessionId: 's1',
    },
    42,
    now
  );
  assert.equal(rec.lastSeq, 42);
  assert.equal(rec.savedAt, now);
  assert.equal(rec.requestedRoleId, null);
  assert.equal(rec.ready, false);
});
