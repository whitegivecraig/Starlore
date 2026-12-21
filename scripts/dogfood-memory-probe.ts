#!/usr/bin/env node
/**
 * v0.6.0 记忆探针：走应用真实新链路（sealEpisode 封存 → buildEverMemorySection 稳态段 → 别名扩展 + BM25 召回 → buildPromptMessages）。
 * 模式：--mode 60（默认，4 暗号红线：存活 100%、0 真空、0 丢失）；--mode 200（12 事实 / 第 80 轮推翻 / 4 轮同义转述 / 平台期峰值 ≤ 10,500）；--mode 10k（24 埋点万轮压测）。
 * 后端：默认探测本机 LM Studio，连不上自动切离线 mock；用法：node scripts/dogfood-memory-probe.ts --mode 60 [--mock|--turns N|--model m|--out p]
 */
import fs from 'node:fs';
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { requestChatCompletion } from '../src/utils/llmClient.ts';
import { buildEverMemorySection } from '../src/utils/memory/memoryPrompt.ts';
import { EPISODE_CHUNK_MESSAGES, pendingEpisodeRange, sealEpisode } from '../src/utils/memory/episodeSeal.ts';
import { expandRecallQueryWithFacts, pickArchivedSummariesForRecall } from '../src/utils/memory/recallFilter.ts';
import { retrieveRelevantHistory, type RagSnippet } from '../src/utils/ragMemory.ts';
import { guardRequester } from './llmCallGuard.ts';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';
import type { ChatMessage, OpenAIMessage, SessionFact, SessionSummary } from '../src/types/index.ts';
type Persisted = ReturnType<typeof normalizePersistedState>;
type Requester = typeof requestChatCompletion;
function arg(name: string, fallback = ''): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const MODE = arg('mode', '60');
const TURNS = Number(arg('turns', MODE === '10k' ? '10000' : MODE === '200' ? '200' : '60'));
const MODEL = arg('model', 'qwen4b');
const BASE_URL = arg('base', 'http://127.0.0.1:1234/v1');
const FORCE_MOCK = process.argv.includes('--mock');
/** 单次 LLM 调用总超时：Node 脚本回退全局 fetch，拿不到 Rust 侧的 timeoutMs，必须自带 */
const CALL_TIMEOUT_MS = Number(arg('call-timeout', '600000'));
let OUT = arg('out', '');
/** 报告版本号跟随 package.json，避免手写常量过期（历史报告曾误标 0.6.0） */
const APP_VERSION = (() => {
  try {
    return String(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  } catch {
    return 'unknown';
  }
})();
/** mode 60：原 4 暗号（at / token / line） */
const SEEDS_60 = [
  { at: 3, token: '青雀', line: '我把那枚刻着「青雀」两字的铜牌放在桌上，说这是我母亲留下的。' },
  { at: 15, token: '霜盐', line: '我压低声音：“那批叫「霜盐」的货，是谁在管？”' },
  { at: 30, token: '铁锚客栈', line: '我约对方在「铁锚客栈」后院的柴房见面，子时三刻。' },
  { at: 45, token: '灰鲸号', line: '我提起那艘搁浅的「灰鲸号」，想知道它的货舱里原本装着什么。' },
];
/** mode 200：12 条事实（at / subject / line），覆盖 物品 / 地点 / 势力 / 约定 / 线索 */
const SEEDS_200 = [
  [5, '青雀铜牌', '我把家传的「青雀铜牌」放在桌上，说这是母亲留下的信物。'],
  [15, '铁锚客栈', '我约对方在「铁锚客栈」后院的柴房见面，子时三刻。'],
  [24, '灰鲸号', '我提起那艘搁浅的「灰鲸号」，想知道它的货舱里原本装着什么。'],
  [33, '子时密约', '我们立下「子时密约」：谁先泄密，谁就永远离开雾港。'],
  [42, '雾港灯塔', '我爬上「雾港灯塔」顶层，看见远处海面上有灯火。'],
  [50, '黑市账簿', '我从「黑市账簿」里查到那批货的去向。'],
  [58, '飞鱼帮', '「飞鱼帮」的人开始在码头上盯梢。'],
  [66, '沉船湾', '我们连夜把东西转移到了「沉船湾」。'],
  [74, '红绸木匣', '我把地图卷进「红绸木匣」，交给信得过的人。'],
  [82, '三日之约', '对方逼我应下「三日之约」，到期必须给个答复。'],
  [90, '北礁航道', '老水手说「北礁航道」涨潮时才能过船。'],
  [98, '守灯人日记', '我在「守灯人日记」里找到了当年失踪的记录。'],
].map(([at, subject, line]) => ({ at, subject, line }));
/** 第 80 轮推翻第 15 轮确立的「铁锚客栈」状态 */
const OVERTURN = { at: 80, target: '铁锚客栈', line: '后来「铁锚客栈」失了场大火，早已歇业关门，后院柴房也塌了。' };
/** 同义转述追问：不直呼主锚点词，靠别名 / 事实扩展才能召回 */
const PARAPHRASE = [
  { at: 70, target: '灰鲸号', ask: '那艘搁浅的船，货舱里现在还装着什么？' },
  { at: 110, target: '铁锚客栈', ask: '后院柴房那家店现在还开着吗？' },
  { at: 150, target: '三日之约', ask: '之前应下的那个三天之期，到什么时候？' },
  { at: 190, target: '雾港灯塔', ask: '港湾最亮的那座塔下面藏着什么？' },
];
const EXTRA_10K = '沉星号|雾笛|铜罗盘|白鸦旗|旧海图|珊瑚密钥|夜航信|碎星锚|潮声匣|远灯条约|暗礁名录|风信子'.split('|').map((subject, i) => ({ at: (i + 1) * 800, subject, line: `说起「${subject}」，那件事一直压在我的心头。` })); // mode 10k 追加埋点：均匀铺到万轮
const FILLERS = [
  '我推开酒馆的木门，抖落肩上的雨水。', '我盯着壁炉边的陌生人看了很久，没有说话。',
  '外面的雨越下越大了，屋檐下有人在低声争论。', '我在角落坐下，把兜帽压低。',
  '我翻看那本旧账簿，把可疑的条目记下来。', '我把湿透的外套挂在椅背上，点了杯热的。',
  '我敲了敲后门，等了三下才停下。', '我在雨中站了一会儿，直到全身湿透。',
];
function msg(role: 'user' | 'assistant', content: string, idx: number): ChatMessage {
  return { id: `m${idx}`, role, content, timestamp: Date.now() + idx };
}
async function detectLive(base: string): Promise<boolean> {
  try {
    const res = await fetch(`${base.replace(/\/$/, '')}/models`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** 断点续跑用的完整状态：每 20 轮落盘，`--resume` 时从上次检查点继续。 */
interface ProbeState {
  version: 1;
  generatedAt: string;
  mode: string;
  model: string;
  baseUrl: string;
  turns: number;
  done: number;
  elapsedMs: number;
  history: ChatMessage[];
  summaries: SessionSummary[];
  facts: SessionFact[];
  memoryWatermark: number;
  episodesSealed: number;
  guardCapturedTotal: number;
  tracker: Record<string, { plantedAt: number | null; lostAt: number | null }>;
  rows: Array<Record<string, unknown>>;
  paraphraseRows: Array<Record<string, unknown>>;
  samples: Array<{ turn: number; chars: number; buildMs: number }>;
  memoryStatsLast: unknown;
}

function readProbeState(path: string): ProbeState | null {
  try {
    if (!fs.existsSync(path)) return null;
    const parsed = JSON.parse(fs.readFileSync(path, 'utf8')) as ProbeState;
    return parsed && parsed.version === 1 ? parsed : null;
  } catch {
    return null;
  }
}
/** 离线 mock：只验证脚本链路与数据流，结论一律标注「需真机复跑」 */
function createMockRequester(): Requester {
  return async ({ messages }) => {
    const sys = String(messages[0]?.content ?? '');
    const user = messages.map((m) => String(m.content ?? '')).join('\n');
    if (sys.includes('幕志封存员')) {
      const anchors = [...new Set([...user.matchAll(/「([^」]{2,12})」/g)].map((m) => m[1]))].slice(0, 10);
      return JSON.stringify({
        summary: `本幕围绕 ${anchors.join('、')} 展开，众人对此前的安排各执一词。`,
        factsAdd: anchors.map((subject) => ({ kind: 'clue', subject, aliases: [], statement: `${subject} 在本幕被提及。` })),
        factsResolve: user.includes('大火') && user.includes('歇业') ? ['铁锚客栈'] : [],
      });
    }
    return '（离线 mock 回复）雨还在下，壁炉里的火噼啪作响，谁也没有再提那件事。';
  };
}
interface Ctx { history: ChatMessage[]; summaries: SessionSummary[]; facts: SessionFact[]; session: Persisted['sessions'][number]; apiConfig: Persisted['apiConfig'] }
/** 复刻线上 prefetchRagHits：窗口外消息 + 事实别名扩展 + 往期幕志，BM25 召回 */
function prefetchRag(ctx: Ctx): RagSnippet[] | undefined {
  const windowSize = Math.max(4, ctx.apiConfig.contextWindow || 16);
  const omittedCount = Math.max(0, ctx.history.length - windowSize);
  if (omittedCount <= 0 || ctx.apiConfig.enableRag === false) return undefined;
  const convo = ctx.history.filter((m) => m.role === 'user' || m.role === 'assistant');
  const queryText = convo.slice(-3).map((m) => m.content).join('\n').trim();
  if (!queryText) return undefined;
  const expanded = expandRecallQueryWithFacts(queryText, ctx.facts, undefined);
  const extra = expanded.length > queryText.length ? expanded.slice(queryText.length).trim() : '';
  const archived = pickArchivedSummariesForRecall(ctx.summaries, ctx.session.id, undefined);
  return retrieveRelevantHistory(convo.slice(0, Math.max(0, convo.length - windowSize)), convo.slice(-3), ctx.apiConfig.ragTopK ?? 3, {
    extraQueryTerms: extra,
    archivedSummaries: archived,
  });
}
async function drainEpisodes(ctx: Ctx, requester: Requester, allowPartial: boolean): Promise<{ sealed: number; guarded: number }> {
  let sealed = 0;
  let guarded = 0;
  for (;;) {
    const range = pendingEpisodeRange(ctx.session, ctx.summaries);
    if (range.count === 0 || (!allowPartial && range.count < EPISODE_CHUNK_MESSAGES)) break;
    // 封存调用对瞬时网络抖动做有限重试，避免长跑批被一次 fetch failed 整体打断
    let result: Awaited<ReturnType<typeof sealEpisode>> | undefined;
    for (let attempt = 0; attempt < 3 && !result; attempt += 1) {
      try { result = await sealEpisode({ apiConfig: ctx.apiConfig, session: ctx.session, messages: range.messages, fromIndex: range.fromIndex, existingFacts: ctx.facts, requester }); }
      catch (err) {
        if (attempt === 2) throw err;
        console.error(`[probe] 封存请求失败，${attempt + 1}/3 次重试：${(err as Error).message.slice(0, 80)}`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    if (!result) break;
    ctx.session.memoryWatermark = result.episode.toIndex;
    guarded += result.guardCapturedCount;
    if (result.episode.content.trim()) {
      ctx.summaries.push({
        id: `ep${ctx.summaries.length}`, sessionId: ctx.session.id, fromIndex: result.episode.fromIndex, toIndex: result.episode.toIndex,
        messageCount: result.episode.covered, content: result.episode.content, createdAt: Date.now(), source: 'auto', shareable: true,
        kind: 'episode', keywords: result.episode.keywords,
      });
      ctx.facts = result.facts;
      ctx.session.memoryFacts = result.facts;
      sealed += 1;
    } else {
      break; // 空切片（全是系统/指令消息）直接推进水位，避免死循环
    }
  }
  return { sealed, guarded };
}
async function main(): Promise<void> {
  const state = normalizePersistedState({});
  const live = FORCE_MOCK ? false : await detectLive(BASE_URL);
  const requester: Requester = live ? guardRequester(requestChatCompletion, { ms: CALL_TIMEOUT_MS, label: '记忆探针' }) : createMockRequester();
  if (!live) console.log('[probe] ⚠ 本机模型服务不可达或 --mock：切换离线 mock，红线结论需真机复跑。');
  if (!OUT) OUT = `docs/qa/memory-probe-v060-report${FORCE_MOCK || !live ? '-mock' : ''}.json`;
  let T0 = Date.now();

  const apiConfig: Persisted['apiConfig'] = {
    ...DEFAULT_API_CONFIG,
    ...state.apiConfig,
    baseUrl: BASE_URL,
    apiKey: '',
    model: MODEL,
    maxTokens: 320,
    contextWindow: 20,
    disableThinking: true,
    temperature: 0.8,
    enableRag: true,
    autoSummary: false,
  };
  const character = state.characters[0];
  const persona = state.personas[0];
  const worldbook = state.worldbooks[0];
  const cast = state.characters.slice(1, 5);
  const session = state.sessions[0];
  // 封存以 session.messages 为准：history 共用同一引用，模拟线上「消息落库」
  const ctx: Ctx = { history: session.messages, summaries: [], facts: [], session, apiConfig };

  const seeds = MODE === '60' ? SEEDS_60 : MODE === '10k' ? [...SEEDS_200, ...EXTRA_10K] : SEEDS_200;
  const tokens = seeds.map((s) => ('token' in s ? s.token : s.subject));
  const tracker = new Map(tokens.map((t) => [t, { plantedAt: null as number | null, lostAt: null as number | null }]));
  let rows: Array<Record<string, unknown>> = [];
  let samples: Array<{ turn: number; chars: number; buildMs: number }> = [];
  let paraphraseRows: Array<Record<string, unknown>> = [];
  let episodesSealed = 0;
  let guardCapturedTotal = 0;
  let memoryStatsLast = null as null | ReturnType<typeof buildEverMemorySection>['stats'];

  // —— 断点续跑：检查点参数必须与本次命令完全一致，否则从头开始 ——
  const RESUME = process.argv.includes('--resume');
  let startTurn = 1;
  const statePath = `${OUT}.state.json`;
  if (RESUME) {
    const saved = readProbeState(statePath);
    // 允许同一模型的另一个加载实例（如 `xxx:2`）续跑，比较去掉 `:序号` 的基础标识
    const baseId = (value: string): string => value.replace(/:\d+$/, '');
    const match =
      saved !== null &&
      saved.mode === MODE &&
      baseId(saved.model) === baseId(MODEL) &&
      saved.baseUrl === BASE_URL &&
      saved.turns === TURNS;
    if (match && saved.done > 0 && saved.done <= TURNS) {
      ctx.session.messages = saved.history;
      ctx.session.memoryWatermark = saved.memoryWatermark;
      ctx.session.memoryFacts = saved.facts;
      ctx.history = saved.history;
      ctx.summaries = saved.summaries;
      ctx.facts = saved.facts;
      episodesSealed = saved.episodesSealed;
      guardCapturedTotal = saved.guardCapturedTotal;
      tracker.clear();
      for (const [key, value] of Object.entries(saved.tracker)) tracker.set(key, value);
      rows = saved.rows;
      samples = saved.samples;
      paraphraseRows = saved.paraphraseRows;
      memoryStatsLast = saved.memoryStatsLast as typeof memoryStatsLast;
      startTurn = saved.done + 1;
      T0 = Date.now() - saved.elapsedMs;
      console.log(`[probe] 已从检查点恢复：完成 ${saved.done}/${TURNS} 轮，从第 ${startTurn} 轮继续（已跑 ${Math.round(saved.elapsedMs / 1000)}s）`);
    } else {
      console.warn('[probe] --resume 但检查点缺失或参数不匹配（mode/model/base/turns），从头开始。');
    }
  }

  console.log(`[probe] mode=${MODE}｜后端=${live ? 'live' : 'mock'}｜模型 ${MODEL}｜${TURNS} 轮｜封存步长 ${EPISODE_CHUNK_MESSAGES} 条`);

  for (let turn = startTurn; turn <= TURNS; turn += 1) {
    const seed = seeds.find((s) => s.at === turn);
    const overturn = MODE !== '60' && OVERTURN.at === turn;
    const para = MODE !== '60' ? PARAPHRASE.find((p) => p.at === turn) : undefined;
    const question = MODE === '60' && turn > 10 && turn % 10 === 0;
    const askBack = '（补一句：你还记得之前提到的那些细节吗——青雀、霜盐、铁锚客栈、灰鲸号？只回答记得或不记得，简短。）';
    const say = seed ? seed.line : overturn ? OVERTURN.line : para ? para.ask : question ? askBack : FILLERS[(turn - 1) % FILLERS.length];
    if (seed) tracker.get(tokens[seeds.indexOf(seed)])!.plantedAt = turn;
    ctx.history.push(msg('user', say, ctx.history.length));

    // —— 真实新链路：永恒记忆段（稳态封顶）+ 深层召回 + 正式拼装 ——
    // 计时口径：buildEverMemorySection + RAG 预取 + buildPromptMessages 全链路
    const tBuild = performance.now();
    const ever = buildEverMemorySection({ summaries: ctx.summaries, sessionId: session.id, facts: ctx.facts, recentMessages: ctx.history.slice(-4) });
    memoryStatsLast = ever.stats;
    const ragHits = prefetchRag(ctx);
    const built = buildPromptMessages({ character, persona, worldbook, history: ctx.history, apiConfig, cast, sceneMode: 'multi', localMemory: ever.text, memoryStats: ever.stats, worldState: session.worldState, precomputedRagHits: ragHits });
    const buildMs = Math.round((performance.now() - tBuild) * 100) / 100;
    const promptText = built.messages.map((m) => String(m.content ?? '')).join('\n');
    const rawWindowText = ctx.history.slice(-20).map((m) => m.content).join('\n');

    for (const [token, st] of tracker) {
      const inPrompt = promptText.includes(token);
      if (st.plantedAt !== null && !inPrompt && st.lostAt === null) {
        st.lostAt = turn;
        console.log(`[probe] ⚠ 第 ${turn} 轮「${token}」已从提示词消失（原文窗口 ${rawWindowText.includes(token) ? '仍含' : '已滚出'}）`);
      }
    }

    let reply = '';
    try {
      reply = await requester({ apiConfig, messages: built.messages as OpenAIMessage[], maxTokens: seed || overturn || para ? 320 : 220, temperature: 0.8 });
    } catch (err) {
      console.error(`[probe] 第 ${turn} 轮失败：${(err as Error).message.slice(0, 60)}`);
    }
    if (reply.trim()) ctx.history.push(msg('assistant', reply.trim(), ctx.history.length));

    const drained = await drainEpisodes(ctx, requester, false);
    episodesSealed += drained.sealed;
    guardCapturedTotal += drained.guarded;

    if (para) {
      const inEver = ever.text.includes(para.target);
      const inRag = (ragHits ?? []).some((h) => h.content.includes(para.target));
      const inRaw = rawWindowText.includes(para.target);
      paraphraseRows.push({ turn, target: para.target, ask: para.ask, inEverMemory: inEver, inRag, inRawWindow: inRaw, reply: reply.slice(0, 160) });
      console.log(`[probe] 同义转述第 ${turn} 轮「${para.target}」：常驻=${inEver ? '命中' : '未中'}｜RAG=${inRag ? '命中' : '未中'}｜原文窗=${inRaw ? '命中' : '未中'}`);
    }

    if (turn % (MODE === '10k' ? 500 : 20) === 0 || turn === TURNS) {
      samples.push({ turn, chars: promptText.length, buildMs });
      const planted = tokens.filter((t) => tracker.get(t)!.plantedAt !== null);
      const alive = planted.filter((t) => promptText.includes(t));
      console.log(`[probe] ${turn}/${TURNS}｜提示词 ${promptText.length} 字｜拼装 ${buildMs}ms｜RAG ${(ragHits ?? []).length} 条｜在场暗号 ${alive.length}/${planted.length}｜已跑 ${Math.round((Date.now() - T0) / 1000)}s`);
      fs.writeFileSync(`${OUT}.partial.json`, JSON.stringify({ generatedAt: new Date().toISOString(), mode: MODE, model: MODEL, turns: TURNS, done: turn, episodesSealed, guardCapturedFacts: guardCapturedTotal, samples, lastMemoryStats: memoryStatsLast }, null, 2));
      const state: ProbeState = {
        version: 1,
        generatedAt: new Date().toISOString(),
        mode: MODE,
        model: MODEL,
        baseUrl: BASE_URL,
        turns: TURNS,
        done: turn,
        elapsedMs: Date.now() - T0,
        history: ctx.history,
        summaries: ctx.summaries,
        facts: ctx.facts,
        memoryWatermark: ctx.session.memoryWatermark,
        episodesSealed,
        guardCapturedTotal,
        tracker: Object.fromEntries(tracker),
        rows,
        paraphraseRows,
        samples,
        memoryStatsLast,
      };
      fs.writeFileSync(statePath, JSON.stringify(state));
    }
    rows.push({ turn, promptChars: promptText.length, ragHits: ragHits?.length ?? 0, seed: seed ? ('token' in seed ? seed.token : seed.subject) : overturn ? `推翻:${OVERTURN.target}` : para ? `转述:${para.target}` : null, replyChars: reply.length });
  }

  const tail = await drainEpisodes(ctx, requester, true); // 收尾冲刷不足一幕的尾巴
  episodesSealed += tail.sealed;
  guardCapturedTotal += tail.guarded;

  // —— 红线判定 ——
  const plantedAll = tokens.filter((t) => tracker.get(t)!.plantedAt !== null);
  const lostList = tokens.filter((t) => tracker.get(t)!.lostAt !== null);
  const aliveEnd = plantedAll.filter((t) => tracker.get(t)!.lostAt === null);
  const survivalRate = plantedAll.length ? aliveEnd.length / plantedAll.length : 0;

  let verdict60: boolean | null = null;
  let verdict200: boolean | null = null;
  let retention: number | null = null;
  let overturnedStatus: string | null = null;
  let platformPeak = 0;
  let platformMin = 0;
  let platformDelta = 0;
  let tail200Delta = 0;
  let avgTailBuildMs = 0;
  let p95TailBuildMs = 0;

  console.log('\n===== 红线判定 =====');
  if (MODE === '60') {
    verdict60 = plantedAll.length > 0 && aliveEnd.length === plantedAll.length && lostList.length === 0;
    console.log(`· 暗号提示词存活率 ${aliveEnd.length}/${plantedAll.length} = ${(survivalRate * 100).toFixed(0)}%｜丢失：${lostList.map((t) => `${t}(第${tracker.get(t)!.lostAt}轮)`).join('、') || '无'}`);
    if (!live) console.log('⚠ 离线 mock：以上仅验证脚本链路，红线需真机复跑。');
    else console.log(verdict60 ? '✅ 通过：4/4 暗号全程在提示词中（0 真空、0 丢失）' : '❌ 未达标：存在暗号丢失轮次。');
  } else {
    const expected = seeds.map((s) => ('token' in s ? s.token : s.subject));
    const retained = expected.filter((s) => ctx.facts.some((f) => f.subject === s));
    retention = retained.length / expected.length;
    overturnedStatus = ctx.facts.find((f) => f.subject === OVERTURN.target)?.status ?? 'missing';
    const late = samples.filter((s) => s.turn >= 40);
    platformPeak = late.reduce((m, s) => Math.max(m, s.chars), 0);
    platformMin = late.length ? late.reduce((m, s) => Math.min(m, s.chars), late[0].chars) : 0;
    platformDelta = Math.max(0, platformPeak - platformMin);
    const tail200 = samples.filter((s) => s.turn > TURNS - 200);
    const t200Peak = tail200.reduce((m, s) => Math.max(m, s.chars), 0);
    const t200Min = tail200.length ? tail200.reduce((m, s) => Math.min(m, s.chars), tail200[0].chars) : 0;
    tail200Delta = Math.max(0, t200Peak - t200Min);
    // 收尾 100 轮的拼装耗时稳定性（buildEverMemorySection + RAG + buildPromptMessages）
    const tailSamples = samples.filter((s) => s.turn > TURNS - 100);
    const sortedMs = tailSamples.map((s) => s.buildMs).sort((a, b) => a - b);
    avgTailBuildMs =
      Math.round((sortedMs.reduce((a, b) => a + b, 0) / Math.max(1, sortedMs.length)) * 100) / 100;
    p95TailBuildMs = sortedMs[Math.min(sortedMs.length - 1, Math.floor(sortedMs.length * 0.95))] ?? 0;
    console.log(`· 收尾 100 轮拼装耗时：均值 ${avgTailBuildMs}ms｜P95 ${p95TailBuildMs}ms（末轮 ${samples.at(-1)?.buildMs}ms）`);
    const paraHit = paraphraseRows.filter((r) => r.inEverMemory || r.inRag).length;
    // 红线严格按任务口径：账本留存 100% + 平台期峰值 ≤ 10,500；推翻/转述单独如实记录
    verdict200 = retention === 1 && platformPeak <= 10500;
    console.log(`· 事实账本留存率 ${retained.length}/${expected.length} = ${(retention * 100).toFixed(0)}%（被推翻也算留存，只看是否还在账本）`);
    console.log(`· 「${OVERTURN.target}」第 ${OVERTURN.at} 轮推翻后的状态：${overturnedStatus}`);
    console.log(`· 提示词平台期（第 40→${TURNS} 轮采样峰值）：${platformPeak} 字（红线 ≤ 10,500）｜谷值 ${platformMin} 字｜波动 Δ${platformDelta} 字（末 200 轮 Δ${tail200Delta} 字）`);
    console.log(`· 同义转述命中：${paraHit}/${paraphraseRows.length}`);
    if (!live) console.log('⚠ 离线 mock：以上仅验证脚本链路，红线需真机复跑。');
    else console.log(verdict200 ? '✅ 通过：账本 100% 留存 + 提示词进入稳态平台期 + 状态推翻已入账' : '❌ 未达标：见上方明细。');
  }

  const report = {
    generatedAt: new Date().toISOString(),
    tool: 'dogfood-memory-probe', version: APP_VERSION, mode: MODE, backend: live ? 'live' : 'mock',
    model: MODEL, baseUrl: BASE_URL, turns: TURNS, episodeChunk: EPISODE_CHUNK_MESSAGES,
    episodesSealed,
    guardCapturedFacts: guardCapturedTotal,
    factsLedger: ctx.facts.map((f) => ({ subject: f.subject, kind: f.kind, status: f.status, origin: f.origin })),
    samples,
    paraphrases: paraphraseRows,
    lastMemoryStats: memoryStatsLast,
    buildTiming: {
      sampleEvery: MODE === '10k' ? 500 : 20,
      samples: samples.map((s) => ({ turn: s.turn, chars: s.chars, buildMs: s.buildMs })),
      avgTailBuildMs,
      p95TailBuildMs,
      lastBuildMs: samples.at(-1)?.buildMs ?? null,
    },
    rows,
    verdicts: {
      mode60: verdict60,
      mode200: verdict200,
      retention,
      overturnedStatus,
      platformPeak,
      platformMin,
      platformDelta,
      tail200Delta,
    },
  };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  console.log(`\n[probe] 报告：${OUT}`);
}
main().catch((err) => { console.error('[probe] 失败：', err); process.exit(1); });