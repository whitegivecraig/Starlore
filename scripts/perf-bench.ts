#!/usr/bin/env node
/**
 * 千楼长剧情性能基准（Performance Benchmark）— 纯 Node.js ESM，零第三方依赖
 *
 * 目的：给「超长剧本」这条主路径建立可量化的性能水位，防止后续改动把线性复杂度
 * 悄悄写成 O(N²)。合成存档完全由固定种子生成，多次运行输入完全一致，耗时只反映
 * 代码本身的变化，不随随机波动漂移。
 *
 * 负载规模（确定性合成）：
 *   - 1,000 条消息的单存档会话
 *   - 约 50 万字的世界书（300 条目 + 世界观总纲）
 *   - 20 位配角
 *   - 100 条长期摘要
 *
 * 覆盖 4 个热点函数：
 *   1. normalizePersistedState（含完整大存档校验）
 *   2. buildPromptMessages（世界书触发 + 记忆注入 + 预算裁剪）
 *   3. retrieveRelevantHistory（BM25 历史召回）
 *   4. computeSyncDelta（增量同步 diff）
 *
 * 红线断言刻意放宽（慢机器 / CI 上不会误报），但保留数量级余量：一旦出现
 * O(N²) 级退化，耗时会立刻越过红线并让进程以非零码退出。
 *
 * 用法：npm run bench:perf
 */
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { retrieveRelevantHistory } from '../src/utils/ragMemory.ts';
import { buildSyncManifest, computeSyncDelta } from '../src/utils/syncDelta.ts';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG } from '../src/data/presets.ts';
import type {
  ApiConfig,
  Character,
  ChatMessage,
  ChatSession,
  OpenAIMessage,
  SessionSummary,
  UserPersona,
  Worldbook,
  WorldbookEntry,
} from '../src/types/index.ts';

/* ------------------------------- 负载参数 ------------------------------- */

const MESSAGE_COUNT = 1_000;
const WORLD_ENTRY_COUNT = 300;
const CAST_COUNT = 20;
const SUMMARY_COUNT = 100;
/** 世界书总字数（含世界观总纲），目标约 50 万字符 */
const WORLD_TOTAL_CHARS = 500_000;
const GLOBAL_LORE_CHARS = 50_000;
const SEED = 20261214;

/* ------------------------------ 确定性生成 ------------------------------ */

/** mulberry32：固定种子的轻量 PRNG，保证每次运行合成出完全相同的存档 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const THEMES = [
  '星港', '潮汐', '灯塔', '旧巷', '雨夜', '铁轨', '温室', '图书馆', '钟楼', '码头',
  '山谷', '剧院', '花园', '档案馆', '天文台', '酒馆', '集市长街', '地下铁道', '玻璃花房', '边境哨站',
];
const OBJECTS = [
  '铜钥匙', '怀表', '信件', '地图', '留声机', '相片', '手提箱', '罗盘', '旧硬币', '笔记本',
  '望远镜', '烟斗', '徽章', '小提琴', '沙漏',
];
const ACTIONS = [
  '相遇', '告别', '寻找', '守护', '誓言', '追踪', '重逢', '抉择', '守候', '追寻',
  '铭记', '救赎', '约定',
];
const MOODS = ['安静', '紧张', '温柔', '惆怅', '雀跃', '凝重', '释然', '忐忑', '坚定', '迷茫'];

function pick<T>(list: readonly T[], rng: () => number): T {
  return list[Math.floor(rng() * list.length) % list.length] as T;
}

function makeSentence(rng: () => number): string {
  const theme = pick(THEMES, rng);
  const object = pick(OBJECTS, rng);
  const action = pick(ACTIONS, rng);
  const mood = pick(MOODS, rng);
  return (
    `${theme}的${object}旁，${action}让夜色变得${mood}；` +
    `风穿过旧日街角，把未说完的话吹向远方，而${theme}仍在原地等待。`
  );
}

/** 用同一个 PRNG 重复造句，直到达到目标字数 */
function makeBlock(rng: () => number, targetChars: number): string {
  let out = '';
  while (out.length < targetChars) out += makeSentence(rng);
  return out;
}

function makeKeywords(rng: () => number, count: number): string[] {
  const pool = [...THEMES, ...OBJECTS, ...ACTIONS];
  const set = new Set<string>();
  while (set.size < count) set.add(pick(pool, rng));
  return Array.from(set);
}

/* ------------------------------ 合成存档 ------------------------------ */

function makeCharacter(index: number, rng: () => number): Character {
  const name = index === 0 ? '林晚' : `配角${index}号·${pick(THEMES, rng)}`;
  return {
    id: `char-${index}`,
    name,
    avatar: '',
    tagline: `${name}是${pick(THEMES, rng)}里一位带着${pick(OBJECTS, rng)}的旅人。`,
    personality: makeSentence(rng),
    scenario: makeSentence(rng),
    speakingStyle: `说话${pick(MOODS, rng)}，习惯用短句收尾。`,
    firstMessage: `*${name}在${pick(THEMES, rng)}停下脚步，回头看向你。*`,
    exampleDialogue: makeSentence(rng),
    createdAt: 1_700_000_000_000 + index,
    origin: index === 0 ? 'manual' : 'story',
  };
}

function makePersona(): UserPersona {
  return {
    id: 'persona-player',
    name: '旅人',
    avatar: '',
    description: '一位带着旧地图穿越各座城市的旅人，习惯在夜里赶路。',
  };
}

function makeWorldbook(rng: () => number): Worldbook {
  const entries: WorldbookEntry[] = [];
  const entryChars = Math.floor((WORLD_TOTAL_CHARS - GLOBAL_LORE_CHARS) / WORLD_ENTRY_COUNT);
  for (let i = 0; i < WORLD_ENTRY_COUNT; i += 1) {
    const title = `设定条目 ${i + 1}·${pick(THEMES, rng)}`;
    entries.push({
      id: `wb-entry-${i}`,
      title,
      keywords: makeKeywords(rng, 3),
      alwaysActive: i % 10 === 0,
      content: makeBlock(rng, entryChars),
      enabled: true,
      order: i,
      probability: 100,
    });
  }
  return {
    id: 'wb-thousand',
    name: '千楼长卷·世界书',
    description: '用于压力测试的超大世界书。',
    globalLore: makeBlock(rng, GLOBAL_LORE_CHARS),
    entries,
  };
}

function makeMessages(rng: () => number, cast: Character[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (let i = 0; i < MESSAGE_COUNT; i += 1) {
    const role: ChatMessage['role'] =
      i === 0 ? 'assistant' : i % 2 === 0 ? 'user' : 'assistant';
    const castMember = i % 7 === 3 ? cast[(i % CAST_COUNT) + 1] : undefined;
    const body = makeSentence(rng);
    messages.push({
      id: `msg-${i}`,
      role,
      content: `${body}（第 ${i} 轮）`,
      timestamp: 1_700_000_000_000 + i * 1_000,
      personaId: role === 'user' ? 'persona-player' : undefined,
      speakerId: castMember?.id,
      speakerName: castMember?.name,
    });
  }
  return messages;
}

function makeSummaries(rng: () => number): SessionSummary[] {
  const out: SessionSummary[] = [];
  for (let i = 0; i < SUMMARY_COUNT; i += 1) {
    out.push({
      id: `sum-${i}`,
      sessionId: 'sess-main',
      fromIndex: i * 10,
      toIndex: i * 10 + 10,
      messageCount: MESSAGE_COUNT,
      content: `【第 ${i} 段长期摘要】${makeSentence(rng)}${makeSentence(rng)}`,
      createdAt: 1_700_000_000_000 + i,
      source: 'auto',
      shareable: i % 2 === 0,
    });
  }
  return out;
}

function makeApiConfig(): ApiConfig {
  return {
    ...DEFAULT_API_CONFIG,
    // 故意收紧上下文窗口，逼出「历史裁剪 + RAG 召回 + 世界书预算裁剪」全链路
    contextWindow: 64,
    maxPromptChars: 24_000,
    worldbookBudget: 3_600,
    enableRag: true,
    ragTopK: 5,
    autoCast: true,
    trackAffection: true,
  };
}

/* ------------------------------ 计时与断言 ------------------------------ */

interface BenchRow {
  label: string;
  medianMs: number;
  samples: number;
  redLineMs: number;
  passed: boolean;
}

async function measure(
  label: string,
  redLineMs: number,
  iterations: number,
  fn: () => void | Promise<void>,
): Promise<BenchRow> {
  await fn(); // 预热一次，不计入样本
  const samples: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const medianMs = samples[Math.floor(samples.length / 2)] ?? 0;
  return {
    label,
    medianMs,
    samples: samples.length,
    redLineMs,
    passed: medianMs <= redLineMs,
  };
}

function printTable(rows: BenchRow[]): void {
  const header = '指标';
  const cols = [
    { title: header, width: 44 },
    { title: '中位耗时(ms)', width: 14 },
    { title: '样本数', width: 8 },
    { title: '红线(ms)', width: 12 },
    { title: '结论', width: 8 },
  ];
  const line = (values: string[]) =>
    values.map((v, i) => v.padEnd(cols[i].width)).join(' ') + '\n';
  let out = '';
  out += line(cols.map((c) => c.title));
  out += line(cols.map((c) => '-'.repeat(c.width)));
  for (const row of rows) {
    out += line([
      row.label,
      row.medianMs.toFixed(1),
      String(row.samples),
      String(row.redLineMs),
      row.passed ? 'PASS' : 'FAIL',
    ]);
  }
  process.stdout.write(out);
}

/* -------------------------------- 主流程 -------------------------------- */

async function main(): Promise<void> {
  const rng = mulberry32(SEED);

  const mainCharacter = makeCharacter(0, rng);
  const cast = Array.from({ length: CAST_COUNT }, (_, i) => makeCharacter(i + 1, rng));
  const persona = makePersona();
  const worldbook = makeWorldbook(rng);
  const summaries = makeSummaries(rng);
  const messages = makeMessages(rng, cast);
  const apiConfig = makeApiConfig();

  const rawState = {
    characters: [mainCharacter, ...cast],
    worldbooks: [worldbook],
    personas: [persona],
    sessions: [
      {
        id: 'sess-main',
        title: '千楼长卷',
        characterId: mainCharacter.id,
        personaId: persona.id,
        worldbookId: worldbook.id,
        castIds: cast.map((c) => c.id),
        messages,
        updatedAt: Date.now(),
      } satisfies ChatSession,
    ],
    summaries,
    activeSessionId: 'sess-main',
    apiConfig,
    mediaConfig: DEFAULT_MEDIA_CONFIG,
    balance: null,
    textRules: [],
    extensions: [],
  };

  // 归一化一次作为「真实存档」基线，后续三个基准都复用同一份数据
  const state = normalizePersistedState(rawState);
  const session = state.sessions.find((s) => s.id === 'sess-main');
  if (!session) throw new Error('合成存档缺少 sess-main 会话');

  const localMemory = summaries.map((s) => s.content).join('\n');

  // BM25 召回：早期被裁掉的历史 vs 最近若干条查询
  const historyForRag: OpenAIMessage[] = session.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  const omittedForRag = historyForRag.slice(0, Math.max(0, historyForRag.length - 60));
  const queryForRag = historyForRag.slice(-60);

  // 增量同步：先造一份「上一版清单」，再改几条消息，确保 delta 非空
  const baseManifest = await buildSyncManifest(state, true);
  const mutatedState = {
    ...state,
    sessions: state.sessions.map((s, i) =>
      i === 0
        ? {
            ...s,
            messages: s.messages.map((m, j) =>
              j === 0 ? { ...m, content: `${m.content}（已修订）` } : m,
            ),
            updatedAt: s.updatedAt + 1,
          }
        : s,
    ),
  };

  const worldChars =
    worldbook.globalLore.length +
    worldbook.entries.reduce((sum, e) => sum + e.content.length, 0);

  console.log('千楼长剧情性能基准（合成存档，固定种子）');
  console.log(`节点：${process.version}　平台：${process.platform}/${process.arch}`);
  console.log(
    `负载：消息 ${session.messages.length} 条｜世界书 ${worldbook.entries.length} 条目 / ` +
      `${worldChars.toLocaleString('zh-CN')} 字｜配角 ${cast.length} 位｜长期摘要 ${summaries.length} 条\n`,
  );

  const rows: BenchRow[] = [];
  rows.push(
    await measure('normalizePersistedState（完整大存档校验）', 100, 5, () => {
      normalizePersistedState(rawState);
    }),
  );
  rows.push(
    await measure('buildPromptMessages（触发+记忆+预算裁剪）', 1_500, 5, () => {
      buildPromptMessages({
        character: mainCharacter,
        persona,
        worldbook,
        history: session.messages,
        apiConfig,
        cast,
        allowNewCast: true,
        localMemory,
        trackAffection: true,
      });
    }),
  );
  rows.push(
    await measure('retrieveRelevantHistory（BM25 历史召回）', 400, 5, () => {
      retrieveRelevantHistory(omittedForRag, queryForRag, 5);
    }),
  );
  rows.push(
    await measure('computeSyncDelta（增量同步 diff）', 1_000, 5, async () => {
      await computeSyncDelta(mutatedState, baseManifest, true);
    }),
  );

  printTable(rows);

  const failed = rows.filter((r) => !r.passed);
  if (failed.length > 0) {
    console.error(`\n✗ ${failed.length} 项基准越过红线，疑似出现复杂度退化。`);
    process.exit(1);
  }
  console.log('\n✓ 全部基准在红线内通过。');
}

main().catch((err) => {
  console.error('✗ 基准脚本运行失败：', err instanceof Error ? err.message : String(err));
  process.exit(2);
});
