import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiConfig, ChatMessage, ChatSession, SessionFact, SessionSummary } from '../src/types/index.ts';
import {
  EPISODE_CHUNK_MESSAGES,
  EPISODE_MAX_CHARS,
  captureGuardFactsOnly,
  pendingEpisodeRange,
  sealEpisode,
} from '../src/utils/memory/episodeSeal.ts';
import {
  EVER_MEMORY_HARD_CAP,
  RECENT_EPISODES_KEEP,
  buildEverMemorySection,
} from '../src/utils/memory/memoryPrompt.ts';
import { scanDialogueEntities } from '../src/utils/memory/entityScanner.ts';
import { pendingSummaryStats } from '../src/utils/sessionMemory.ts';
import { updateSessionFactsInState } from '../src/store/domains/memoryFactActions.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';

const API_CONFIG: ApiConfig = {
  baseUrl: 'http://127.0.0.1:1234/v1',
  apiKey: '',
  model: 'test-4b',
  temperature: 0.3,
  maxTokens: 512,
  contextWindow: 8192,
  systemDirective: '',
};

function msg(id: string, role: 'user' | 'assistant', content: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role, content, timestamp: Number(id.slice(1)), ...extra };
}

function session(messages: ChatMessage[], patch: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 's1', title: '测试存档', characterId: 'c1', personaId: 'p1',
    messages, updatedAt: 0, ...patch,
  };
}

function makeFact(patch: Partial<SessionFact>): SessionFact {
  return {
    id: 'fact-x', kind: 'clue', subject: '线索', aliases: [], statement: '一句话陈述。',
    status: 'active', firstMsgIndex: 0, lastMsgIndex: 1, origin: 'llm', updatedAt: 1,
    ...patch,
  };
}

function makeSummary(patch: Partial<SessionSummary>): SessionSummary {
  return {
    id: 'sum-1', sessionId: 's1', fromIndex: 0, toIndex: 10, messageCount: 10,
    content: '旧摘要正文。', createdAt: 1, source: 'auto', shareable: true,
    ...patch,
  };
}

// ── 1. 代码级防漏门禁：4B 模型偷懒也会被强制补卡 ─────────────────────────────

test('sealEpisode: 模型完全忽略「灰鲸号」时防漏门禁强制产出 guard 卡片', async () => {
  const messages = [
    msg('m1', 'assistant', '海雾散了一些。'),
    msg('m2', 'user', '「灰鲸号」还搁浅在浅滩上，货舱门虚掩着。'),
    msg('m3', 'assistant', '先上去看看。'),
  ];
  const requester = async () =>
    JSON.stringify({ summary: '众人登上浅滩查看一艘旧船，决定先探查情况。', factsAdd: [], factsResolve: [] });

  const result = await sealEpisode({
    apiConfig: API_CONFIG,
    session: session(messages),
    messages,
    fromIndex: 1,
    existingFacts: [],
    requester: requester as never,
  });

  assert.ok(result.guardCapturedCount >= 1, '门禁必须捕获至少 1 个被漏掉的锚点');
  const fact = result.facts.find((f) => f.subject === '灰鲸号');
  assert.ok(fact, '必须产出「灰鲸号」事实卡片');
  assert.equal(fact!.origin, 'guard');
  assert.equal(fact!.status, 'active');
  assert.ok(fact!.statement.includes('灰鲸号'), '守卫卡片保留原句摘录');
  assert.ok(result.episode.keywords.includes('灰鲸号'), 'keywords 收录本幕命中锚点');
  assert.equal(result.episode.kind, 'episode');
});

test('sealEpisode: 锚点只在幕志散文里被提及、没进 factsAdd 时仍要补 guard 卡片', async () => {
  const messages = [
    msg('m1', 'user', '「霜盐」是这趟货的关键，别声张。'),
    msg('m2', 'assistant', '明白，先记下。'),
  ];
  // 模型把「霜盐」写进了 summary，却忘了结构化事实——旧逻辑会因此漏卡
  const requester = async () =>
    JSON.stringify({ summary: '众人压低声音谈论那批霜盐的下落。', factsAdd: [], factsResolve: [] });

  const result = await sealEpisode({
    apiConfig: API_CONFIG,
    session: session(messages),
    messages,
    fromIndex: 1,
    existingFacts: [],
    requester: requester as never,
  });

  const fact = result.facts.find((f) => f.subject === '霜盐');
  assert.ok(fact, '散文提及不能代替账本入账，必须补 guard 卡片');
  assert.equal(fact!.origin, 'guard');
  assert.ok(result.guardCapturedCount >= 1);
});

test('sealEpisode: 锚点与终结词同句共现时，状态推翻守卫兜底结清', async () => {
  const messages = [
    msg('m1', 'user', '我约对方在「铁锚客栈」后院的柴房见面，子时三刻。'),
    msg('m2', 'assistant', '好。'),
    msg('m3', 'user', '后来「铁锚客栈」失了场大火，早已歇业关门，后院柴房也塌了。'),
    msg('m4', 'assistant', '可惜。'),
  ];
  const requester = async () =>
    JSON.stringify({ summary: '铁锚客栈失火，众人叹息。', factsAdd: [], factsResolve: [] });

  const result = await sealEpisode({
    apiConfig: API_CONFIG,
    session: session(messages),
    messages,
    fromIndex: 1,
    existingFacts: [],
    requester: requester as never,
  });

  const fact = result.facts.find((f) => f.subject === '铁锚客栈');
  assert.ok(fact, '锚点应进账本');
  assert.equal(fact!.status, 'resolved', '失火歇业属于终结语义，守卫应结清（模型没发 factsResolve）');
});

test('sealEpisode: 终结守卫只看同句共现，不跨句误伤约定类事实', async () => {
  const messages = [
    msg('m1', 'user', '我们立下「子时密约」：谁先泄密，谁就永远离开雾港。'),
    msg('m2', 'assistant', '明白。'),
  ];
  const requester = async () =>
    JSON.stringify({ summary: '双方立下密约。', factsAdd: [], factsResolve: [] });

  const result = await sealEpisode({
    apiConfig: API_CONFIG,
    session: session(messages),
    messages,
    fromIndex: 1,
    existingFacts: [],
    requester: requester as never,
  });

  const fact = result.facts.find((f) => f.subject === '子时密约');
  assert.ok(fact);
  assert.equal(fact!.status, 'active', '「离开」不在终结词表内，密约不应被误判结清');
});

test('sealEpisode: 正常 JSON、```json 围栏与 <think> 包裹都能解析', async () => {
  const messages = [msg('m1', 'user', '「灰鲸号」的罗盘不见了。')];
  const wrapped = '<think>先想想</think>\n```json\n{"summary":"罗盘失踪，众人议论。","factsAdd":[{"kind":"item","subject":"青铜罗盘","aliases":["罗盘"],"statement":"货舱夹层的罗盘不见了。"}],"factsResolve":[]}\n```';
  let seen: Array<{ role: string; content: string }> = [];
  const requester = async (params: { messages: Array<{ role: string; content: string }> }) => {
    seen = params.messages;
    return wrapped;
  };

  const result = await sealEpisode({
    apiConfig: API_CONFIG, session: session(messages), messages, fromIndex: 0,
    existingFacts: [], requester: requester as never,
  });

  assert.equal(result.episode.content, '罗盘失踪，众人议论。');
  assert.ok(result.episode.keywords.includes('青铜罗盘'));
  assert.ok(result.facts.some((f) => f.subject === '青铜罗盘' && f.origin === 'llm'));
  assert.equal(result.guardCapturedCount, 1, '「灰鲸号」未出现在任何模型输出里，仍要被门禁捕获');
  // 提示词只含本切片对话 + 候选锚点 + subject 简表，绝不带旧摘要
  const user = seen[1]?.content ?? '';
  assert.ok(user.includes('【本幕对话】'));
  assert.ok(user.includes('轨 A 候选锚点'));
  assert.ok(!user.includes('旧摘要'));
});

// ── 2. 损坏 JSON 平滑降级 ────────────────────────────────────────────────────

test('sealEpisode: 损坏 JSON 降级为纯文本幕志且不抛错', async () => {
  const messages = [msg('m1', 'user', '「灰鲸号」的罗盘不见了。')];
  const requester = async () => '这不是 JSON：模型抽风了```{"summary":"断了';

  const result = await sealEpisode({
    apiConfig: API_CONFIG, session: session(messages), messages, fromIndex: 0,
    existingFacts: [], requester: requester as never,
  });

  assert.ok(result.episode.content.length > 0, '降级也要有幕志正文');
  assert.ok(result.episode.content.length <= EPISODE_MAX_CHARS, `裁至上限内，实际 ${result.episode.content.length}`);
  assert.equal(typeof result.guardCapturedCount, 'number');
});

// ── 3. 零费事实捕捉 ──────────────────────────────────────────────────────────

test('captureGuardFactsOnly: 零 LLM 调用捕获 4 个暗号', () => {
  const messages = [
    msg('m1', 'user', '「灰鲸号」是第一条暗号。'),
    msg('m2', 'assistant', '第二条是「铁锚客栈」。'),
    msg('m3', 'user', '还有「霜盐」和「子时三刻」。'),
    msg('m4', 'assistant', '收到。'),
  ];

  const result = captureGuardFactsOnly(session(messages), 0);

  assert.equal(result.addedCount, 4);
  assert.equal(result.facts.length, 4);
  assert.equal(result.nextWatermark, 4);
  assert.deepEqual(
    [...result.facts.map((f) => f.subject)].sort(),
    ['子时三刻', '灰鲸号', '铁锚客栈', '霜盐']
  );
  assert.ok(result.facts.every((f) => f.origin === 'guard' && f.status === 'active'));

  // 已有事实不再重复计入新增；水位推进后继续捕获下一窗口
  const again = captureGuardFactsOnly(
    session(messages, { memoryFacts: result.facts }),
    result.nextWatermark
  );
  assert.equal(again.addedCount, 0);
});

test('pendingEpisodeRange: 跳过开场白、按 16 条幕团推进', () => {
  const messages = Array.from({ length: 25 }, (_, i) => msg(`m${i}`, 'user', `消息${i}`));
  const s = session(messages);
  const first = pendingEpisodeRange(s, []);
  assert.equal(first.fromIndex, 1, '最小为 1，跳过开场白索引 0');
  assert.equal(first.count, EPISODE_CHUNK_MESSAGES);
  assert.equal(first.toIndex, 1 + EPISODE_CHUNK_MESSAGES);

  const sealed = makeSummary({ id: 'ep-1', kind: 'episode', fromIndex: first.fromIndex, toIndex: first.toIndex });
  const second = pendingEpisodeRange(s, [sealed]);
  assert.equal(second.fromIndex, first.toIndex);
});

// ── 3.5 嵌套引号与已结清锚点 ────────────────────────────────────────────────

test('scanDialogueEntities: 弯引号包裹直角引号时不漏内层锚点', () => {
  const messages = [msg('m1', 'user', '我压低声音：“那批叫「霜盐」的货，是谁在管？”')];
  const hits = scanDialogueEntities(messages, 0, new Set());
  assert.ok(hits.some((h) => h.subject === '霜盐'), '嵌套引号内层锚点必须被扫出');
});

test('sealEpisode: 嵌套引号内层锚点也会被防漏门禁捕获', async () => {
  const messages = [
    msg('m1', 'assistant', '雨声渐大。'),
    msg('m2', 'user', '我压低声音：“那批叫「霜盐」的货，是谁在管？”'),
    msg('m3', 'assistant', '先记下，别声张。'),
  ];
  const requester = async () =>
    JSON.stringify({ summary: '众人低声议论一批货物的下落。', factsAdd: [], factsResolve: [] });

  const result = await sealEpisode({
    apiConfig: API_CONFIG,
    session: session(messages), messages, fromIndex: 1,
    existingFacts: [], requester: requester as never,
  });

  const fact = result.facts.find((f) => f.subject === '霜盐');
  assert.ok(fact, '嵌套引号内的锚点也必须进账本');
  assert.equal(fact!.origin, 'guard');
});

test('buildEverMemorySection: 锚点速览保留已解决锚点名，避免误判结清后彻底消失', () => {
  const { text } = buildEverMemorySection({
    summaries: [], sessionId: 's1',
    facts: [makeFact({ id: 'f-res', subject: '铁锚客栈', status: 'resolved' })],
    recentMessages: [],
  });
  assert.ok(text.includes('【锚点速览】'));
  assert.ok(text.includes('铁锚客栈'), 'resolved 主锚点也要留在速览里');
});

// ── 4. 硬预算稳态：25 幕 + 80 事实 ───────────────────────────────────────────

test('buildEverMemorySection: 25 幕 + 80 事实时严格封顶且只带最近 2 幕', () => {
  const summaries: SessionSummary[] = Array.from({ length: 25 }, (_, i) =>
    makeSummary({
      id: `ep-${i}`,
      kind: 'episode',
      fromIndex: i * 8,
      toIndex: i * 8 + 8,
      messageCount: i * 8 + 8,
      createdAt: i,
      content: `幕标-${i}-${'港口航线争夺与关键抉择。'.repeat(4)}`,
    })
  );
  const facts: SessionFact[] = Array.from({ length: 80 }, (_, i) =>
    makeFact({
      id: `f-${i}`,
      subject: `线索${i}`,
      statement: `第 ${i} 条常驻事实的完整陈述，用于占满索引预算。`,
      lastMsgIndex: i,
    })
  );

  const { text, stats } = buildEverMemorySection({
    summaries, sessionId: 's1', facts,
    recentMessages: [{ content: '继续。' }, { content: '往前走。' }],
  });

  assert.ok(text.length <= EVER_MEMORY_HARD_CAP, `总长必须 ≤ ${EVER_MEMORY_HARD_CAP}，实际 ${text.length}`);
  assert.equal(stats.injectedEpisodes, RECENT_EPISODES_KEEP);
  assert.ok(text.includes('幕标-24-'), '必须带最新一幕');
  assert.ok(text.includes('幕标-23-'), '必须带倒数第二幕');
  assert.ok(!text.includes('幕标-22-'), '更早的幕不得注入');
  assert.equal(stats.totalChars, text.length);
});

// ── 5. 别名触发完整详情 ──────────────────────────────────────────────────────

test('buildEverMemorySection: 活跃锚点速览让已入账锚点确定性可见（索引被长陈述占满也不丢名）', () => {
  const mk = (i: number): SessionFact => ({
    id: `f${i}`, sessionId: 's1', subject: i === 29 ? '灰鲸号' : `锚点${i}`,
    kind: 'clue', status: 'active', pinned: false,
    aliases: [], statement: '很长的陈述。'.repeat(30), createdAt: new Date().toISOString(), lastMsgIndex: i,
  });
  const { text } = buildEverMemorySection({
    summaries: [], sessionId: 's1',
    facts: Array.from({ length: 30 }, (_, i) => mk(i)),
    recentMessages: [],
  });
  assert.ok(text.includes('【锚点速览】'), '应出现速览段');
  assert.ok(text.includes('灰鲸号'), '最后一个锚点也必须出现，不能因预算被截掉');
});

test('buildEverMemorySection: 只提「搁浅的船」也能借 aliases 触发「灰鲸号」详情', () => {
  const fact = makeFact({
    id: 'f-whale', subject: '灰鲸号', kind: 'entity', origin: 'llm',
    aliases: ['搁浅的船', '货舱'],
    statement: '灰鲸号是主角租下的旧捕鲸船，货舱夹层里藏着青铜罗盘。',
  });

  const { text, stats } = buildEverMemorySection({
    summaries: [], sessionId: 's1', facts: [fact],
    recentMessages: [{ content: '那艘搁浅的船还在原地。' }],
  });

  assert.equal(stats.triggeredFactCount, 1);
  assert.ok(text.includes('相关事实详情'), '应出现详情段');
  assert.ok(text.includes('灰鲸号是主角租下的旧捕鲸船，货舱夹层里藏着青铜罗盘。'), '展开完整 statement');
});

// ── 6. 战争迷雾隔离 ──────────────────────────────────────────────────────────

test('buildEverMemorySection: targetCharacterId 不知情时私密幕志与私密事实完全不可见', () => {
  const privateEp = makeSummary({
    id: 'ep-private', kind: 'episode', fromIndex: 0, toIndex: 4, createdAt: 1,
    content: '密谋：子夜火烧码头。', visibleToCharacterIds: ['char-a'],
  });
  const publicEp = makeSummary({
    id: 'ep-public', kind: 'episode', fromIndex: 4, toIndex: 8, createdAt: 2,
    content: '公开：集市照常开市。',
  });
  const privateFact = makeFact({
    id: 'f-secret', subject: '密约', statement: '只有甲知道的密约内容。',
    visibleToCharacterIds: ['char-a'],
  });
  const publicFact = makeFact({ id: 'f-open', subject: '集市', statement: '集市照常开市。' });

  const { text, stats } = buildEverMemorySection({
    summaries: [privateEp, publicEp], sessionId: 's1',
    facts: [privateFact, publicFact],
    recentMessages: [{ content: '子夜动手。' }],
    targetCharacterId: 'char-b',
  });

  assert.ok(!text.includes('密谋'), '私密幕志正文不得泄漏');
  assert.ok(!text.includes('密约'), '私密事实不得泄漏');
  assert.ok(text.includes('公开：集市照常开市。'), '公开内容仍要注入');
  assert.equal(stats.episodeCount, 1, '私密幕不计入可见数量');
  assert.equal(stats.activeFactCount, 1);
  assert.equal(stats.triggeredFactCount, 0, '私密事实不得被触发');
});

// ── 7. 旧存档 legacy 回退 ────────────────────────────────────────────────────

test('buildEverMemorySection: 仅有 legacy 摘要的旧存档自动兼容回退', () => {
  const legacy = makeSummary({
    id: 'sum-old', kind: 'legacy', fromIndex: 0, toIndex: 20, messageCount: 20,
    content: '【角色与人设锚点】\n林雾冷静克制。\n【关键事件】\n夺得青铜罗盘。',
  });

  const { text, stats } = buildEverMemorySection({
    summaries: [legacy], sessionId: 's1', facts: [], recentMessages: [],
  });

  assert.equal(stats.legacyIncluded, true);
  assert.equal(stats.injectedEpisodes, 0);
  assert.ok(text.includes('林雾冷静克制。'));
  assert.ok(text.includes('夺得青铜罗盘。'));
  assert.ok(text.length <= EVER_MEMORY_HARD_CAP);
});

// ── 8. 回归：guard 事实游标不得顶掉幕志封存水位 ──────────────────────────────

test('回归(0.6.3 截图场景): 1-17 手动封存后 guard 扫 18-28，后续封存仍从 17 开始不跳过 18-28', () => {
  const messages = Array.from({ length: 34 }, (_, i) =>
    msg(`m${i}`, i % 2 === 0 ? 'assistant' : 'user', i === 22 ? '我们在「灰鲸号」甲板碰头。' : `第${i}条对话`)
  );
  const ep1 = makeSummary({ id: 'ep-1', kind: 'episode', fromIndex: 1, toIndex: 17, messageCount: 17 });
  let state = {
    characters: [],
    worldbooks: [],
    personas: [],
    sessions: [session(messages.slice(0, 29), { memoryWatermark: 17 })],
    summaries: [ep1],
    activeSessionId: 's1',
    apiConfig: API_CONFIG,
    mediaConfig: {} as PersistedState['mediaConfig'],
    balance: null,
    textRules: [],
  } as unknown as PersistedState;

  // 聊到 28 条时 guard 轨道触发：从 factScanCursor(0) 或 17 扫，捕到「灰鲸号」后只推 factScanCursor，不推 memoryWatermark
  const guardBefore = state.sessions[0];
  const captured = captureGuardFactsOnly(guardBefore, guardBefore.factScanCursor ?? 17);
  assert.ok(captured.addedCount >= 1, 'guard 应捕获 18-28 里的「灰鲸号」');
  assert.equal(captured.nextWatermark, 29);

  state = updateSessionFactsInState(state, 's1', () => captured.facts, undefined, captured.nextWatermark);
  const afterGuard = state.sessions[0];
  assert.equal(afterGuard.factScanCursor, 29, 'guard 只推进自己的 factScanCursor');
  assert.equal(afterGuard.memoryWatermark, 17, 'guard 不得推进 memoryWatermark');

  // 玩家继续聊到 33 条（共 34 条含开场白），准备手动封存
  const sess34 = { ...afterGuard, messages };
  const stats = pendingSummaryStats(sess34, [ep1]);
  const range = pendingEpisodeRange(sess34, [ep1]);

  assert.equal(range.fromIndex, 17, '封存起点必须仍是 17，绝不被 guard 游标(29)顶掉');
  assert.equal(range.toIndex, 17 + EPISODE_CHUNK_MESSAGES);
  assert.equal(range.count, EPISODE_CHUNK_MESSAGES);
  assert.equal(stats.fromIndex, range.fromIndex, '待总结统计与实际封存起点口径一致');
  assert.equal(stats.count, 17, '17..33 共 17 条待封存，与实际待封存段一致');
});
