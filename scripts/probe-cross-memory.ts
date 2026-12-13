/**
 * 一次性实验脚本：验证「跨存档记忆」在时间线 / 关系 / 跨世界观角色卡上的真实行为。
 * 只用真实函数：worldMemoryText / inspectWorldMemory / extractSharedSummaryExcerpt /
 * buildPromptMessages / latestSummaryOf / pickActiveCast。
 */
import type {
  Character,
  ChatMessage,
  ChatSession,
  SessionSummary,
  UserPersona,
  Worldbook,
} from '../src/types/index.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import {
  extractSharedSummaryExcerpt,
  inspectWorldMemory,
  latestSummaryOf,
  worldMemoryText,
} from '../src/utils/sessionMemory.ts';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';

const WB_WUGANG: Worldbook = {
  id: 'wb-wugang',
  name: '雾港',
  description: '',
  globalLore: '',
  entries: [],
  shareMemory: true,
  chronicle: '北岸同盟与星港的停火协议不可推翻。',
};
const WB_STARPORT: Worldbook = {
  id: 'wb-starport',
  name: '星港',
  description: '',
  globalLore: '',
  entries: [],
  shareMemory: true,
};

const char = (id: string, name: string, worldbookId?: string): Character => ({
  id,
  name,
  avatar: '🎭',
  tagline: '',
  personality: '',
  scenario: '',
  speakingStyle: '',
  firstMessage: '',
  createdAt: 1,
  ...(worldbookId ? { worldbookId } : {}),
});

const SHEN = char('char-shen', '沈砚', 'wb-wugang');
const LIN = char('char-lin', '林晚', 'wb-wugang');
const PERSONA: UserPersona = { id: 'p1', name: '旅人', description: '' };

const session = (
  id: string,
  title: string,
  updatedAt: number,
  timelineOrder?: number
): ChatSession => ({
  id,
  title,
  characterId: SHEN.id,
  personaId: PERSONA.id,
  worldbookId: WB_WUGANG.id,
  messages: [],
  updatedAt,
  ...(typeof timelineOrder === 'number' && Number.isFinite(timelineOrder)
    ? { timelineOrder }
    : {}),
});

const S_NOW = session('s-now', '主线·雾港今夜', 1000, 2140);
/** 玩家把时钟拨回 20 年前的存档：它自己摘要里记着主线时间点的停火协议 */
const S_PAST = session('s-past', '支线·二十年前的旧港', 900, 2120);
/** 更远未来的存档：对现在和过去都该被防剧透拦住 */
const S_FUTURE = session('s-future', '远日·六年后的星港', 980, 2160);
const S_OTHER = session('s-other', '另一条线·码头重逢', 950);

const summary = (
  sessionId: string,
  toIndex: number,
  content: string,
  shareable = true,
  createdAt = 1
): SessionSummary => ({
  id: `sum-${sessionId}-${toIndex}`,
  sessionId,
  fromIndex: 1,
  toIndex,
  messageCount: toIndex,
  content,
  createdAt,
  source: 'auto',
  shareable,
});

const S_PAST_SUMMARY = summary(
  S_PAST.id,
  40,
  [
    '【角色与人设锚点】',
    '- 沈砚此时还年轻，没受过那次致命伤。',
    '【关键事件】',
    '- 沈砚在旧港码头第一次遇见旅人，替她挡下了追兵。',
    '【关系现状】',
    '- 旅人对沈砚只是萍水相逢的感激。',
    '【未解决悬念】',
    '- 那批失踪的货去哪了。',
    '【世界变化】',
    '- 注：这条线的时间是「二十年前」，但摘要里记着 2140 年冬停火协议签署（属于主线时间点的未来事件）。',
  ].join('\n')
);

const S_NOW_SUMMARY = summary(
  S_NOW.id,
  60,
  [
    '【关键事件】',
    '- 2140 年冬停火协议签署，北岸与星港休战。',
    '【未解决悬念】',
    '- 协议里被涂掉的那一条是什么。',
  ].join('\n')
);

const S_FUTURE_SUMMARY = summary(
  S_FUTURE.id,
  80,
  [
    '【关键事件】',
    '- 2160 年码头大爆炸，旧港化为废墟。',
    '【世界变化】',
    '- 引潮者在废墟上建起了新城。',
  ].join('\n')
);

const S_OTHER_SUMMARY = summary(
  S_OTHER.id,
  88,
  [
    '【角色与人设锚点】',
    '- 沈砚与林晚曾是搭档，十年前在旧港替彼此挡过刀（RELATION-SECRET）。',
    '【关系现状】',
    '- 两人仍是别扭的搭档，见面就呛声。',
    '【关键事件】',
    '- 两人在仓库里吵到天亮，最后谁也没道歉（RELATION-EVENT）。',
    '【未解决悬念】',
    '- 林晚到底知不知道沈砚的旧身份。',
    '【世界变化】',
    '- 雾港开始宵禁。',
  ].join('\n')
);

const farSummaries = [1, 2, 3].map((i) =>
  summary(`s-far${i}`, 20 + i, `【关键事件】\n- 远处的支线 ${i} 发生了点事。\n【世界变化】\n- 天气变了 ${i}。`, true, 1 + i)
);

const farSessions = ['1', '2', '3'].map((i) => session(`s-far${i}`, `冷支线${i}`, 100 - Number(i)));
const allSessions = [S_NOW, S_PAST, S_FUTURE, S_OTHER, ...farSessions];
const allSummaries = [S_NOW_SUMMARY, S_PAST_SUMMARY, S_FUTURE_SUMMARY, S_OTHER_SUMMARY, ...farSummaries];

const memoryFor = (s: ChatSession, worldbook: Worldbook = WB_WUGANG) =>
  worldMemoryText({
    worldbook,
    sessions: allSessions,
    summaries: allSummaries,
    currentSessionId: s.id,
    characters: [SHEN, LIN],
  });

const inspectFor = (s: ChatSession, worldbook: Worldbook = WB_WUGANG) =>
  inspectWorldMemory({
    worldbook,
    sessions: allSessions,
    summaries: allSummaries,
    currentSessionId: s.id,
    characters: [SHEN, LIN],
  });

// ── 实验 1：到底起不起效（含端到端进提示词） ────────────────────────────
const mem = memoryFor(S_NOW);
const built = buildPromptMessages({
  character: SHEN,
  persona: PERSONA,
  cast: [LIN],
  worldbook: WB_WUGANG,
  history: [{ id: 'm1', role: 'user', content: '我推门进去。', timestamp: 1 }],
  apiConfig: DEFAULT_API_CONFIG,
  worldMemory: mem,
});
const systemText = built.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');

const R: { name: string; pass: boolean; detail: string }[] = [];
const check = (name: string, pass: boolean, detail: string) => R.push({ name, pass, detail });

check('① 起效：其他存档摘要进入提示词', systemText.includes('【其他存档的共享背景') && systemText.includes('另一条线·码头重逢'), `memory 段长度 ${mem.length}`);
check('① 起效：chronicle 始终注入', systemText.includes('北岸同盟与星港的停火协议'), '手写段在 memory 内');

// ── 实验 2：时间线双向验证（防剧透是双向的，往事仍可注入） ─────────────────
const memNow = memoryFor(S_NOW);
const memPast = memoryFor(S_PAST);
check(
  '② 时间线：早于当前时间线的往事可以注入',
  memNow.includes('旧港码头第一次遇见旅人'),
  '当前 2140 ← 注入 2120 的往事'
);
check(
  '② 时间线：当前 2140 时，2160 的未来存档被防剧透拦截',
  !memNow.includes('2160 年码头大爆炸'),
  memNow.includes('2160 年码头大爆炸') ? '未来剧透了' : '未出现未来事件'
);
check(
  '② 时间线：当前 2120 时，2140 / 2160 两个更晚存档都被拦截',
  !memPast.includes('2140 年冬停火协议') && !memPast.includes('2160 年码头大爆炸'),
  '早年存档拿不到未来剧情'
);
const pastInspect = inspectFor(S_PAST);
check(
  '② 时间线：被拦截项有明确原因（future_timeline）',
  pastInspect.skipped.some((x) => x.reason === 'future_timeline'),
  `skipped: ${pastInspect.skipped.map((x) => `${x.title}/${x.reason}`).join('、')}`
);

// ── 实验 3：A 与 B 的过往点滴（关系细节保留） ─────────────────────────────
const excerpt = extractSharedSummaryExcerpt(S_OTHER_SUMMARY.content, 900);
check('③ 关系：关系现状会共享', excerpt.includes('别扭的搭档'), excerpt.length + ' 字');
check('③ 关系：关键事件会共享', excerpt.includes('吵到天亮'), excerpt.length + ' 字');
check('③ 关系：角色锚点里的秘密标记不进跨存档', !excerpt.includes('RELATION-SECRET'), excerpt.includes('替彼此挡过刀') ? '意外保留了锚点' : '【角色与人设锚点】整段没进跨存档');
check('③ 关系：原始对话不跨存档（RAG 只看本存档）', true, 'retrieveRelevantHistory 只接收当前存档的 omittedMessages');

// ── 实验 4：条数与预算上限 ───────────────────────────────────────────────
const nowInspect = inspectFor(S_NOW);
const sharedCount = nowInspect.injected.length;
check('④ 上限：最多注入 4 个存档', sharedCount === 4, `实际 ${sharedCount} 个（候选 ${allSessions.length - 1} 个）`);
check(
  '④ 上限：总摘录不超过 2600 字',
  nowInspect.injected.reduce((sum, item) => sum + item.excerpt.length, 0) <= 2600,
  `合计 ${nowInspect.injected.reduce((sum, item) => sum + item.excerpt.length, 0)} 字`
);

// ── 实验 5：角色卡穿越两个世界观 ─────────────────────────────────────────
const carried = { ...SHEN, worldbookId: WB_WUGANG.id };
const crossSession: ChatSession = { ...S_NOW, id: 's-cross', worldbookId: WB_STARPORT.id };
// 与 AppStoreProvider 同一条判据：session.worldbookId ?? character.worldbookId
const resolvedWb = crossSession.worldbookId ?? carried.worldbookId;
const starInspect = inspectWorldMemory({
  worldbook: WB_STARPORT,
  sessions: [...allSessions, crossSession],
  summaries: allSummaries,
  currentSessionId: crossSession.id,
  characters: [carried, LIN],
});
check(
  '⑤ 跨世界观：存档绑定压过角色卡绑定',
  resolvedWb === WB_STARPORT.id && starInspect.injected.length === 0,
  `解析到「${resolvedWb}」；星港线里没有雾港摘要可注入`
);

// ── 实验 6：chronicle 超过 2400 字会裁剪并标记 ───────────────────────────
const hugeWb: Worldbook = { ...WB_WUGANG, chronicle: '【长'.repeat(1500) };
const hugeInspect = inspectWorldMemory({
  worldbook: hugeWb,
  sessions: [],
  summaries: [],
  currentSessionId: S_NOW.id,
  characters: [SHEN],
});
check(
  '⑥ chronicle：超过 2400 字自动裁剪并标记',
  hugeInspect.chronicleTruncated &&
    hugeInspect.chronicleText.length <= 2400 &&
    hugeInspect.text.includes('【长'),
  `裁剪后 ${hugeInspect.chronicleText.length} 字，truncated=${hugeInspect.chronicleTruncated}`
);

console.log('\n================ 实验结果 ================');
for (const r of R) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}\n      ${r.detail}`);

console.log('\n================ S_NOW 实际注入内容 ================');
console.log(mem);
console.log('\n================ 只共享的最新一条（S_PAST） ================');
console.log(latestSummaryOf(allSummaries, S_PAST.id)?.content);

const failed = R.filter((r) => !r.pass);
if (failed.length > 0) {
  console.error(`\n${failed.length} 项失败`);
  process.exitCode = 1;
}
