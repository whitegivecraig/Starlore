import test from 'node:test';
import assert from 'node:assert/strict';
import type { ApiConfig, Character, UserPersona, Worldbook } from '../src/types/index.ts';
import {
  ALL_SIDECAR_TASKS,
  isSidecarTaskEnabled,
  requestTaskChatCompletion,
  resolveSidecarApiConfig,
} from '../src/utils/sidecarClient.ts';
import {
  selectBudgetedWorldbookEntriesByTokens,
  trimHistoryByTokenBudget,
} from '../src/utils/contextBudget.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';

function makeBaseApiConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-main',
    model: 'main-big-model',
    temperature: 0.75,
    maxTokens: 1000,
    contextWindow: 20,
    systemDirective: '',
    ...overrides,
  };
}

test('sidecarClient: routes enabled task to sidecar model and respects task toggles', () => {
  const api = makeBaseApiConfig({
    sidecar: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:7b',
      tasks: {
        summary: true,
        cardRefine: false,
      },
    },
  });

  assert.equal(isSidecarTaskEnabled(api, 'summary'), true);
  assert.equal(isSidecarTaskEnabled(api, 'cardRefine'), false);
  assert.equal(isSidecarTaskEnabled(api, 'characterGen'), true);

  const resolvedSummary = resolveSidecarApiConfig(api, 'summary');
  assert.equal(resolvedSummary.usingSidecar, true);
  assert.equal(resolvedSummary.config.model, 'qwen2.5:7b');
  assert.equal(resolvedSummary.config.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(resolvedSummary.config.apiKey, 'sk-main');

  const resolvedRefine = resolveSidecarApiConfig(api, 'cardRefine');
  assert.equal(resolvedRefine.usingSidecar, false);
  assert.equal(resolvedRefine.config.model, 'main-big-model');
});

test('sidecarClient: falls back to primary model on sidecar failure unless aborted', async () => {
  const api = makeBaseApiConfig({
    sidecar: {
      enabled: true,
      model: 'sidecar-mini',
      fallbackToPrimary: true,
    },
  });

  const calledModels: string[] = [];
  const res = await requestTaskChatCompletion({
    apiConfig: api,
    task: 'summary',
    messages: [{ role: 'user', content: 'hi' }],
    requester: async ({ apiConfig }) => {
      calledModels.push(apiConfig.model);
      if (apiConfig.model === 'sidecar-mini') {
        throw new Error('connection refused');
      }
      return 'primary-ok';
    },
  });

  assert.equal(res, 'primary-ok');
  assert.deepEqual(calledModels, ['sidecar-mini', 'main-big-model']);

  // AbortError must not trigger fallback
  await assert.rejects(
    () =>
      requestTaskChatCompletion({
        apiConfig: api,
        task: 'summary',
        messages: [{ role: 'user', content: 'hi' }],
        requester: async () => {
          throw new DOMException('Aborted', 'AbortError');
        },
      }),
    (err: Error) => err.name === 'AbortError'
  );
});

test('sidecarClient: 内心独白可分流，且允许「失败即跳过」不回退主模型', async () => {
  const api = makeBaseApiConfig({
    sidecar: {
      enabled: true,
      model: 'sidecar-mini',
      fallbackToPrimary: true,
    },
  });

  assert.equal(ALL_SIDECAR_TASKS.includes('innerThought'), true);
  assert.equal(isSidecarTaskEnabled(api, 'innerThought'), true);

  const calledModels: string[] = [];
  await assert.rejects(
    () =>
      requestTaskChatCompletion({
        apiConfig: api,
        task: 'innerThought',
        messages: [{ role: 'user', content: 'hi' }],
        allowFallback: false,
        requester: async ({ apiConfig }) => {
          calledModels.push(apiConfig.model);
          throw new Error('sidecar down');
        },
      }),
    /sidecar down/
  );
  // 只打旁路一次：独白失败不能演变成主模型多等一轮
  assert.deepEqual(calledModels, ['sidecar-mini']);

  // 没配旁路时照常走主模型，allowFallback 不影响正常调用
  const plain = makeBaseApiConfig();
  const res = await requestTaskChatCompletion({
    apiConfig: plain,
    task: 'innerThought',
    messages: [{ role: 'user', content: 'hi' }],
    allowFallback: false,
    requester: async ({ apiConfig }) => `ok:${apiConfig.model}`,
  });
  assert.equal(res, 'ok:main-big-model');

  // 世界账本仍沿用开关：默认允许回退主模型
  const evolveModels: string[] = [];
  const evolve = await requestTaskChatCompletion({
    apiConfig: api,
    task: 'worldEvolve',
    messages: [{ role: 'user', content: 'hi' }],
    requester: async ({ apiConfig }) => {
      evolveModels.push(apiConfig.model);
      if (apiConfig.model === 'sidecar-mini') throw new Error('sidecar down');
      return 'primary-ok';
    },
  });
  assert.equal(evolve, 'primary-ok');
  assert.deepEqual(evolveModels, ['sidecar-mini', 'main-big-model']);
});

test('contextBudget (experimental token mode): knapsack prioritizes pinned & concise high-priority entries', () => {
  const entries = [
    {
      id: 'low-huge',
      title: '冗长低优设定',
      keywords: ['a'],
      alwaysActive: false,
      content: '这是一段很长很长的背景流水账'.repeat(60),
      enabled: true,
      order: 500,
    },
    {
      id: 'high-concise',
      title: '核心规则',
      keywords: ['b'],
      alwaysActive: false,
      content: '关键战斗规则：不能使用禁咒。',
      enabled: true,
      order: 10,
    },
    {
      id: 'pinned-always',
      title: '常驻世界法则',
      keywords: [],
      alwaysActive: true,
      content: '全员遵守时间法则。',
      enabled: true,
      order: 200,
    },
  ];

  const { kept, dropped } = selectBudgetedWorldbookEntriesByTokens(
    entries,
    120,
    0,
    false,
    (s) => s
  );
  const ids = kept.map((e) => e.id);
  assert.equal(ids.includes('pinned-always'), true);
  assert.equal(ids.includes('high-concise'), true);
  assert.equal(ids.includes('low-huge'), false);
  // 被预算裁掉的条目必须如实吐出来，透视器靠它告诉用户少了哪几条
  assert.deepEqual(dropped.map((e) => e.id), ['low-huge']);
});

test('contextBudget (experimental token mode): trimHistoryByTokenBudget keeps at least 2 messages', () => {
  const history = Array.from({ length: 6 }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `第${i + 1}条消息内容`.repeat(30),
  }));

  const { trimmedHistory, omittedHistory } = trimHistoryByTokenBudget({
    trimmedHistory: history,
    omittedHistory: [],
    maxInputTokens: 900,
    nonHistoryTokens: 500,
  });

  assert.equal(trimmedHistory.length >= 2, true);
  assert.equal(trimmedHistory.length + omittedHistory.length, 6);
  assert.equal(omittedHistory.length > 0, true);
});

test('promptBuilder: experimentalTokenBudget switches budgetMode to tokens and estimates tokens', () => {
  const char: Character = {
    id: 'c1',
    name: '莉娅',
    avatar: '',
    tagline: '观测者',
    personality: '冷静',
    scenario: '港湾',
    speakingStyle: '简练',
    firstMessage: '你好。',
    exampleDialogue: '',
    createdAt: 1,
  };
  const persona: UserPersona = {
    id: 'p1',
    name: '旅人',
    avatar: '',
    description: '路过',
  };
  const worldbook: Worldbook = {
    id: 'w1',
    name: '测试世界',
    description: '',
    globalLore: '世界观总纲内容',
    entries: [],
  };

  const defaultRes = buildPromptMessages({
    character: char,
    persona,
    worldbook,
    history: [{ id: 'm1', role: 'user', content: '你好', timestamp: 1 }],
    apiConfig: makeBaseApiConfig({ experimentalTokenBudget: false }),
  });
  assert.equal(defaultRes.budgetMode, 'chars');
  assert.equal(defaultRes.estimatedTokens > 0, true);

  const tokenRes = buildPromptMessages({
    character: char,
    persona,
    worldbook,
    history: [{ id: 'm1', role: 'user', content: '你好', timestamp: 1 }],
    apiConfig: makeBaseApiConfig({
      experimentalTokenBudget: true,
      maxPromptTokens: 4096,
      worldbookTokenBudget: 1200,
    }),
  });
  assert.equal(tokenRes.budgetMode, 'tokens');
  assert.equal(tokenRes.estimatedTokens > 0, true);
});
