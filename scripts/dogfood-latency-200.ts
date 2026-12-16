#!/usr/bin/env node
/**
 * 200 轮长剧情真实模型压测（Node 侧，走应用自己的提示词管线）
 *
 * 为什么不用浏览器跑：本机 LM Studio 在「同一时刻多个请求 + 长 prompt」时会进入
 * PROCESSINGPROMPT 长时间不返回（见 docs/qa/dogfood-200-2026-12-15.md 的界面侧记录）。
 * 这个脚本用**应用真实的拼装逻辑**（`normalizePersistedState` → `buildPromptMessages`
 * → `requestChatCompletion` → `summarizeSession`）串行跑 200 轮，把「长剧情下的提示词
 * 体积、拼装耗时、真实推理耗时、摘要增长」量化出来，作为与界面侧互证的证据。
 *
 * 用法（先启动 LM Studio 并加载模型）：
 *   node scripts/dogfood-latency-200.ts --turns 200 --model nemo12b
 */
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { requestChatCompletion } from '../src/utils/llmClient.ts';
import { summarizeSession } from '../src/utils/sessionMemory.ts';
import { guardRequester } from './llmCallGuard.ts';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';
import type { ChatMessage, OpenAIMessage, SessionSummary } from '../src/types/index.ts';

function arg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  return idx > 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const TURNS = Number(arg('turns', '200'));
const MODEL = arg('model', 'nemo12b');
const BASE_URL = arg('base', 'http://127.0.0.1:1234/v1');
const SUMMARY_EVERY = Number(arg('summary-every', '30'));

const PLAYER_LINES = [
  '我推开酒馆的木门，抖落肩上的雨水。',
  '“今晚有什么新鲜事吗？”我把铜币放在吧台上。',
  '我盯着壁炉边的陌生人看了很久，没有说话。',
  '外面的雨越下越大了，屋檐下有人在低声争论。',
  '我低声问老板：“最近是不是有人失踪了？”',
  '我抽出一张泛黄的纸，摊在桌上。',
  '我沿着码头慢慢走，留意脚下的水痕。',
  '“你为什么要帮我？”我盯着对方的眼睛。',
  '我在角落坐下，把兜帽压低。',
  '我握住剑柄，往声音传来的方向靠近。',
  '我翻看那本旧账簿，把可疑的条目记下来。',
  '“告诉我实话，我付得起代价。”',
  '我把湿透的外套挂在椅背上，点了杯热的。',
  '我敲了敲后门，等了三下才停下。',
  '我把灯芯调亮，观察墙上的刻痕。',
  '“如果我现在就走，你会拦我吗？”',
  '我在雨中站了一会儿，直到全身湿透。',
  '我把那枚旧戒指放在桌上的灯下。',
  '我听见甲板上传来脚步声，立刻屏住呼吸。',
  '我朝人群里那个戴兜帽的身影喊了一声。',
];

function msg(role: 'user' | 'assistant', content: string, idx: number): ChatMessage {
  return { id: `m${idx}`, role, content, timestamp: Date.now() + idx };
}

async function main() {
  const state = normalizePersistedState({});
  const apiConfig = {
    ...DEFAULT_API_CONFIG,
    ...state.apiConfig,
    baseUrl: BASE_URL,
    apiKey: '',
    model: MODEL,
    maxTokens: 320,
    contextWindow: 20,
    disableThinking: true,
    temperature: 0.8,
  };
  const character = state.characters[0];
  const persona = state.personas[0];
  const worldbook = state.worldbooks[0];
  const cast = state.characters.slice(1, 5);
  const session = state.sessions[0];
  const history: ChatMessage[] = [...session.messages];
  const summaries: SessionSummary[] = [];
  const rows: Array<Record<string, number>> = [];

  let coveredIndex = 0;
  // Node 脚本回退全局 fetch，必须自带单次调用超时，否则本地服务假死会永久挂住长跑批
  const requester = guardRequester(requestChatCompletion, {
    ms: Number(arg('call-timeout', '600000')),
    label: '延迟探针',
  });
  console.log(
    `[latency] 模型 ${MODEL} | 角色 ${character?.name} | 世界书「${worldbook?.name}」| 起始历史 ${history.length} 条`
  );

  for (let turn = 1; turn <= TURNS; turn += 1) {
    const line = PLAYER_LINES[(turn - 1) % PLAYER_LINES.length];
    history.push(msg('user', turn % 17 === 0 ? `${line}\n（第 ${turn} 轮：我想确认你还记得前面发生的事。）` : line, history.length));

    const t0 = performance.now();
    const built = buildPromptMessages({
      character,
      persona,
      worldbook,
      history,
      apiConfig,
      cast,
      sceneMode: 'multi',
      localMemory: summaries.map((s) => s.content).join('\n\n') || undefined,
      worldState: session.worldState,
    });
    const buildMs = performance.now() - t0;
    const promptChars = built.messages.reduce((n, m) => n + String(m.content ?? '').length, 0);

    const callStart = performance.now();
    let reply = '';
    let attempts = 0;
    // 本地模型偶发空回包 / 断流：重试一次再计入失败，避免把服务端抖动算成应用问题
    for (let attempt = 0; attempt < 2; attempt += 1) {
      attempts = attempt + 1;
      try {
        reply = await requester({
          apiConfig,
          messages: built.messages as OpenAIMessage[],
          maxTokens: 320,
          temperature: 0.8,
        });
      } catch (err) {
        reply = '';
        if (attempt === 1) {
          console.error(`[latency] 第 ${turn} 轮调用失败：${(err as Error).message.slice(0, 80)}`);
        }
      }
      if (reply.trim()) break;
    }
    const callMs = performance.now() - callStart;

    if (reply.trim()) {
      history.push(msg('assistant', reply.trim(), history.length));
    }

    // 每 30 条玩家发言做一次长期摘要（与应用里的自动总结阈值一致）
    if (turn % SUMMARY_EVERY === 0 && history.length - coveredIndex > 8) {
      const sStart = performance.now();
      try {
        const draft = await summarizeSession({
          apiConfig,
          session: { ...session, messages: history },
          character,
          cast,
          previousSummary: summaries[summaries.length - 1] ?? null,
          messages: history.slice(coveredIndex),
          fromIndex: coveredIndex,
          requester,
        });
        summaries.push({
          id: `sum-${summaries.length}`,
          sessionId: session.id,
          content: draft.content,
          fromIndex: draft.fromIndex,
          toIndex: draft.toIndex,
          createdAt: Date.now(),
        } as SessionSummary);
        coveredIndex = draft.toIndex;
        console.log(
          `[latency] 摘要 #${summaries.length}：覆盖 ${draft.fromIndex}–${draft.toIndex}，${draft.content.length} 字（${Math.round(performance.now() - sStart)}ms）${draft.truncated ? '（被截断）' : ''}`
        );
      } catch (err) {
        console.log(`[latency] 摘要失败：${(err as Error).message.slice(0, 60)}`);
      }
    }

    rows.push({
      turn,
      promptChars,
      buildMs: Math.round(buildMs * 10) / 10,
      callMs: Math.round(callMs),
      replyChars: reply.length,
      attempts,
      history: history.length,
    });

    if (turn % 10 === 0) {
      console.log(
        `[latency] ${turn}/${TURNS} 轮：提示词 ${promptChars} 字｜拼装 ${buildMs.toFixed(1)}ms｜生成 ${(callMs / 1000).toFixed(1)}s｜回复 ${reply.length} 字｜历史 ${history.length} 条`
      );
    }
  }

  const sorted = [...rows].map((r) => r.callMs).sort((a, b) => a - b);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  const buildSorted = [...rows].map((r) => r.buildMs).sort((a, b) => a - b);
  const buildPick = (p: number) => buildSorted[Math.min(buildSorted.length - 1, Math.floor(buildSorted.length * p))];
  const totalChars = history.reduce((n, m) => n + m.content.length, 0);
  const report = {
    generatedAt: new Date().toISOString(),
    model: MODEL,
    baseUrl: BASE_URL,
    turns: TURNS,
    messages: history.length,
    totalChars,
    summaries: summaries.length,
    promptChars: {
      first: rows[0]?.promptChars ?? 0,
      last: rows[rows.length - 1]?.promptChars ?? 0,
      max: Math.max(...rows.map((r) => r.promptChars)),
    },
    buildMs: { p50: buildPick(0.5), p90: buildPick(0.9), max: buildPick(1) },
    callMs: { p50: pick(0.5), p90: pick(0.9), max: pick(1) },
    rows,
  };
  const out = arg('out', 'docs/qa/dogfood-latency-report.json');
  await import('node:fs').then((fs) => fs.writeFileSync(out, JSON.stringify(report, null, 2)));

  console.log('\n===== 200 轮（Node 管线）结果 =====');
  console.log(`消息 ${report.messages} 条 / 正文 ${totalChars} 字 / 摘要 ${report.summaries} 条`);
  console.log(
    `提示词体积：首轮 ${report.promptChars.first} → 末轮 ${report.promptChars.last}（峰值 ${report.promptChars.max}）`
  );
  console.log(
    `拼装耗时：p50 ${report.buildMs.p50}ms / p90 ${report.buildMs.p90}ms / max ${report.buildMs.max}ms`
  );
  console.log(
    `单轮生成：p50 ${(report.callMs.p50 / 1000).toFixed(1)}s / p90 ${(report.callMs.p90 / 1000).toFixed(1)}s / max ${(report.callMs.max / 1000).toFixed(1)}s`
  );
  console.log(`报告：${out}`);
}

main().catch((err) => {
  console.error('[latency] 失败：', err);
  process.exit(1);
});