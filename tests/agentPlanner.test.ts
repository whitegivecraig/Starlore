import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiConfig, ChatSession, MediaConfig, Worldbook } from '../src/types/index.ts';
import { validatePlan, type WorkbenchState } from '../src/utils/agentWorkbench.ts';
import {
  buildPlannerSystemPrompt,
  parsePlanJson,
  planOnline,
} from '../src/utils/agentPlanner.ts';

const apiConfig = {
  temperature: 0.75,
  topP: 0.9,
  minP: 0.05,
  repetitionPenalty: 1.05,
  maxTokens: 1536,
  contextWindow: 20,
  maxPromptChars: 24000,
  worldbookBudget: 3600,
  maxPromptTokens: 8192,
  worldbookTokenBudget: 1800,
  autoRefineIdleMinutes: 2,
  autoRefineMessageThreshold: 16,
  autoSummaryMessages: 30,
  ragTopK: 3,
  experimentalTokenBudget: false,
  disableThinking: true,
  autoCast: true,
  autoRefineCards: false,
  autoSummary: false,
  enableRag: true,
  apiKey: 'sk-should-never-leak',
  baseUrl: 'https://api.example.com/v1',
  model: 'gpt-4o-mini',
  systemDirective: '',
  promptPreset: [],
} as unknown as ApiConfig;

const mediaConfig = {
  image: { stylePrompt: '', autoPrompt: true, size: '1024x1024', maxEdge: 768 },
  voice: { autoRead: false, autoFromCard: true, ttsSpeed: 1, ttsProvider: 'browser' },
} as unknown as MediaConfig;

const session = {
  id: 's1',
  title: '存档',
  characterId: 'c1',
  personaId: 'p1',
  sceneMode: 'multi',
  messages: [],
  updatedAt: 1,
} as unknown as ChatSession;

const state: WorkbenchState = {
  apiConfig,
  mediaConfig,
  textRules: [],
  worldbooks: [] as Worldbook[],
  session,
};

const ctx = {
  state,
  ui: { theme: 'dark' as const, enterKeyMode: 'send' as const },
  manualHits: [{ id: 'api-ctx', title: '上下文长度 / 温度', content: '温度 0~1.5，默认 0.75。' }],
};

// ───────────────────────────── 系统提示词 ─────────────────────────────

test('planner: 提示词字段清单与白名单同源', () => {
  const prompt = buildPlannerSystemPrompt(ctx);
  // 白名单里有的字段必须出现在提示词里
  for (const path of ['temperature', 'voice.ttsSpeed', 'plot.trpgPreset', 'enterKeyMode']) {
    assert.ok(prompt.includes(path), `提示词缺少字段 ${path}`);
  }
  // 黑名单字段不能作为可改字段出现
  assert.ok(!prompt.includes('- apiKey'), '提示词不应把 apiKey 列为可改字段');
  assert.ok(prompt.includes('绝不允许'), '提示词应写明安全约束');
});

test('planner: 提示词带上当前值与手册摘录', () => {
  const prompt = buildPlannerSystemPrompt(ctx);
  assert.ok(prompt.includes('temperature = 0.75'), '缺少当前值');
  assert.ok(prompt.includes('enterKeyMode = "send"'), '缺少 UI 偏好当前值');
  assert.ok(prompt.includes('【api-ctx】'), '缺少手册摘录');
  assert.ok(prompt.includes('plot.trpgPreset') && prompt.includes('"coc7"'), '缺少枚举候选');
});

test('planner: 仅本地生效字段在提示词里被标注', () => {
  const prompt = buildPlannerSystemPrompt(ctx);
  assert.ok(prompt.includes('仅本地服务生效'), '缺少 localOnly 标注');
});

test('planner: 无手册命中时不编造条目', () => {
  const prompt = buildPlannerSystemPrompt({ ...ctx, manualHits: [] });
  assert.ok(prompt.includes('本轮没有检索到相关手册条目'));
});

// ───────────────────────────── JSON 解析 ─────────────────────────────

test('planner: 解析裸 JSON、代码块包裹与前后废话', () => {
  const plan = { reply: '好', actions: [], citations: [] };
  assert.deepEqual(parsePlanJson(JSON.stringify(plan)), plan);
  assert.deepEqual(parsePlanJson('```json\n' + JSON.stringify(plan) + '\n```'), plan);
  assert.deepEqual(parsePlanJson('好的，结果如下：' + JSON.stringify(plan) + ' 以上。'), plan);
});

test('planner: 容忍尾随逗号', () => {
  const parsed = parsePlanJson('{"reply":"好","actions":[],}') as { reply: string };
  assert.equal(parsed.reply, '好');
});

test('planner: 无法解析时返回 null 而不是抛错', () => {
  assert.equal(parsePlanJson(''), null);
  assert.equal(parsePlanJson('完全不是 JSON'), null);
  assert.equal(parsePlanJson('{ 坏掉的 json'), null);
});

// ───────────────────────────── 在线规划（注入假请求器） ─────────────────────────────

test('planner: planOnline 把模型输出过一遍白名单', async () => {
  const originalFetch = globalThis.fetch;
  // requestChatCompletion 走 fetch；这里直接 stub 掉，避免真实网络
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: '帮你调高创意度',
                actions: [
                  { type: 'update_api_config', patch: { temperature: 1.2 } },
                  { type: 'update_api_config', patch: { apiKey: 'sk-hacked' } },
                ],
                citations: ['api-ctx'],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  try {
    const plan = await planOnline({ input: '更有想象力一点', apiConfig, ctx });
    assert.equal(plan.engine, 'online');
    assert.equal(plan.reply, '帮你调高创意度');
    assert.deepEqual(plan.citations, ['api-ctx']);
    assert.equal(plan.actions.length, 1, '非法的 apiKey 变更必须被剔除');
    assert.equal(plan.rejected.length, 1);
    assert.equal(plan.rejected[0].code, 'sensitive_field');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('planner: 模型输出无法解析时给出可读回复且不产生变更', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: '抱歉，我不太明白' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  try {
    const plan = await planOnline({ input: '随便', apiConfig, ctx });
    assert.equal(plan.actions.length, 0);
    assert.ok(plan.reply.includes('无法') || plan.reply.includes('可解析'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('planner: validatePlan 不因单条非法而丢弃整份计划', () => {
  const plan = validatePlan({
    reply: 'x',
    actions: [
      { type: 'update_ui_prefs', patch: { theme: 'light' } },
      { type: 'update_ui_prefs', patch: { theme: 'blue' } },
    ],
    citations: [],
  });
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.rejected.length, 1);
  assert.equal(plan.rejected[0].code, 'bad_enum');
});
