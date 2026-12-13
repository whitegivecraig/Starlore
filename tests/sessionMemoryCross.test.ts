import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHRONICLE_CHAR_LIMIT,
  extractSharedSummaryExcerpt,
  foldOlderSummaries,
  inspectWorldMemory,
  worldMemoryText,
} from '../src/utils/sessionMemory.ts';
import { branchSessionInState } from '../src/store/domains/sessionActions.ts';
import type {
  ChatMessage,
  ChatSession,
  SessionSummary,
  Worldbook,
  WorldLedger,
} from '../src/types/index.ts';

// ── 夹具 ─────────────────────────────────────────────────────────────────────

function makeSummary(
  id: string,
  sessionId: string,
  toIndex: number,
  content: string,
  extra: Partial<SessionSummary> = {}
): SessionSummary {
  return {
    id,
    sessionId,
    fromIndex: 0,
    toIndex,
    messageCount: toIndex,
    content,
    createdAt: toIndex,
    source: 'auto',
    shareable: true,
    ...extra,
  };
}

function makeWorldbook(extra: Partial<Worldbook> = {}): Worldbook {
  return {
    id: 'wb-cross',
    name: '星落世界',
    description: '',
    globalLore: '',
    entries: [],
    shareMemory: true,
    ...extra,
  };
}

function makeSession(extra: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'sess-x',
    title: '测试存档',
    characterId: 'hero',
    personaId: 'me',
    worldbookId: 'wb-cross',
    messages: [],
    updatedAt: 1,
    ...extra,
  };
}

function makeMessage(id: string): ChatMessage {
  return { id, role: 'assistant', content: id, timestamp: 1 };
}

/** 四段都塞满重复短句的摘要：摘录会被裁到预算上限附近 */
function fatSummary(sessionId: string, id: string): SessionSummary {
  const body = '北境航道解冻。'.repeat(200);
  return makeSummary(
    id,
    sessionId,
    100,
    [
      `【角色与人设锚点】\n${body}`,
      `【关系现状】\n${body}`,
      `【关键事件】\n${body}`,
      `【未解决悬念】\n${body}`,
      `【世界变化】\n${body}`,
    ].join('\n')
  );
}

// ── 折叠摘要：shareable 取交集 + 保留最新关系/悬念 ───────────────────────────

test('折叠摘要: shareable 取交集，任一旧摘要不可共享则归档也不可共享', () => {
  const build = (shareableFlags: boolean[]) =>
    shareableFlags.map((flag, i) =>
      makeSummary(`sum-${i}`, 'sess-fold', i + 1, `【关键事件】\n第${i}轮的事件。`, {
        shareable: flag,
      })
    );

  const allOpen = foldOlderSummaries(build([true, true, true, true, true]), 'sess-fold');
  assert.equal(allOpen.archive?.shareable, true);

  const oneClosed = foldOlderSummaries(build([true, false, true, true, true]), 'sess-fold');
  assert.equal(oneClosed.archive?.shareable, false);

  // 关闭的那份落在最近保留区（最后两条）时不参与折叠，归档仍可共享
  const closedInKeep = foldOlderSummaries(build([true, true, true, false, false]), 'sess-fold');
  assert.equal(closedInKeep.archive?.shareable, true);
});

test('折叠摘要: 归档正文保留最新一份的关系现状与未解决悬念', () => {
  const latest = makeSummary(
    'sum-latest',
    'sess-fold',
    3,
    [
      '【角色与人设锚点】\n阿岚冷静克制。',
      '【关系现状】\n阿岚与沈墨已互许，这条线不再回头。',
      '【关键事件】\n两人在旧港顶住寒潮。',
      '【未解决悬念】\n霜月之约尚未兑现。',
      '【世界变化】\n北境航道解冻。',
    ].join('\n')
  );
  const summaries = [
    makeSummary('sum-0', 'sess-fold', 1, '【关键事件】\n早期事件甲。'),
    makeSummary('sum-1', 'sess-fold', 2, '【关键事件】\n早期事件乙。'),
    latest,
    makeSummary('sum-3', 'sess-fold', 4, '【关键事件】\n近期事件丙。'),
    makeSummary('sum-4', 'sess-fold', 5, '【关键事件】\n近期事件丁。'),
  ];

  const { archive } = foldOlderSummaries(summaries, 'sess-fold');
  assert.ok(archive);
  assert.match(archive.content, /【关系现状】/);
  assert.match(archive.content, /阿岚与沈墨已互许/);
  assert.match(archive.content, /【未解决悬念】/);
  assert.match(archive.content, /霜月之约尚未兑现/);
});

// ── 跨存档摘录：比例配额 + 保留关系现状 + 不劈半句 ───────────────────────────

test('跨存档摘录: 保留【关系现状】、覆盖靠后段落、按句尾裁剪且不超预算', () => {
  const content = [
    '【角色与人设锚点】\n林雾冷静。',
    `【关系现状】\n${'与沈墨从试探走向彼此托付，这是后续所有取舍的前提。'.repeat(40)}`,
    `【关键事件】\n${'两人在旧港顶住了第一波寒潮。'.repeat(12)}`,
    `【世界变化】\n${'北境航道解冻，商船重新通行。'.repeat(12)}`,
    `【未解决悬念】\n${'第三枚钥匙仍下落不明。'.repeat(30)}`,
  ].join('\n');

  const excerpt = extractSharedSummaryExcerpt(content, 900);
  assert.ok(excerpt.includes('【关系现状】'), '关系现状必须保留');
  assert.ok(excerpt.includes('与沈墨从试探走向彼此托付'));
  assert.ok(excerpt.includes('【关键事件】'));
  assert.ok(excerpt.includes('【世界变化】'));
  assert.ok(excerpt.includes('【未解决悬念】'), '靠后的悬念段不能被硬切掉');
  assert.ok(excerpt.length <= 900, `摘录应不超预算，实际 ${excerpt.length}`);
  // 截断只发生在句尾/换行之后
  assert.ok(excerpt.endsWith('…'));
  assert.equal(excerpt.charAt(excerpt.length - 2), '。');
});

test('跨存档摘录: 没有标准五段标题时退化为整体裁剪', () => {
  const content = '这是一段手写的旧记忆。'.repeat(200);
  const excerpt = extractSharedSummaryExcerpt(content, 200);
  assert.ok(excerpt.length <= 200);
  assert.ok(excerpt.startsWith('这是一段手写的旧记忆。'));
});

// ── 时间闸：未来硬屏蔽、无锚点软化 ──────────────────────────────────────────

test('跨存档共享: 未来时间线硬屏蔽并记录 future_timeline，过去线软标注', () => {
  const worldbook = makeWorldbook();
  const current = makeSession({
    id: 'cur',
    title: '当前存档',
    characterId: 'hero',
    castIds: ['npc-a'],
    timelineOrder: 10,
    updatedAt: 500,
  });
  const future = makeSession({
    id: 'fut',
    title: '未来存档',
    characterId: 'hero',
    timelineOrder: 20,
    updatedAt: 999,
  });
  const past = makeSession({
    id: 'pst',
    title: '过去存档',
    characterId: 'hero',
    timelineOrder: 5,
    updatedAt: 100,
  });
  const summaries = [
    makeSummary('sum-fut', 'fut', 50, '【关键事件】\n未来才发生的事。'),
    makeSummary('sum-pst', 'pst', 50, '【关键事件】\n过去已经发生的事。'),
  ];

  const result = inspectWorldMemory({
    worldbook,
    sessions: [current, future, past],
    summaries,
    currentSessionId: 'cur',
    characters: [],
  });

  assert.deepEqual(
    result.injected.map((item) => item.sessionId),
    ['pst']
  );
  assert.equal(result.injected[0].relation, 'past');
  assert.ok(result.skipped.some((s) => s.sessionId === 'fut' && s.reason === 'future_timeline'));
  assert.ok(result.text.includes('早于当前时间线的往事'));
  assert.ok(!result.text.includes('未来存档'));
  // worldMemoryText 只是同一份结构化结果的文本封装，保持签名兼容
  assert.equal(
    worldMemoryText({
      worldbook,
      sessions: [current, future, past],
      summaries,
      currentSessionId: 'cur',
      characters: [],
    }),
    result.text
  );
});

test('跨存档共享: 无时间锚点按「平行线」软化标注并带上时代', () => {
  const worldbook = makeWorldbook();
  const current = makeSession({ id: 'cur', timelineOrder: undefined });
  const other = makeSession({
    id: 'oth',
    title: '另一条线',
    timelineEra: '霜月纪元',
    updatedAt: 2,
  });
  const summaries = [makeSummary('sum-oth', 'oth', 10, '【关键事件】\n另一条线的事件。')];

  const result = inspectWorldMemory({
    worldbook,
    sessions: [current, other],
    summaries,
    currentSessionId: 'cur',
    characters: [],
  });

  assert.deepEqual(
    result.injected.map((item) => item.sessionId),
    ['oth']
  );
  assert.equal(result.injected[0].relation, 'unknown');
  assert.ok(result.text.includes('另一存档的参考背景'));
  assert.ok(result.text.includes('平行线'));
  assert.ok(result.text.includes('（霜月纪元）'));
});

// ── 候选排序：共同角色优先于更新的无关存档 ──────────────────────────────────

test('跨存档共享: 共同角色多的候选优先于更新时间更新的无关存档', () => {
  const worldbook = makeWorldbook();
  const current = makeSession({
    id: 'cur',
    characterId: 'hero',
    castIds: ['npc-a', 'npc-b'],
    timelineOrder: 10,
    updatedAt: 1,
  });
  const related = makeSession({
    id: 'related',
    title: '有共同配角的老档',
    characterId: 'hero-x',
    castIds: ['npc-a'],
    timelineOrder: 9,
    updatedAt: 100,
  });
  const stranger = makeSession({
    id: 'stranger',
    title: '刚更新的无关新档',
    characterId: 'stranger',
    castIds: [],
    timelineOrder: 9,
    updatedAt: 999,
  });
  const summaries = [
    makeSummary('sum-related', 'related', 20, '【关键事件】\n共同线的旧事。'),
    makeSummary('sum-stranger', 'stranger', 20, '【关键事件】\n无关的新事。'),
  ];

  const result = inspectWorldMemory({
    worldbook,
    sessions: [current, stranger, related],
    summaries,
    currentSessionId: 'cur',
    characters: [],
  });

  assert.deepEqual(
    result.injected.map((item) => item.sessionId),
    ['related', 'stranger']
  );
});

// ── chronicle 限长 ──────────────────────────────────────────────────────────

test('跨存档共享: 手写 chronicle 超长时裁剪并标记 truncated', () => {
  const longChronicle = '霜月三年的盟约。'.repeat(400);
  assert.ok(longChronicle.length > CHRONICLE_CHAR_LIMIT);
  const worldbook = makeWorldbook({ chronicle: longChronicle, shareMemory: false });

  const result = inspectWorldMemory({
    worldbook,
    sessions: [makeSession({ id: 'cur' })],
    summaries: [],
    currentSessionId: 'cur',
    characters: [],
  });

  assert.equal(result.chronicleTruncated, true);
  assert.ok(result.chronicleText.length <= CHRONICLE_CHAR_LIMIT);
  assert.ok(result.text.startsWith('【世界观共享记忆｜星落世界】'));

  const short = inspectWorldMemory({
    worldbook: makeWorldbook({ chronicle: '简短的盟约。', shareMemory: false }),
    sessions: [makeSession({ id: 'cur' })],
    summaries: [],
    currentSessionId: 'cur',
    characters: [],
  });
  assert.equal(short.chronicleTruncated, false);
  assert.equal(short.chronicleText, '简短的盟约。');
});

// ── 预算与条数保护：先算账再注入 ─────────────────────────────────────────────

test('跨存档共享: 超出总预算的候选被跳过并记录 over_budget', () => {
  const worldbook = makeWorldbook();
  const current = makeSession({ id: 'cur', timelineOrder: 10, updatedAt: 1 });
  const sessions = [1, 2, 3, 4].map((n) =>
    makeSession({
      id: `fat-${n}`,
      title: `大存档${n}`,
      timelineOrder: 9,
      updatedAt: n,
    })
  );
  const summaries = sessions.map((s, i) => fatSummary(s.id, `sum-fat-${i}`));

  const result = inspectWorldMemory({
    worldbook,
    sessions: [current, ...sessions],
    summaries,
    currentSessionId: 'cur',
    characters: [],
  });

  assert.ok(result.injected.length < sessions.length, '超预算时必须有人被跳过');
  assert.ok(result.skipped.some((s) => s.reason === 'over_budget'));
  // 注入部分自身不得超过预算
  const used = result.injected.reduce((sum, item) => sum + item.excerpt.length, 0);
  assert.ok(used <= 2600, `注入总量 ${used} 不应超预算`);
});

test('跨存档共享: 超过 4 个候选时记录 over_session_limit', () => {
  const worldbook = makeWorldbook();
  const current = makeSession({ id: 'cur', updatedAt: 0 });
  const sessions = [1, 2, 3, 4, 5].map((n) =>
    makeSession({ id: `many-${n}`, title: `候选${n}`, updatedAt: n })
  );
  const summaries = sessions.map((s, i) =>
    makeSummary(`sum-many-${i}`, s.id, 10, '【关键事件】\n小事一件。')
  );

  const result = inspectWorldMemory({
    worldbook,
    sessions: [current, ...sessions],
    summaries,
    currentSessionId: 'cur',
    characters: [],
  });

  assert.equal(result.injected.length, 4);
  assert.ok(result.skipped.some((s) => s.reason === 'over_session_limit'));
});

test('跨存档共享: 不可共享的摘要与关闭共享的世界书分别记录原因', () => {
  const worldbook = makeWorldbook();
  const current = makeSession({ id: 'cur', updatedAt: 0 });
  const locked = makeSession({ id: 'locked', updatedAt: 2 });
  const open = makeSession({ id: 'open', updatedAt: 1 });
  const summaries = [
    makeSummary('sum-locked', 'locked', 10, '【关键事件】\n私密往事。', { shareable: false }),
    makeSummary('sum-open', 'open', 10, '【关键事件】\n公开往事。'),
  ];

  const result = inspectWorldMemory({
    worldbook,
    sessions: [current, locked, open],
    summaries,
    currentSessionId: 'cur',
    characters: [],
  });
  assert.deepEqual(
    result.injected.map((item) => item.sessionId),
    ['open']
  );
  assert.ok(result.skipped.some((s) => s.sessionId === 'locked' && s.reason === 'not_shareable'));

  const off = inspectWorldMemory({
    worldbook: makeWorldbook({ shareMemory: false }),
    sessions: [current, open],
    summaries,
    currentSessionId: 'cur',
    characters: [],
  });
  assert.equal(off.injected.length, 0);
  assert.ok(off.skipped.some((s) => s.reason === 'share_memory_off'));
});

// ── 分支隔离：未来 worldState 不带入历史中间分叉 ────────────────────────────

function makeBranchState(): {
  state: Parameters<typeof branchSessionInState>[0];
  session: ChatSession;
} {
  const messages = Array.from({ length: 10 }, (_, i) => makeMessage(`msg-${i}`));
  const worldState: WorldLedger = {
    timeLabel: '第100轮',
    presentCharacterIds: ['hero'],
    flags: { round: 100 },
    inventory: { hero: ['断剑'] },
  };
  const session = makeSession({
    id: 'parent',
    title: '长篇',
    messages,
    worldState,
  });
  return {
    // 分支动作只读取 sessions / summaries，其余字段用不到
    state: { sessions: [session], summaries: [], activeSessionId: 'parent' } as never,
    session,
  };
}

test('分支: 从历史中间回溯分叉时清空未来 worldState', () => {
  const { state, session } = makeBranchState();

  const result = branchSessionInState(state, 'parent', 'msg-4');
  assert.ok(result.result);
  assert.equal(result.result.worldState, undefined);
  // 父存档的未来状态不受影响
  assert.deepEqual(session.worldState?.flags, { round: 100 });

  // 新分支的消息确实只到分叉点
  assert.equal(result.result.messages.length, 5);
});

test('分支: 从末尾分叉时深拷贝 worldState，父子不共享引用', () => {
  const { state, session } = makeBranchState();

  const result = branchSessionInState(state, 'parent', 'msg-9');
  assert.ok(result.result);
  assert.notEqual(result.result.worldState, session.worldState);
  assert.deepEqual(result.result.worldState, session.worldState);

  // 子存档修改自己的账本不得串到父存档
  result.result.worldState?.presentCharacterIds?.push('npc-x');
  result.result.worldState?.inventory?.hero.push('药水');
  assert.deepEqual(session.worldState?.presentCharacterIds, ['hero']);
  assert.deepEqual(session.worldState?.inventory?.hero, ['断剑']);
});
