import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ChatMessage,
  Character,
  SessionFact,
  SessionSummary,
  UserPersona,
  Worldbook,
} from '../src/types/index.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import {
  promoteFactToWorldbookInState,
  updateSessionFactsInState,
} from '../src/store/domains/memoryFactActions.ts';
import { branchSessionInState } from '../src/store/domains/sessionActions.ts';
import { mergePersistedState } from '../src/utils/syncBundle.ts';
import { MAX_SESSION_FACTS } from '../src/utils/memory/factStore.ts';

function makeMessages(n: number): ChatMessage[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `m${i + 1}`,
    role: i % 2 === 0 ? 'assistant' : 'user',
    content: `第${i + 1}句`,
    timestamp: i + 1,
  }));
}

function makeFact(patch: Partial<SessionFact>): SessionFact {
  return {
    id: 'fact-1',
    kind: 'item',
    subject: '青雀',
    aliases: ['铜牌'],
    statement: '刻有青雀纹的铜牌。',
    status: 'active',
    firstMsgIndex: 0,
    lastMsgIndex: 2,
    origin: 'guard',
    updatedAt: 10,
    ...patch,
  };
}

function makeSummary(patch: Partial<SessionSummary>): SessionSummary {
  return {
    id: 'sum-1',
    sessionId: 's1',
    fromIndex: 0,
    toIndex: 2,
    messageCount: 3,
    content: '摘要正文',
    createdAt: 5,
    source: 'auto',
    shareable: true,
    ...patch,
  };
}

function makeState(worldbooks: Worldbook[] = []): PersistedState {
  const character: Character = {
    id: 'c1',
    name: '林晚',
    avatar: '🌙',
    tagline: '',
    personality: '',
    scenario: '',
    speakingStyle: '',
    firstMessage: '你好',
    exampleDialogue: '',
    createdAt: 1,
  };
  const persona: UserPersona = { id: 'p1', name: '旅人', avatar: '🧑', description: '' };
  return {
    characters: [character],
    worldbooks,
    personas: [persona],
    sessions: [
      {
        id: 's1',
        title: '初遇',
        characterId: 'c1',
        personaId: 'p1',
        createdAt: 1,
        updatedAt: 10,
        messages: makeMessages(6),
      },
    ],
    summaries: [],
    activeSessionId: 's1',
    apiConfig: {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
      temperature: 0.7,
      maxTokens: 1000,
      contextWindow: 20,
      systemDirective: '',
    },
    mediaConfig: {
      image: {
        baseUrl: '', apiKey: '', model: '', size: '1024x1024', stylePrompt: '', autoPrompt: true,
      },
      voice: {
        ttsBaseUrl: '', ttsApiKey: '', ttsModel: '', ttsVoice: 'alloy', ttsSpeed: 1,
        autoRead: false, autoInferVoice: true, sttBaseUrl: '', sttApiKey: '', sttModel: '',
      },
    },
    balance: null,
    textRules: [],
  };
}

test('normalizePersistedState: 清洗脏 memoryFacts / 非法水位线，摘要透传 kind', () => {
  const dirtyFact = {
    id: 'fact-x',
    subject: '  灰鲸号 ',
    kind: 'bogus',
    status: 'bogus',
    origin: 'bogus',
    aliases: ['货舱', '货舱', ''],
    statement: 'x'.repeat(200),
    firstMsgIndex: 'bad',
    lastMsgIndex: Number.NaN,
  };
  const state = normalizePersistedState({
    characters: [{ id: 'c1' }],
    sessions: [{
      id: 's1', characterId: 'c1', personaId: 'p1', createdAt: 1, updatedAt: 1,
      messages: makeMessages(4), memoryFacts: [dirtyFact], memoryWatermark: -3,
    }],
    summaries: [
      makeSummary({ id: 'sum-a', toIndex: 2, kind: 'episode', visibleToCharacterIds: ['', 'a', 'a'], keywords: ['x', 'x', 'y'] }),
      makeSummary({ id: 'sum-b', toIndex: 4 }),
    ] as SessionSummary[],
    apiConfig: { autoFactGuard: 'yes' },
  } as unknown as Partial<PersistedState>);

  const session = state.sessions.find((s) => s.id === 's1')!;
  assert.equal(session.memoryFacts?.length, 1);
  const fact = session.memoryFacts![0];
  assert.equal(fact.subject, '灰鲸号');
  assert.equal(fact.kind, 'clue');
  assert.deepEqual(fact.aliases, ['货舱']);
  assert.equal([...fact.statement!].length, 120);
  assert.equal('memoryWatermark' in session, false, '负数水位线应被彻底清除');
  assert.equal(state.apiConfig.autoFactGuard, undefined);

  const episode = state.summaries.find((s) => s.id === 'sum-a')!;
  assert.equal(episode.kind, 'episode');
  assert.deepEqual(episode.visibleToCharacterIds, ['a']);
  assert.deepEqual(episode.keywords, ['x', 'y']);
  const legacy = state.summaries.find((s) => s.id === 'sum-b')!;
  assert.equal('kind' in legacy, false, '旧摘要不带 kind 时不应凭空补字段');
});

test('normalizePersistedState: 旧存档零迁移（无 facts / 无水位线时不新增键）', () => {
  const state = normalizePersistedState({
    characters: [{ id: 'c1' }],
    sessions: [{ id: 's1', characterId: 'c1', personaId: 'p1', createdAt: 1, updatedAt: 1, messages: makeMessages(2) }],
  } as unknown as Partial<PersistedState>);
  const session = state.sessions.find((s) => s.id === 's1')!;
  assert.equal('memoryFacts' in session, false);
  assert.equal('memoryWatermark' in session, false);
  // 合法水位线仍保留（含上界 == 消息数）
  const ok = normalizePersistedState({
    characters: [{ id: 'c1' }],
    sessions: [{ id: 's1', characterId: 'c1', personaId: 'p1', createdAt: 1, updatedAt: 1, messages: makeMessages(2), memoryWatermark: 2 }],
  } as unknown as Partial<PersistedState>);
  assert.equal(ok.sessions.find((s) => s.id === 's1')!.memoryWatermark, 2);
});

test('updateSessionFactsInState: 更新账本与水位线，清空时删键', () => {
  let state = makeState();
  state = updateSessionFactsInState(
    state,
    's1',
    (facts) => [...facts, makeFact({ id: 'fact-2', subject: '灰鲸号', statement: '搁浅的货船。', firstMsgIndex: 3 })],
    4
  );
  let session = state.sessions[0];
  assert.deepEqual(session.memoryFacts!.map((f) => f.subject), ['灰鲸号']);
  assert.equal(session.memoryWatermark, 4);

  // 清空账本 → 删掉 memoryFacts；非法水位线不写
  state = updateSessionFactsInState(state, 's1', () => [], -1);
  session = state.sessions[0];
  assert.equal('memoryFacts' in session, false);
  assert.equal(session.memoryWatermark, 4, '非法水位线不得覆盖既有值');
  // 不存在的会话原样返回
  assert.equal(updateSessionFactsInState(state, 'nope', () => []), state);
});

test('updateSessionFactsInState: 超 160 上限时收敛账本，保 pinned 与早期 active 关键事实', () => {
  const state = makeState();
  // 201 条：1 条 pinned（superseded）+ 40 条早期 active 关键事实 + 160 条后期 resolved
  const injected: SessionFact[] = [
    makeFact({
      id: 'fact-pin',
      subject: '序章锚点',
      status: 'superseded',
      pinned: true,
      updatedAt: 1,
    }),
    ...Array.from({ length: 40 }, (_, i) =>
      makeFact({
        id: `fact-early-${i}`,
        subject: `早期关键${i}`,
        aliases: [],
        status: 'active',
        updatedAt: 2 + i,
      })
    ),
    ...Array.from({ length: MAX_SESSION_FACTS }, (_, i) =>
      makeFact({
        id: `fact-late-${i}`,
        subject: `后期线索${i}`,
        aliases: [],
        status: 'resolved',
        updatedAt: 100 + i,
      })
    ),
  ];
  const next = updateSessionFactsInState(state, 's1', () => injected);
  const kept = next.sessions[0].memoryFacts!;

  assert.equal(kept.length, MAX_SESSION_FACTS, '超出上限应收敛到 MAX_SESSION_FACTS');
  assert.ok(kept.some((f) => f.subject === '序章锚点'), 'pinned 绝不淘汰');
  assert.ok(
    injected
      .filter((f) => f.status === 'active')
      .every((f) => kept.some((k) => k.id === f.id)),
    '40 条早期 active 关键事实全部留存（active 优先于 resolved）'
  );
  const keptResolved = kept.filter((f) => f.status === 'resolved').length;
  assert.equal(keptResolved, MAX_SESSION_FACTS - 41, '名额不足时先挤掉 resolved');
});

test('promoteFactToWorldbookInState: 写入绑定世界书并幂等防重', () => {
  const worldbook: Worldbook = {
    id: 'wb1', name: '世界观', description: '', globalLore: '', entries: [],
  };
  let state = makeState([worldbook]);
  state.sessions[0].worldbookId = 'wb1';
  state.sessions[0].memoryFacts = [makeFact({})];

  const first = promoteFactToWorldbookInState(state, 's1', 'fact-1');
  assert.ok(first.entryId);
  assert.equal(first.state.worldbooks[0].entries.length, 1);
  const entry = first.state.worldbooks[0].entries[0];
  assert.equal(entry.id, first.entryId);
  assert.ok(entry.content.includes('刻有青雀纹的铜牌'));
  assert.equal(first.state.sessions[0].memoryFacts![0].promotedEntryId, entry.id);

  // 二次晋升：条目仍在 → 直接返回原 id，不再新增
  const second = promoteFactToWorldbookInState(first.state, 's1', 'fact-1');
  assert.equal(second.entryId, entry.id);
  assert.equal(second.state.worldbooks[0].entries.length, 1);
  assert.deepEqual(second.state.sessions[0].memoryFacts, first.state.sessions[0].memoryFacts);
});

test('promoteFactToWorldbookInState: 未绑定世界书时新建「剧情设定」并绑定', () => {
  let state = makeState([]);
  state.sessions[0].memoryFacts = [makeFact({})];
  const res = promoteFactToWorldbookInState(state, 's1', 'fact-1');
  assert.ok(res.entryId);
  const book = res.state.worldbooks.find((w) => w.name === '剧情设定');
  assert.ok(book, '应新建「剧情设定」世界书');
  assert.equal(book.entries.length, 1);
  assert.equal(res.state.sessions[0].worldbookId, book.id);
  assert.equal(res.state.sessions[0].memoryFacts![0].promotedEntryId, book.entries[0].id);
});

test('branchSessionInState: facts 精准切割、水位线收敛、episode 摘要继承', () => {
  let state = makeState();
  state.sessions[0].memoryFacts = [
    makeFact({ id: 'fact-a', subject: '青雀', firstMsgIndex: 1, lastMsgIndex: 5 }),
    makeFact({ id: 'fact-b', subject: '灰鲸号', firstMsgIndex: 4, lastMsgIndex: 5 }),
  ];
  state.sessions[0].memoryWatermark = 5;
  state.sessions[0].factScanCursor = 6;
  state.summaries = [
    makeSummary({ id: 'sum-ep', toIndex: 3, kind: 'episode' }),
    makeSummary({ id: 'sum-old', toIndex: 2, kind: 'legacy' }),
    makeSummary({ id: 'sum-future', toIndex: 4, kind: 'legacy' }),
  ];

  const res = branchSessionInState(state, 's1', 'm3'); // 断点 idx=2
  assert.ok(res.result);
  const branch = res.result;
  assert.equal(branch.messages.length, 3);
  assert.deepEqual(branch.memoryFacts!.map((f) => f.id), ['fact-a'], '只带走断点前发生的事实');
  assert.equal(branch.memoryFacts![0].lastMsgIndex, 2, 'lastMsgIndex 收敛到断点');
  assert.equal(branch.memoryWatermark, 3, '水位线 clamp 到 cutIndex+1');
  assert.equal(branch.factScanCursor, 3, '事实游标同样 clamp 到 cutIndex+1');

  const branchSums = res.state.summaries.filter((s) => s.sessionId === branch.id);
  assert.deepEqual(branchSums.map((s) => s.kind).sort(), ['episode', 'legacy']);
  assert.ok(branchSums.every((s) => s.toIndex <= 3));
  assert.ok(res.state.summaries.some((s) => s.id === 'sum-ep'), '源存档摘要不受影响');
  assert.ok(!branchSums.some((s) => s.id === 'sum-future'), '断点后的摘要不得泄漏进分支');
  assert.ok(!res.state.sessions.some((s) => s.id !== branch.id && s.parentSessionId === 's1' && s.memoryFacts?.some((f) => f.id === 'fact-b')));
});

test('mergePersistedState: 双方都有 memoryFacts 时合并而非丢弃', () => {
  const cur = makeState();
  cur.sessions[0].messages = makeMessages(2);
  cur.sessions[0].updatedAt = 10;
  cur.sessions[0].memoryFacts = [makeFact({ id: 'fact-cur', subject: '青雀', updatedAt: 5 })];
  const inc = makeState();
  inc.sessions[0].messages = [makeMessages(3)[0], { id: 'm9', role: 'user', content: '另一条', timestamp: 9 }];
  inc.sessions[0].updatedAt = 20;
  inc.sessions[0].memoryFacts = [makeFact({ id: 'fact-inc', subject: '灰鲸号', updatedAt: 8 })];

  const merged = mergePersistedState(cur, inc, { mode: 'merge' });
  const kept = merged.sessions.find((s) => s.id === 's1')!;
  assert.deepEqual(kept.memoryFacts!.map((f) => f.subject).sort(), ['灰鲸号', '青雀']);
  const copy = merged.sessions.find((s) => s.title.includes('同步副本'))!;
  assert.deepEqual(copy.memoryFacts!.map((f) => f.subject).sort(), ['灰鲸号', '青雀']);

  // 同进度分支：较新端胜出但事实仍合并
  const inc2 = makeState();
  inc2.sessions[0].messages = makeMessages(2);
  inc2.sessions[0].updatedAt = 30;
  inc2.sessions[0].memoryFacts = [makeFact({ id: 'fact-inc2', subject: '铁锚客栈', updatedAt: 9 })];
  const merged2 = mergePersistedState(cur, inc2, { mode: 'merge' });
  assert.deepEqual(
    merged2.sessions.find((s) => s.id === 's1')!.memoryFacts!.map((f) => f.subject).sort(),
    ['铁锚客栈', '青雀']
  );
});

test('normalizePersistedState: 0.6.3 老存档一次性回填（guard 推高水位时回退到最大摘要 toIndex）', () => {
  const msgs = makeMessages(30);
  const oldSave = {
    characters: [{ id: 'c1' }],
    sessions: [{
      id: 's1', characterId: 'c1', personaId: 'p1', createdAt: 1, updatedAt: 1,
      messages: msgs,
      memoryFacts: [makeFact({ id: 'f1', subject: '灰鲸号', origin: 'guard', firstMsgIndex: 20, lastMsgIndex: 20 })],
      memoryWatermark: 28,
    }],
    summaries: [
      makeSummary({ id: 'sum-1', sessionId: 's1', fromIndex: 1, toIndex: 17, kind: 'episode' }),
    ],
  } as unknown as Partial<PersistedState>;

  const migrated = normalizePersistedState(oldSave);
  const s1 = migrated.sessions.find((s) => s.id === 's1')!;
  assert.equal(s1.factScanCursor, 28, '原水位应迁给 factScanCursor');
  assert.equal(s1.memoryWatermark, 17, '幕志封存水位应回退到最大摘要 toIndex(17)');

  // 幂等性：再次归一化（已有 factScanCursor）时不再回退 memoryWatermark
  const later = normalizePersistedState({
    ...migrated,
    sessions: [{ ...s1, memoryWatermark: 25 }],
  });
  assert.equal(later.sessions.find((s) => s.id === 's1')!.memoryWatermark, 25, '已迁移存档不再重复回退');

  // 无摘要时回退到 0（清除 memoryWatermark）
  const noSummaryOld = normalizePersistedState({
    characters: [{ id: 'c1' }],
    sessions: [{
      id: 's1', characterId: 'c1', personaId: 'p1', createdAt: 1, updatedAt: 1,
      messages: msgs,
      memoryFacts: [makeFact({ id: 'f1', subject: '灰鲸号', origin: 'guard' })],
      memoryWatermark: 16,
    }],
    summaries: [],
  } as unknown as Partial<PersistedState>);
  const sNoSum = noSummaryOld.sessions.find((s) => s.id === 's1')!;
  assert.equal(sNoSum.factScanCursor, 16);
  assert.equal('memoryWatermark' in sNoSum, false, '无摘要时回退并清除 memoryWatermark');
});

test('updateSessionFactsInState: factScanCursor 与 memoryWatermark 互不覆盖', () => {
  let state = makeState();
  state = updateSessionFactsInState(state, 's1', (f) => f, 2);
  state = updateSessionFactsInState(state, 's1', (f) => f, undefined, 5);
  assert.equal(state.sessions[0].memoryWatermark, 2);
  assert.equal(state.sessions[0].factScanCursor, 5);
});
