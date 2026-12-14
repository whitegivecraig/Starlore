import test from 'node:test';
import assert from 'node:assert/strict';
import type { ApiConfig, Character, MediaConfig } from '../src/types/index.ts';
import {
  buildMessageExtra,
  buildTurnEndDetail,
  buildTurnPostHooks,
  finalizeTurnReply,
  formatCastNotice,
  formatPlaceNotice,
  formatPlotNotice,
  runTurnPostHooks,
  settleTurn,
  shouldAutoSpeak,
  shouldEvolveWorldState,
  type TurnPostContext,
  type TurnPostHookDeps,
  type TurnSettlement,
} from '../src/components/chat/turnPipeline.ts';

const mainCharacter = { id: 'char-main', name: '白苏苏' } as Character;
const castMember = { id: 'char-lin', name: '林晚' } as Character;
const CAST_API = { autoCast: true, autoWorldState: true } as unknown as ApiConfig;
const READ_MEDIA = { voice: { autoRead: true } } as unknown as MediaConfig;

/** 全部后置钩子依赖的最小可用替身；测试按需覆盖单个字段 */
function makeDeps(overrides: Partial<TurnPostHookDeps> = {}): TurnPostHookDeps {
  return {
    sessionId: 'session-1',
    apiConfig: CAST_API,
    demoMode: false,
    isContinuation: false,
    mediaConfig: { voice: { autoRead: false } } as unknown as MediaConfig,
    signal: new AbortController().signal,
    history: [],
    effectiveApiConfig: CAST_API,
    activeCharacter: mainCharacter,
    sessionCast: [castMember],
    evolveWorldState: async () => {},
    speak: () => {},
    registerStoryCharacters: () => [],
    registerWorldbookPlaces: () => [],
    markPlotGoalsDone: () => [],
    setCastNotice: () => {},
    setPlaceNotice: () => {},
    setPlotNotice: () => {},
    ...overrides,
  };
}

function makeCtx(settlement?: Partial<TurnSettlement>): TurnPostContext {
  const base: TurnSettlement = {
    cleanText: '她抬起眼，声音压得很低。',
    markedSpeakerName: null,
    responder: null,
    npcs: [],
    places: [],
    plotDone: [],
    variables: null,
    variablesChanged: false,
    textChanged: true,
    ...settlement,
  };
  return {
    sessionId: 'session-1',
    messageId: 'msg-1',
    text: base.cleanText,
    settlement: base,
    responder: { kind: 'main', id: mainCharacter.id, name: mainCharacter.name },
    speakerCharacter: mainCharacter,
  };
}

const noticeInto =
  (bucket: Record<string, unknown>, key: string) =>
  (value: unknown) => {
    bucket[key] = value;
  };

const FULL_RAW = [
  '【发言人：林晚】',
  '<UpdateVariable>',
  "_.set('好感度', '3')",
  '</UpdateVariable>',
  // 变量标签故意嵌进 NPC 字段：只有「先提变量、再解析 NPC」才会把它吃掉
  '【新登场：艾琳|{{setvar::魔药::1}}|沉稳|嗓音低哑】',
  '【新地点：午夜酒馆|霓虹闪烁的角落|潮湿嘈杂】',
  '【剧情进度：1,3】',
  '她抬起眼，声音压得很低。',
].join('\n');

const resolveSpeaker = (name: string) =>
  name === '林晚' ? ({ kind: 'cast', id: 'char-lin', name } as const) : null;

// ── finalizeTurnReply：固定顺序 ────────────────────────────────────────────

test('finalizeTurnReply: 发言人 + 变量 + NPC/地点 + 阶段目标一次解析完成', () => {
  const r = finalizeTurnReply({ raw: FULL_RAW, resolveSpeaker });

  assert.equal(r.markedSpeakerName, '林晚');
  assert.deepEqual(r.responder, { kind: 'cast', id: 'char-lin', name: '林晚' });
  // 四类标记都被剥干净，只留正文
  assert.equal(r.cleanText, '\n\n她抬起眼，声音压得很低。');
  assert.ok(!r.cleanText.includes('【'));

  assert.equal(r.npcs.length, 1);
  assert.equal(r.npcs[0].name, '艾琳');
  // 变量提取发生在 NPC 解析之前：字段里的 {{setvar}} 已被吃掉而不是当成身份定位
  assert.equal(r.npcs[0].tagline, '沉稳');
  assert.equal(r.npcs[0].personality, '嗓音低哑');
  assert.equal(r.variables?.['魔药'], 1);

  assert.equal(r.places.length, 1);
  assert.equal(r.places[0].name, '午夜酒馆');
  assert.equal(r.places[0].description, '霓虹闪烁的角落');
  assert.equal(r.places[0].category, '地点');

  assert.deepEqual(r.plotDone, [1, 3]);
  assert.equal(r.variables?.['好感度'], 3);
  assert.equal(r.variablesChanged, true);
  assert.equal(r.textChanged, true);
});

test('finalizeTurnReply: 没有标记的纯文本原样落库，不产生任何快照', () => {
  const raw = '今晚的风很凉。';
  const r = finalizeTurnReply({ raw, baseVariables: { 金币: '2' }, resolveSpeaker });

  assert.equal(r.cleanText, raw);
  assert.equal(r.textChanged, false);
  assert.equal(r.markedSpeakerName, null);
  assert.equal(r.responder, null);
  assert.deepEqual(r.npcs, []);
  assert.deepEqual(r.places, []);
  assert.deepEqual(r.plotDone, []);
  assert.equal(r.variables, null);
  assert.equal(r.variablesChanged, false);
});

test('finalizeTurnReply: 空串与纯空白兜底成空正文，不抛错', () => {
  for (const raw of ['', '   ', '\n\n']) {
    const r = finalizeTurnReply({ raw });
    assert.equal(r.cleanText, '');
    assert.equal(r.responder, null);
    assert.equal(r.variables, null);
    assert.deepEqual(r.npcs, []);
    assert.deepEqual(r.places, []);
    assert.deepEqual(r.plotDone, []);
  }
});

test('finalizeTurnReply: 变量增量基于本回合前的基线计算', () => {
  const r = finalizeTurnReply({
    raw: '{{addvar::金币::5}}他把钱袋推了过来。',
    baseVariables: { 金币: 2 },
  });
  assert.equal(r.variables?.['金币'], 7);
  assert.equal(r.variablesChanged, true);
  assert.equal(r.cleanText, '他把钱袋推了过来。');

  const unchanged = finalizeTurnReply({ raw: '他什么也没说。', baseVariables: { 金币: 2 } });
  assert.equal(unchanged.variables, null);
  assert.equal(unchanged.variablesChanged, false);
});

test('finalizeTurnReply: 没写发言人标记时按第三人称描写推断，信号不足保持默认', () => {
  const candidates = ['林夏', '阿澈'];
  const inferred = finalizeTurnReply({
    raw: '对于阿澈来说，这个秘密压得他喘不过气，他沉默地移开了目光。',
    autoCandidates: candidates,
    excludeNames: ['林夏'],
    resolveSpeaker: (name) => (name === '阿澈' ? { kind: 'persona', id: 'p-a', name } : null),
  });
  assert.equal(inferred.responder?.name, '阿澈');
  assert.equal(inferred.markedSpeakerName, null);

  // 第一人称叙述没有第三人称信号，宁可不判也不误判
  const unsure = finalizeTurnReply({ raw: '我决定今晚就出发。', autoCandidates: candidates });
  assert.equal(unsure.responder, null);
});

test('finalizeTurnReply: 续写时剥掉对 prefix 的复述且不重复拼接', () => {
  const prefix = '门在身后合拢。她转过身，对旅人轻声开口。';
  const raw = '她转过身，对旅人轻声开口。说出了那个名字。';
  const r = finalizeTurnReply({ raw, prefix });

  assert.equal(r.cleanText, prefix + '说出了那个名字。');
  assert.ok(!r.cleanText.includes('开口。她转过身'));
});

// ── extra / 载荷 / 文案 / 谓词 ─────────────────────────────────────────────

test('buildMessageExtra: 只在非主角代发时写 speaker，变量未变化时不写快照', () => {
  const withSpeaker = buildMessageExtra(
    makeCtx({
      responder: { kind: 'cast', id: 'char-lin', name: '林晚' },
      npcs: [{ name: '艾琳', tagline: '', personality: '', speakingStyle: '' }],
      variables: { 好感度: 3 },
      variablesChanged: true,
    }).settlement,
    '独白内容'
  );
  assert.deepEqual(withSpeaker, {
    speakerId: 'char-lin',
    speakerName: '林晚',
    castNames: ['艾琳'],
    variables: { 好感度: 3 },
    innerThought: '独白内容',
  });

  assert.deepEqual(buildMessageExtra(makeCtx().settlement), {});
});

test('通知文案拼装保持既有格式', () => {
  assert.equal(formatCastNotice(['艾琳', '老陈']), '艾琳、老陈');
  assert.equal(formatPlaceNotice(['午夜酒馆', '旧城码头']), '午夜酒馆、旧城码头');
  assert.equal(
    formatPlotNotice(['救下同伴', '拿到钥匙']),
    '剧情进度：「救下同伴」、「拿到钥匙」 已达成'
  );
});

test('buildTurnEndDetail: 透传回合事件载荷', () => {
  assert.deepEqual(
    buildTurnEndDetail({
      sessionId: 'session-1',
      messageId: 'msg-1',
      content: '正文',
      speakerName: '林晚',
      speakerId: 'char-lin',
    }),
    { sessionId: 'session-1', messageId: 'msg-1', speakerName: '林晚', speakerId: 'char-lin', content: '正文' }
  );
  assert.equal(
    buildTurnEndDetail({ sessionId: 's', messageId: 'm', content: 'x', speakerName: '白苏苏' }).speakerId,
    undefined
  );
});

test('触发谓词：世界账本演化与自动朗读的条件矩阵', () => {
  assert.equal(shouldEvolveWorldState({ demoMode: false, autoWorldState: true }), true);
  assert.equal(shouldEvolveWorldState({ demoMode: true, autoWorldState: true }), false);
  assert.equal(shouldEvolveWorldState({ demoMode: false, autoWorldState: false }), false);
  assert.equal(
    shouldEvolveWorldState({ demoMode: false, autoWorldState: true, skipWorldEvolve: true }),
    false
  );
  assert.equal(shouldAutoSpeak({ text: '有字', autoRead: true, isContinuation: false, aborted: false }), true);
  assert.equal(shouldAutoSpeak({ text: '', autoRead: true, isContinuation: false, aborted: false }), false);
  assert.equal(shouldAutoSpeak({ text: '有字', autoRead: false, isContinuation: false, aborted: false }), false);
  assert.equal(shouldAutoSpeak({ text: '有字', autoRead: true, isContinuation: true, aborted: false }), false);
  assert.equal(shouldAutoSpeak({ text: '有字', autoRead: true, isContinuation: false, aborted: true }), false);
});

// ── runTurnPostHooks：异常隔离 ─────────────────────────────────────────────

test('runTurnPostHooks: 单项抛错不影响后续钩子，并回报失败项', async () => {
  const calls: string[] = [];
  const results = await runTurnPostHooks(
    [
      () => calls.push('first'),
      () => {
        calls.push('second');
        throw new Error('登记服务炸了');
      },
      async () => calls.push('third'),
    ],
    makeCtx()
  );

  assert.deepEqual(calls, ['first', 'second', 'third']);
  assert.deepEqual(
    results.map((r) => ({ index: r.index, ok: r.ok })),
    [
      { index: 0, ok: true },
      { index: 1, ok: false },
      { index: 2, ok: true },
    ]
  );
  assert.equal((results[1].error as Error).message, '登记服务炸了');
});

// ── buildTurnPostHooks：默认钩子的副作用 ──────────────────────────────────

test('buildTurnPostHooks: 依序完成登记、提示、账本演化，autoCast 关闭时不登记', async () => {
  const registered: unknown[] = [];
  const added: unknown[] = [];
  const notices: Record<string, unknown> = {};
  const evolved: unknown[] = [];

  const deps = makeDeps({
    registerStoryCharacters: (_sid, npcs) => (registered.push(...npcs), [mainCharacter]),
    registerWorldbookPlaces: (_sid, places) => (added.push(...places), places),
    markPlotGoalsDone: () => ['救下同伴'],
    setCastNotice: noticeInto(notices, 'cast'),
    setPlaceNotice: noticeInto(notices, 'place'),
    setPlotNotice: noticeInto(notices, 'plot'),
    evolveWorldState: async (params) => evolved.push(params),
  });

  const npc = { name: '艾琳', tagline: '酒馆老板', personality: '沉稳', speakingStyle: '低哑' };
  const place = { name: '午夜酒馆', description: '角落', vibe: '嘈杂', category: '地点' };
  const ctx = makeCtx({ cleanText: '她抬起眼。', npcs: [npc], places: [place], plotDone: [1] });
  ctx.text = '她抬起眼。';

  const results = await runTurnPostHooks(buildTurnPostHooks(deps), ctx);

  assert.equal(results.length, 6);
  assert.ok(results.every((r) => r.ok));
  assert.deepEqual(registered, [npc]);
  assert.equal(notices.cast, '白苏苏');
  assert.deepEqual(added, [place]);
  assert.equal(notices.place, '午夜酒馆');
  assert.deepEqual(notices.plot, { sessionId: 'session-1', text: '剧情进度：「救下同伴」 已达成' });
  assert.equal(evolved.length, 1);
  assert.equal((evolved[0] as { latestText: string }).latestText, '她抬起眼。');

  const off = makeDeps({ apiConfig: { autoCast: false, autoWorldState: true } as unknown as ApiConfig });
  const skipped: string[] = [];
  off.registerStoryCharacters = () => (skipped.push('npc'), []);
  off.registerWorldbookPlaces = () => (skipped.push('place'), []);
  await runTurnPostHooks(buildTurnPostHooks(off), ctx);
  assert.deepEqual(skipped, []);
});

test('buildTurnPostHooks: 演示模式 / skipWorldEvolve / 关闭开关都不触演化', async () => {
  const cases: TurnPostHookDeps[] = [
    makeDeps({ demoMode: true }),
    makeDeps({ skipWorldEvolve: true }),
    makeDeps({ apiConfig: { autoCast: true, autoWorldState: false } as unknown as ApiConfig }),
  ];
  for (const deps of cases) {
    let called = 0;
    deps.evolveWorldState = async () => {
      called += 1;
    };
    await runTurnPostHooks(buildTurnPostHooks(deps), makeCtx());
    assert.equal(called, 0);
  }
});

test('buildTurnPostHooks: 自动朗读只在非续写、未中断时触发，并按角色卡解析音色', async () => {
  const spoken: unknown[] = [];
  const speak = (params: unknown) => spoken.push(params);

  await runTurnPostHooks(
    buildTurnPostHooks(
      makeDeps({ mediaConfig: READ_MEDIA, resolveVoice: async () => ({ voice: 'nova' }) as never, speak })
    ),
    makeCtx({ responder: { kind: 'cast', id: 'char-lin', name: '林晚' } })
  );
  assert.deepEqual(spoken, [{ id: 'msg-1', text: '她抬起眼，声音压得很低。', profile: { voice: 'nova' } }]);

  // 续写轮不从头念
  await runTurnPostHooks(
    buildTurnPostHooks(makeDeps({ mediaConfig: READ_MEDIA, isContinuation: true, speak })),
    makeCtx()
  );
  // 被用户中断后也不补念
  const aborted = new AbortController();
  aborted.abort();
  await runTurnPostHooks(
    buildTurnPostHooks(makeDeps({ mediaConfig: READ_MEDIA, signal: aborted.signal, speak })),
    makeCtx()
  );

  assert.deepEqual(spoken, [{ id: 'msg-1', text: '她抬起眼，声音压得很低。', profile: { voice: 'nova' } }]);
});

test('buildTurnPostHooks: 额外钩子追加在默认钩子之后执行并收到完整上下文', async () => {
  const seen: string[] = [];
  const ctx = makeCtx({ cleanText: '正文一' });
  const results = await runTurnPostHooks(
    buildTurnPostHooks(makeDeps(), [(c) => seen.push(c.text)]),
    ctx
  );
  assert.equal(results.length, 7);
  assert.equal(results[6].ok, true);
  assert.deepEqual(seen, ['正文一']);
});

// ── settleTurn：结算 → 落库 → 钩子 ────────────────────────────────────────

test('settleTurn: 清洗结果一次性落库，onFinalText 与后置钩子都能拿到正文', async () => {
  const updates: unknown[] = [];
  const finals: string[] = [];
  const notices: Record<string, unknown> = {};

  const settlement = await settleTurn({
    messageId: 'msg-1',
    raw: FULL_RAW,
    baseVariables: {},
    resolveSpeaker,
    innerThought: '她不想暴露软弱',
    deps: makeDeps({
      registerStoryCharacters: () => [mainCharacter],
      setCastNotice: noticeInto(notices, 'cast'),
    }),
    updateMessageContent: (...args) => updates.push(args),
    onFinalText: (text) => finals.push(text),
  });

  assert.equal(updates.length, 1);
  const [sid, msgId, cleanText, addAsSwipe, extra] = updates[0] as [string, string, string, boolean, Record<string, unknown>];
  assert.equal(sid, 'session-1');
  assert.equal(msgId, 'msg-1');
  assert.equal(cleanText, settlement.cleanText);
  assert.equal(addAsSwipe, false);
  assert.equal(extra.speakerId, 'char-lin');
  assert.deepEqual(extra.castNames, ['艾琳']);
  assert.equal(extra.innerThought, '她不想暴露软弱');
  assert.equal(finals[0], settlement.cleanText);
  // 新人物登记钩子已顺带跑完
  assert.equal(notices.cast, '白苏苏');
});

test('settleTurn: 正文与 extra 都没变化时不回写消息', async () => {
  let writes = 0;
  await settleTurn({
    messageId: 'msg-1',
    raw: '今晚的风很凉。',
    deps: makeDeps(),
    updateMessageContent: () => {
      writes += 1;
    },
  });
  assert.equal(writes, 0);
});
