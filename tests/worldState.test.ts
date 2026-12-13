import assert from 'node:assert/strict';
import test from 'node:test';
import { PRESET_CHARACTERS, PRESET_PERSONAS } from '../src/data/presets.ts';
import {
  setMessageVisibilityInState,
  updateWorldStateInState,
} from '../src/store/domains/sessionActions.ts';
import { normalizePersistedState, parsePersistedState } from '../src/store/stateNormalizer.ts';
import type { ChatMessage, ChatSession, WorldLedger } from '../src/types/index.ts';
import {
  applyWorldStatePatch,
  composeVisibleTo,
  filterMessagesForSpeaker,
  MAX_STANCE_CHARS,
  normalizeWorldLedger,
  partitionMessagesByVisibility,
  setCharacterKnown,
} from '../src/utils/worldState.ts';

function makeSession(worldState?: unknown): ChatSession {
  const base: ChatSession = {
    id: 'sess-ledger',
    title: '账本',
    characterId: PRESET_CHARACTERS[0].id,
    personaId: PRESET_PERSONAS[0].id,
    messages: [],
    updatedAt: 1,
  };
  return worldState === undefined ? base : { ...base, worldState: worldState as WorldLedger };
}

function makeMessage(
  id: string,
  visibleToCharacterIds?: string[],
  extra: Partial<ChatMessage> = {}
): ChatMessage {
  return {
    id,
    role: 'assistant',
    content: id,
    timestamp: 1,
    visibleToCharacterIds,
    ...extra,
  };
}

// ── 归一化：脏数据与旧存档不能抛错 ──────────────────────────────────────────

test('世界账本: 缺失或非法输入收敛为空账本', () => {
  const brokenInputs: unknown[] = [undefined, null, '', '坏数据', 42, true, [], [1, 2], () => 0];
  for (const raw of brokenInputs) {
    assert.deepEqual(normalizeWorldLedger(raw), {});
  }
});

test('存档归一化: 脏时间线字段被彻底清除，合法锚点无损保留', () => {
  const base = makeSession();
  const dirty = normalizePersistedState({
    sessions: [
      {
        ...base,
        timelineOrder: 'abc',
        timelineEra: '   ',
      } as unknown as ChatSession,
    ],
  });
  const dirtySession = dirty.sessions[0];
  assert.equal(Object.prototype.hasOwnProperty.call(dirtySession, 'timelineOrder'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(dirtySession, 'timelineEra'), false);

  // NaN / Infinity 这类「是数字但无意义」的值同样不能残留
  const nan = normalizePersistedState({
    sessions: [
      { ...base, timelineOrder: Number.NaN, timelineEra: 42 } as unknown as ChatSession,
    ],
  });
  assert.equal(Object.prototype.hasOwnProperty.call(nan.sessions[0], 'timelineOrder'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(nan.sessions[0], 'timelineEra'), false);

  const valid = normalizePersistedState({
    sessions: [{ ...base, timelineOrder: -20, timelineEra: '二十年前·旧港' }],
  });
  assert.equal(valid.sessions[0].timelineOrder, -20);
  assert.equal(valid.sessions[0].timelineEra, '二十年前·旧港');

  // 超长时期标签按码点截断到 30 字
  const clipped = normalizePersistedState({
    sessions: [{ ...base, timelineEra: '界'.repeat(40) }],
  });
  assert.equal(clipped.sessions[0].timelineEra?.length, 30);
});

test('世界账本: 脏字段清洗（去空白、去重、非法值丢弃、原型键过滤）', () => {
  const dirty = JSON.parse(`{
    "timeLabel": "  黄昏  ",
    "weather": 42,
    "location": "   ",
    "presentCharacterIds": ["c-a", " c-a ", "", null, "c-b", 7, "c-b"],
    "inventory": {
      "player": "断剑",
      "c-a": ["药水", "药水", ""],
      "c-b": [],
      "  ": ["垃圾"],
      "__proto__": ["污染"]
    },
    "flags": {
      "rain": true,
      "day": 3,
      "label": " 夜 ",
      "bad": { "nested": 1 },
      "empty": "   "
    }
  }`) as unknown;

  const ledger = normalizeWorldLedger(dirty);
  assert.deepEqual(ledger, {
    timeLabel: '黄昏',
    presentCharacterIds: ['c-a', 'c-b', '7'],
    inventory: { player: ['断剑'], 'c-a': ['药水'] },
    flags: { rain: true, day: 3, label: '夜' },
  });
  // 原型污染键必须被丢弃，且结果对象的原型保持干净
  assert.equal(Object.getPrototypeOf(ledger.inventory), Object.prototype);
  assert.equal(Object.getPrototypeOf(ledger.flags), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(ledger.inventory ?? {}, '__proto__'), false);
  // 幂等：归一化结果再过一遍保持不变
  assert.deepEqual(normalizeWorldLedger(ledger), ledger);
});

test('存档归一化: 旧存档无 worldState 或 worldState 损坏时收敛为空账本', () => {
  const legacy = normalizePersistedState({ sessions: [makeSession()] });
  assert.deepEqual(legacy.sessions[0].worldState, {});

  const brokenValues: unknown[] = ['坏数据', 42, [], null, { timeLabel: 123, inventory: 'x' }];
  for (const broken of brokenValues) {
    const state = normalizePersistedState({ sessions: [makeSession(broken)] });
    assert.deepEqual(state.sessions[0].worldState, {});
  }
});

test('存档归一化: 合法 worldState 原样保留（含 JSON 存档解析）', () => {
  const parsed = parsePersistedState(
    JSON.stringify({
      sessions: [
        makeSession({
          timeLabel: '第2天 14:30',
          weather: '暴雨',
          location: '旧港',
          presentCharacterIds: ['char-a', 'char-b'],
          inventory: { player: ['断剑'] },
          flags: { alarm: true },
        }),
      ],
    })
  );
  assert.equal(parsed?.sessions[0].worldState?.timeLabel, '第2天 14:30');
  assert.equal(parsed?.sessions[0].worldState?.location, '旧港');
  assert.deepEqual(parsed?.sessions[0].worldState?.presentCharacterIds, ['char-a', 'char-b']);
});

// ── NPC 一行式当前立场：归一化 / 合并删除 / 旧存档兼容 ──────────────────

test('世界账本: stances 归一化过滤原型键、空白值与脏类型，并按码点限长', () => {
  const dirty = JSON.parse(`{
    "stances": {
      "  c-a  ": "  想留住玩家，但嘴上不肯说  ",
      "c-b": "“…”",
      "": "无人归属",
      "__proto__": "污染",
      "constructor": "污染",
      "c-c": 42,
      "c-long": "${'意'.repeat(120)}"
    }
  }`) as unknown;

  const ledger = normalizeWorldLedger(dirty);
  const stances = ledger.stances ?? {};
  assert.equal(stances['c-a'], '想留住玩家，但嘴上不肯说');
  // 纯标点清洗后为空，不写进账本
  assert.equal('c-b' in stances, false);
  assert.equal('c-c' in stances, false);
  assert.equal(Object.prototype.hasOwnProperty.call(stances, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(stances, 'constructor'), false);
  assert.equal(Array.from(stances['c-long']).length, MAX_STANCE_CHARS);
  assert.equal(Object.keys(stances).length, 2);
});

test('世界账本: stances 空表不写入，旧存档缺字段完全向后兼容', () => {
  const base = makeSession({ timeLabel: '黄昏', stances: { 'char-a': '想拖住玩家' } });
  const state = normalizePersistedState({ sessions: [base] });
  assert.deepEqual(state.sessions[0].worldState?.stances, { 'char-a': '想拖住玩家' });

  const empty = normalizeWorldLedger({ stances: { '  ': '无效', 'char-b': '   ' } });
  assert.equal('stances' in empty, false);

  // 旧存档（无 stances）经过一次补丁合并不应凭空多出字段
  const legacy = makeSession({ timeLabel: '黄昏', presentCharacterIds: ['char-a'] });
  const patched = applyWorldStatePatch(legacy.worldState ?? {}, { weather: '雨' });
  assert.equal(patched.weather, '雨');
  assert.equal('stances' in patched, false);
});

test('存档归一化: 分角接力开关随存档保存，旧存档缺字段保持默认关闭', () => {
  const legacy = makeSession();
  const relay = { ...makeSession(), id: 'sess-relay', relayMode: true };
  const state = normalizePersistedState({ sessions: [legacy, relay] });
  const legacyOut = state.sessions.find((s) => s.id === legacy.id);
  const relayOut = state.sessions.find((s) => s.id === 'sess-relay');
  assert.equal(legacyOut?.relayMode, undefined);
  assert.equal(legacyOut?.relayMode === true, false);
  assert.equal(relayOut?.relayMode, true);
});

// ── 战争迷雾：按发言角色隔离知情信息 ────────────────────────────────────────

test('战争迷雾: 角色 A 看不到仅 B 知情的消息，公开消息两人都可见', () => {
  const messages: ChatMessage[] = [
    makeMessage('公开-无字段'),
    makeMessage('公开-空数组', []),
    makeMessage('仅B知情', ['char-b']),
    makeMessage('A与B共同知情', ['char-a', 'char-b']),
    makeMessage('仅A知情', ['char-a']),
    makeMessage('系统旁白', [], { role: 'system' }),
  ];

  // 无目标角色（含空白字符串）返回全部
  assert.deepEqual(
    filterMessagesForSpeaker(messages).map((m) => m.id),
    messages.map((m) => m.id)
  );
  assert.deepEqual(
    filterMessagesForSpeaker(messages, '   ').map((m) => m.id),
    messages.map((m) => m.id)
  );

  assert.deepEqual(
    filterMessagesForSpeaker(messages, 'char-a').map((m) => m.id),
    ['公开-无字段', '公开-空数组', 'A与B共同知情', '仅A知情', '系统旁白']
  );
  assert.deepEqual(
    filterMessagesForSpeaker(messages, 'char-b').map((m) => m.id),
    ['公开-无字段', '公开-空数组', '仅B知情', 'A与B共同知情', '系统旁白']
  );
});

test('战争迷雾: 旁白开关与脏输入', () => {
  const messages: ChatMessage[] = [
    makeMessage('公开台词'),
    makeMessage('系统', [], { role: 'system' }),
    makeMessage('导演旁白', [], { role: 'user', kind: 'directive' }),
    makeMessage('仅B', ['char-b']),
  ];

  assert.deepEqual(
    filterMessagesForSpeaker(messages, 'char-a', { includeNarration: false }).map((m) => m.id),
    ['公开台词']
  );
  assert.deepEqual(filterMessagesForSpeaker([], 'char-a'), []);
  assert.deepEqual(
    filterMessagesForSpeaker(null as unknown as ChatMessage[], 'char-a'),
    []
  );
});

// ── 补丁合并：幂等、去重、浅合并、不改入参 ──────────────────────────────────

test('世界账本补丁: 幂等合并、数组去重、对象浅合并且不改入参', () => {
  const base: WorldLedger = {
    timeLabel: '黄昏',
    location: '旧港',
    presentCharacterIds: ['char-a', 'char-a', 'char-b'],
    inventory: { player: ['断剑'], 'char-a': ['药水'] },
    flags: { rain: true, day: 1 },
  };
  const snapshot = structuredClone(base);
  const patch: Partial<WorldLedger> = {
    timeLabel: '  深夜 ',
    presentCharacterIds: ['char-b', 'char-c', 'char-c'],
    inventory: { 'char-a': ['药水', '火把'], 'char-c': ['地图'] },
    flags: { day: 2, rain: false },
  };

  const merged = applyWorldStatePatch(base, patch);
  assert.deepEqual(merged, {
    timeLabel: '深夜',
    location: '旧港',
    presentCharacterIds: ['char-a', 'char-b', 'char-c'],
    inventory: { player: ['断剑'], 'char-a': ['药水', '火把'], 'char-c': ['地图'] },
    flags: { rain: false, day: 2 },
  });
  // 幂等：同一补丁重复应用不再产生变化
  assert.deepEqual(applyWorldStatePatch(merged, patch), merged);
  // 空补丁不改动原账本
  assert.deepEqual(applyWorldStatePatch(base, {}), normalizeWorldLedger(base));
  // 入参不被修改
  assert.deepEqual(base, snapshot);
});

// ── 迷雾透视与批量修正：纯逻辑先行 ──────────────────────────────────────────

test('战争迷雾透视: 按角色切出「已知」与「被隔离」两组消息 id', () => {
  const messages: ChatMessage[] = [
    makeMessage('公开'),
    makeMessage('仅B知情', ['char-b']),
    makeMessage('A与B共同知情', ['char-a', 'char-b']),
    makeMessage('仅A知情', ['char-a']),
    makeMessage('系统旁白', [], { role: 'system' }),
    makeMessage('导演指令', [], { role: 'user', kind: 'directive' }),
  ];

  const fog = partitionMessagesByVisibility(messages, 'char-a');
  assert.deepEqual(fog.visibleIds, ['公开', 'A与B共同知情', '仅A知情', '系统旁白', '导演指令']);
  assert.deepEqual(fog.isolatedIds, ['仅B知情']);
  // 与 filterMessagesForSpeaker 的判定必须完全一致，避免「透视看到的」和「模型收到的」两套口径
  assert.deepEqual(
    filterMessagesForSpeaker(messages, 'char-a').map((m) => m.id),
    fog.visibleIds
  );

  const noNarration = partitionMessagesByVisibility(messages, 'char-a', {
    includeNarration: false,
  });
  assert.deepEqual(noNarration.isolatedIds, ['仅B知情', '系统旁白', '导演指令']);

  const all = partitionMessagesByVisibility(messages, '  ');
  assert.equal(all.visibleIds.length, messages.length);
  assert.deepEqual(all.isolatedIds, []);
  assert.deepEqual(partitionMessagesByVisibility([], 'char-a'), {
    visibleIds: [],
    isolatedIds: [],
  });
});

test('战争迷雾修正: setCharacterKnown 让知情范围在白名单与全场公开之间收敛', () => {
  const all = ['char-a', 'char-b', 'char-c'];

  // 公开 → 对某人保密：收敛成其余角色的白名单
  assert.deepEqual(
    setCharacterKnown({
      visibleTo: undefined,
      characterId: 'char-a',
      known: false,
      allCharacterIds: all,
    }),
    ['char-b', 'char-c']
  );
  // 公开消息勾选「知情」不产生字段（保持精简）
  assert.equal(
    setCharacterKnown({
      visibleTo: [],
      characterId: 'char-a',
      known: true,
      allCharacterIds: all,
    }),
    undefined
  );
  // 补齐后等于全员 → 合并回全场公开
  assert.equal(
    setCharacterKnown({
      visibleTo: ['char-b', 'char-c'],
      characterId: 'char-a',
      known: true,
      allCharacterIds: all,
    }),
    undefined
  );
  assert.deepEqual(
    setCharacterKnown({
      visibleTo: ['char-b'],
      characterId: 'char-a',
      known: true,
      allCharacterIds: all,
    }),
    ['char-b', 'char-a']
  );
  // 白名单里剔除某人
  assert.deepEqual(
    setCharacterKnown({
      visibleTo: ['char-a', 'char-b'],
      characterId: 'char-a',
      known: false,
      allCharacterIds: all,
    }),
    ['char-b']
  );
  // 剔除后只剩本人：退化为全场公开（避免出现「0 人可见」的死锁消息）
  assert.equal(
    setCharacterKnown({
      visibleTo: ['char-a'],
      characterId: 'char-a',
      known: false,
      allCharacterIds: all,
    }),
    undefined
  );
  // 本来就不知情 / 本来就公开，保持不变
  assert.deepEqual(
    setCharacterKnown({ visibleTo: ['char-b'], characterId: 'char-a', known: false }),
    ['char-b']
  );
  assert.equal(
    setCharacterKnown({ visibleTo: undefined, characterId: 'char-a', known: true }),
    undefined
  );
  // 脏输入：空角色 id 与去重
  assert.deepEqual(
    setCharacterKnown({
      visibleTo: [' char-b ', 'char-b', ''],
      characterId: '  ',
      known: false,
    }),
    ['char-b']
  );
});

// ── 知情角色写入与存档动作 ──────────────────────────────────────────────────

test('知情角色: composeVisibleTo 合并在场角色与发言目标并去重', () => {
  assert.equal(composeVisibleTo({}), undefined);
  assert.equal(composeVisibleTo({ presentCharacterIds: ['', '  '] }), undefined);
  assert.deepEqual(
    composeVisibleTo({
      presentCharacterIds: ['char-a', ' char-a ', '', 'char-b'],
      targetCharacterId: 'char-b',
    }),
    ['char-a', 'char-b']
  );
  assert.deepEqual(composeVisibleTo({ targetCharacterId: '  char-c ' }), ['char-c']);
});

test('存档动作: updateWorldStateInState 幂等合并且不串档', () => {
  const state = normalizePersistedState({
    sessions: [makeSession(), { ...makeSession(), id: 'sess-other' }],
  });
  const patch: Partial<WorldLedger> = {
    location: '酒馆',
    presentCharacterIds: ['char-a', 'char-b'],
    flags: { metBoss: true },
  };
  const once = updateWorldStateInState(state, 'sess-ledger', patch);
  const twice = updateWorldStateInState(once, 'sess-ledger', patch);
  const session = twice.sessions.find((s) => s.id === 'sess-ledger');

  assert.deepEqual(session?.worldState, {
    location: '酒馆',
    presentCharacterIds: ['char-a', 'char-b'],
    flags: { metBoss: true },
  });
  assert.deepEqual(session?.worldState, once.sessions.find((s) => s.id === 'sess-ledger')?.worldState);
  assert.deepEqual(twice.sessions.find((s) => s.id === 'sess-other')?.worldState, {});
});

test('存档动作: setMessageVisibilityInState 可设置与清除知情角色', () => {
  const state = normalizePersistedState({ sessions: [makeSession()] });
  const withMessage = {
    ...state,
    sessions: state.sessions.map((s) => ({
      ...s,
      messages: [{ id: 'msg-1', role: 'assistant' as const, content: '私密台词', timestamp: 1 }],
    })),
  };

  const visible = setMessageVisibilityInState(withMessage, 'sess-ledger', 'msg-1', [
    'char-a',
    ' char-b ',
    'char-a',
  ]);
  assert.deepEqual(
    visible.sessions[0].messages[0].visibleToCharacterIds,
    ['char-a', 'char-b']
  );

  const cleared = setMessageVisibilityInState(visible, 'sess-ledger', 'msg-1', undefined);
  assert.equal('visibleToCharacterIds' in cleared.sessions[0].messages[0], false);
});
