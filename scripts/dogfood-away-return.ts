#!/usr/bin/env node
/**
 * 离队归队真机探针：验证「角色暂时离队 → 世界账本 pendingTasks → 提示词返程提醒 +
 * activeCast 提前唤醒 → 模型自然安排归来 → pendingTasksDone 核销」整条链路。
 * 用法：node scripts/dogfood-away-return.ts [--model qwen06b|--turns N|--mock|--out path]
 */
import fs from 'node:fs';
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { requestChatCompletion } from '../src/utils/llmClient.ts';
import { pickActiveCast } from '../src/utils/contextBudget.ts';
import { applyWorldStatePatch, type WorldLedger } from '../src/utils/worldState.ts';
import { hasWorldStatePatch, parseWorldStatePatch } from '../src/utils/worldEvolve.ts';
import { createWorldEvolver } from '../src/components/chat/generationHelpers.ts';
import { guardRequester } from './llmCallGuard.ts';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';
import type { Character, ChatMessage, OpenAIMessage } from '../src/types/index.ts';

type Persisted = ReturnType<typeof normalizePersistedState>;
function arg(name: string, fallback = ''): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const MODEL = arg('model', 'qwen06b');
const BASE_URL = arg('base', 'http://127.0.0.1:1234/v1');
const FORCE_MOCK = process.argv.includes('--mock');
const TURNS = Number(arg('turns', '12'));
let OUT = arg('out', '');
const AWAY = '阿岚';
const AWAY_HINT = /(阿岚.{0,20}(回|归|到|走进|赶来|现身|露面|出现|登场|赶回|折返))|((回|归)来?.{0,12}阿岚)/;

function mkChar(id: string, name: string, tagline: string): Character {
  return {
    id, name, avatar: '🙂', tagline, personality: `${name}是个有分寸的人。`,
    scenario: '雾港', speakingStyle: '简短、务实', firstMessage: '', exampleDialogue: '', createdAt: 0,
  };
}
function msg(role: 'user' | 'assistant', content: string, idx: number): ChatMessage {
  return { id: `m${idx}`, role, content, timestamp: Date.now() + idx };
}

async function detectLive(base: string): Promise<boolean> {
  try {
    const res = await fetch(`${base.replace(/\/$/, '')}/models`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch { return false; }
}
function createMockRequester(): typeof requestChatCompletion {
  let turn = 0;
  return async ({ messages }) => {
    const last = messages.slice(-1).map((m) => String(m.content ?? '')).join('\n');
    if (last.includes('"who"') || last.includes('pendingTasks')) {
      turn += 1;
      if (process.env.PROBE_DEBUG) console.error(`[mock] evolve#${turn} due?=${last.includes('身影')}`);
      if (last.includes('身影')) return '{"pendingTasksDone":["阿岚"]}';
      return '{"pendingTasksAdd":[{"who":"阿岚","task":"去北礁航道打探暗礁名录","due":"办完就回"}]}';
    }
    if (messages.some((m) => String(m.content ?? '').includes('出现了阿岚的身影'))) return '阿岚裹着海风走进客栈，把抄来的名录摊在桌上：幸不辱命。';
    return `阿岚收拾好行囊，冒着雨出了门。她说办完事就回来。`;
  };
}

async function main(): Promise<void> {
  const state = normalizePersistedState({});
  const live = FORCE_MOCK ? false : await detectLive(BASE_URL);
  // Node 脚本回退全局 fetch，真机请求自带总超时，避免本地服务假死拖垮探针
  const liveRequester = guardRequester(requestChatCompletion, {
    ms: Number(arg('call-timeout', '600000')),
    label: '离队探针',
  });
  const requester = live ? liveRequester : createMockRequester();
  if (!OUT) OUT = `docs/qa/dogfood-away-return-report${FORCE_MOCK || !live ? '-mock' : ''}.json`;

  const apiConfig: Persisted['apiConfig'] = {
    ...DEFAULT_API_CONFIG, ...state.apiConfig, baseUrl: BASE_URL, apiKey: '',
    model: MODEL, maxTokens: 320, contextWindow: 20, disableThinking: true,
    temperature: 0.8, enableRag: false, autoSummary: false,
  };
  const character = state.characters[0];
  const persona = state.personas[0];
  const worldbook = state.worldbooks[0];
  // 6 名配角 > MAX_ACTIVE_CAST(5)，迫使唤醒逻辑参与排序；阿岚登场序靠前但低于末位
  const cast = ['老周', '苏晴', '韩枫', '陆九', AWAY, '青禾'].map((n, i) =>
    mkChar(`c-${i}`, n, `${n}，雾港的旧识。`));
  const awayIdx = cast.findIndex((c) => c.name === AWAY);

  let ledger: WorldLedger = {};
  const session = state.sessions[0];
  const history: ChatMessage[] = [...session.messages];
  const evolver = createWorldEvolver({
    sessionId: session.id, lead: character, cast, get ledger() { return ledger; },
    updateWorldState: (_id, patch, opts) => { ledger = applyWorldStatePatch(ledger, patch, opts); },
  });

  const say = (turn: number): string => {
    if (turn === 1) return `阿岚，你这就动身去北礁航道，打探暗礁名录的下落——办完立刻回雾港码头找我，我在这儿等你。`;
    if (turn === 6) return `天刚亮，码头方向终于出现了阿岚的身影，看样子事情已经办完了。`;
    return [
      '雨越下越大，我回客栈喝了口热汤。', '檐下有人在低声争论，我没理会。',
      '我把湿外套挂在椅背上，想着还要等几天。', '夜里风大，灯塔的光忽明忽暗。',
      '我翻出旧海图，又把它塞了回去。', '码头上人来人往，没有我要等的消息。',
      '我在柜台前坐了很久。', '有人提起北礁近来不太平。',
    ][(turn - 2) % 8];
  };

  const rows: Array<Record<string, unknown>> = [];
  let taskAddedAt: number | null = null;
  let firstReturnAt: number | null = null;
  let doneAppliedAt: number | null = null;
  let wokenTurns = 0;
  let promptedTurns = 0;

  console.log(`[probe] 离队归队｜后端=${live ? 'live' : 'mock'}｜模型 ${MODEL}｜${TURNS} 轮`);
  for (let turn = 1; turn <= TURNS; turn += 1) {
    history.push(msg('user', say(turn), history.length));

    const built = buildPromptMessages({
      character, persona, worldbook, history, apiConfig, cast,
      sceneMode: 'multi', localMemory: '', worldState: ledger,
    });
    const promptText = built.messages.map((m) => String(m.content ?? '')).join('\n');
    const taskNames = (ledger.pendingTasks ?? []).map((t) => t.characterName);
    const awayPending = taskNames.includes(AWAY);
    const sectionOn = promptText.includes('【离队去向与返程约定】');
    if (awayPending) promptedTurns += sectionOn ? 1 : 0;

    const activeIds = pickActiveCast(cast, history.slice(-12), { kind: 'main', id: 'main' }, {
      presentCharacterIds: ledger.presentCharacterIds,
      pendingTaskCharacterIds: (ledger.pendingTasks ?? []).map((t) => t.characterId ?? '').filter(Boolean),
      pendingTaskCharacterNames: taskNames,
    }).map((c) => c.id);
    const woken = activeIds.includes(cast[awayIdx].id);
    if (awayPending && woken) wokenTurns += 1;

    let reply = '';
    try {
      reply = await requester({ apiConfig, messages: built.messages as OpenAIMessage[], maxTokens: 240, temperature: 0.8 });
    } catch (err) {
      console.error(`[probe] 第 ${turn} 轮主回复失败：${(err as Error).message.slice(0, 60)}`);
    }
    history.push(msg('assistant', reply.trim(), history.length));
    if (!firstReturnAt && turn > 1 && reply.includes(AWAY) && AWAY_HINT.test(reply)) firstReturnAt = turn;

    // 世界演化：真机走应用同款 createWorldEvolver（内含任务调用 + 解析 + 合并）；
    // mock 不发出任何网络请求，用同一套解析/合并函数跑确定性脚本。
    if (live) {
      if (process.env.PROBE_DEBUG) {
        try {
          const { buildWorldStatePatchPrompt } = await import('../src/utils/worldEvolve.ts');
          const prompt = buildWorldStatePatchPrompt({
            ledger,
            recentMessages: [
              ...history.slice(-6).map((m) => ({ role: m.role, content: m.content, speakerName: m.speakerName })),
              { role: 'assistant', content: reply },
            ],
            cast: [{ id: character.id, name: character.name }, ...cast.map((c) => ({ id: c.id, name: c.name }))],
          });
          const raw = await liveRequester({ apiConfig, messages: [{ role: 'user', content: prompt }], temperature: 0.2, maxTokens: 220 });
          console.error(`[diag] t${turn} world raw = ${raw.replace(/\s+/g, ' ').slice(0, 240)}`);
        } catch (err) {
          console.error(`[diag] t${turn} 失败：${(err as Error).message.slice(0, 60)}`);
        }
      }
      try {
        await evolver({ history, latestText: reply, signal: new AbortController().signal, config: apiConfig });
      } catch (err) {
        console.error(`[probe] 第 ${turn} 轮世界演化失败：${(err as Error).message.slice(0, 60)}`);
      }
    } else {
      const hasAway = (ledger.pendingTasks ?? []).some((t) => t.characterName === AWAY);
      const raw = !hasAway
        ? '{"pendingTasksAdd":[{"who":"阿岚","task":"去北礁航道打探暗礁名录","due":"办完就回"}]}'
        : reply.includes('走进客栈') ? '{"pendingTasksDone":["阿岚"]}' : '';
      const patch = parseWorldStatePatch(raw, cast.map((c) => ({ id: c.id, name: c.name })));
      if (hasWorldStatePatch(patch)) ledger = applyWorldStatePatch(ledger, patch, { replacePresent: true });
    }
    if (!taskAddedAt && (ledger.pendingTasks ?? []).some((t) => t.characterName === AWAY)) {
      taskAddedAt = turn;
      console.log(`[probe] 第 ${turn} 轮：世界账本新增离队待办「${AWAY}」= ${JSON.stringify(ledger.pendingTasks)}`);
    }
    if (taskAddedAt && !doneAppliedAt && !(ledger.pendingTasks ?? []).some((t) => t.characterName === AWAY)) {
      doneAppliedAt = turn;
      console.log(`[probe] 第 ${turn} 轮：离队待办已核销（pendingTasksDone 生效）`);
    }

    rows.push({
      turn, awayPending, sectionOn, woken, speakerLine: reply.slice(0, 120),
      present: ledger.presentCharacterIds ?? null, tasks: ledger.pendingTasks ?? null,
    });
    console.log(`[probe] ${turn}/${TURNS}｜待办=${awayPending ? '在' : '无'}｜提醒段=${sectionOn ? '在' : '无'}｜唤醒=${woken ? '是' : '否'}｜${reply.slice(0, 60).replace(/\n/g, ' ')}`);
  }

  const finalPromptHasSection = (() => {
    const built = buildPromptMessages({ character, persona, worldbook, history, apiConfig, cast, sceneMode: 'multi', localMemory: '', worldState: ledger });
    return built.messages.map((m) => String(m.content ?? '')).join('\n').includes('【离队去向与返程约定】');
  })();

  const verdict = {
    taskAdded: taskAddedAt !== null,
    reminderConsistent: taskAddedAt !== null && promptedTurns >= 1,
    wokenWhileAway: wokenTurns >= 1,
    returnedByModel: firstReturnAt !== null,
    doneApplied: doneAppliedAt !== null,
    reminderClearedAfterReturn: !finalPromptHasSection,
  };
  const pass = Object.values(verdict).every(Boolean);
  const report = {
    generatedAt: new Date().toISOString(), tool: 'dogfood-away-return', version: '0.6.0',
    backend: live ? 'live' : 'mock', model: MODEL, turns: TURNS, awayCharacter: AWAY,
    metrics: { taskAddedAt, firstReturnAt, doneAppliedAt, wokenTurns, promptedTurns, finalPromptHasSection },
    verdict, pass, rows,
  };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  console.log('\n===== 判定 =====');
  for (const [k, v] of Object.entries(verdict)) console.log(`· ${k}: ${v ? '✅' : '❌'}`);
  console.log(pass ? '✅ 通过：离队角色被记住、持续提醒、提前唤醒并自然归来、归来后核销。' : '❌ 未全部达标，见上。');
  console.log(`[probe] 报告：${OUT}`);
}
main().catch((err) => { console.error('[probe] 失败：', err); process.exit(1); });
