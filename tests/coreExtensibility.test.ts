import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiConfig, Character, MediaConfig, UserPersona } from '../src/types/index.ts';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';
import { createEventBus, type StarloreEvents } from '../src/utils/eventBus.ts';
import {
  CHAT_FIND_REQUEST_EVENT,
  installWorkbenchBridge,
  ROOM_DIRECTIVE_EVENT,
  TOGGLE_VIEW_EVENT,
  TURN_END_EVENT,
  eventBus,
} from '../src/utils/workbenchEvents.ts';
import {
  buildTurnPostHooks,
  createTurnPostHookRegistry,
  settleTurn,
  type TurnPostHookDeps,
} from '../src/components/chat/turnPipeline.ts';
import {
  DEFAULT_PROMPT_STAGES,
  SECTION_LABELS,
  buildPromptMessages,
  runPromptStages,
  type PromptStage,
} from '../src/utils/promptBuilder.ts';
import {
  LLM_PROTOCOL_ADAPTERS,
  extractNonStreamText,
  getProtocolAdapter,
  parseStreamChunkByProtocol,
} from '../src/utils/llmProtocols.ts';

// ── eventBus ───────────────────────────────────────────────────────────────

test('eventBus: on/once/unsubscribe/clear work without DOM and isolate errors', () => {
  const errors: Array<{ event: string; message: string }> = [];
  const bus = createEventBus<StarloreEvents>((err, event) => {
    errors.push({ event: String(event), message: err instanceof Error ? err.message : String(err) });
  });

  const seen: string[] = [];
  const offA = bus.on('session:changed', ({ sessionId }) => seen.push(`a:${sessionId}`));
  bus.on('session:changed', () => {
    throw new Error('boom');
  });
  bus.once('session:changed', ({ sessionId }) => seen.push(`once:${sessionId}`));
  // 同一函数重复订阅应各自独立退订
  const dup = ({ sessionId }: { sessionId: string }) => seen.push(`dup:${sessionId}`);
  const offDup1 = bus.on('session:changed', dup);
  bus.on('session:changed', dup);

  bus.emit('session:changed', { sessionId: 's1' });
  assert.deepEqual(seen, ['a:s1', 'once:s1', 'dup:s1', 'dup:s1']);
  assert.deepEqual(errors, [{ event: 'session:changed', message: 'boom' }]);

  offA();
  offDup1();
  seen.length = 0;
  bus.emit('session:changed', { sessionId: 's2' });
  assert.deepEqual(seen, ['dup:s2']);

  bus.clear('session:changed');
  assert.equal(bus.listenerCount('session:changed'), 0);
  bus.on('view:toggle', (v) => seen.push(v));
  bus.on('find:request', (q) => seen.push(q));
  bus.clear();
  assert.equal(bus.listenerCount('view:toggle'), 0);
  assert.equal(bus.listenerCount('find:request'), 0);
});

test('workbenchEvents: bridges window CustomEvent and eventBus bidirectionally without loops', () => {
  const target = new EventTarget();
  const teardown = installWorkbenchBridge(target);
  const fromWindow: unknown[] = [];
  const fromBus: unknown[] = [];
  const offBus = eventBus.on('turn:end', (d) => fromBus.push(d));
  const offView = eventBus.on('view:toggle', (v) => fromBus.push(v));
  const onDirective = (e: Event) => fromWindow.push((e as CustomEvent).detail);
  const onFind = (e: Event) => fromWindow.push((e as CustomEvent).detail);
  target.addEventListener(ROOM_DIRECTIVE_EVENT, onDirective);
  target.addEventListener(CHAT_FIND_REQUEST_EVENT, onFind);

  try {
    // window -> eventBus
    target.dispatchEvent(
      new CustomEvent(TURN_END_EVENT, {
        detail: { sessionId: 's', messageId: 'm', content: 'hi' },
      })
    );
    target.dispatchEvent(new CustomEvent(TOGGLE_VIEW_EVENT, { detail: 'graph' }));
    assert.equal(fromBus.length, 2);
    assert.deepEqual(fromBus[0], { sessionId: 's', messageId: 'm', content: 'hi' });
    assert.equal(fromBus[1], 'graph');

    // eventBus -> window
    eventBus.emit('room:directive', { text: '推进一幕', authorName: '旅人' });
    eventBus.emit('find:request', '酒馆');
    assert.deepEqual(fromWindow, [{ text: '推进一幕', authorName: '旅人' }, '酒馆']);

    // 幂等安装：重复调用不应产生双份投递
    installWorkbenchBridge(target);
    eventBus.emit('find:request', '再次');
    assert.equal(fromWindow.length, 3);
  } finally {
    offBus();
    offView();
    target.removeEventListener(ROOM_DIRECTIVE_EVENT, onDirective);
    target.removeEventListener(CHAT_FIND_REQUEST_EVENT, onFind);
    teardown();
  }
});

// ── TurnPostHookRegistry & settleTurn ──────────────────────────────────────

function makeTurnDeps(overrides: Partial<TurnPostHookDeps> = {}): TurnPostHookDeps {
  const mainCharacter = { id: 'char-main', name: '白苏苏' } as Character;
  const apiConfig = { autoCast: true, autoWorldState: false } as unknown as ApiConfig;
  return {
    sessionId: 's1',
    apiConfig,
    demoMode: true,
    isContinuation: false,
    mediaConfig: { voice: { autoRead: false } } as unknown as MediaConfig,
    signal: new AbortController().signal,
    history: [],
    effectiveApiConfig: apiConfig,
    activeCharacter: mainCharacter,
    sessionCast: [],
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

test('TurnPostHookRegistry: priority ordering, overwrite by id, unregister, error isolation', async () => {
  const registry = createTurnPostHookRegistry();
  const order: string[] = [];

  registry.register({ id: 'late', priority: 20, hook: () => { order.push('late'); } });
  const offThrow = registry.register({
    id: 'boom',
    priority: 10,
    hook: () => {
      order.push('boom');
      throw new Error('hook failed');
    },
  });
  registry.register({ id: 'early', priority: -5, hook: () => { order.push('early'); } });
  registry.register({ id: 'late', priority: 5, hook: () => { order.push('late-v2'); } });
  assert.deepEqual(registry.ids(), ['early', 'late', 'boom']);

  // settleTurn 透传 registry 与 extraHooks
  const extraOrder: string[] = [];
  await settleTurn({
    messageId: 'm1',
    raw: '风停了下来。',
    deps: makeTurnDeps(),
    registry,
    extraHooks: [
      () => { extraOrder.push('extra-1'); },
      () => { order.push('extra-2'); },
    ],
    updateMessageContent: () => {},
  });

  assert.deepEqual(order, ['early', 'late-v2', 'boom', 'extra-2']);
  assert.deepEqual(extraOrder, ['extra-1']);

  // 取消注册后不再触发
  offThrow();
  assert.equal(registry.unregister('early'), true);
  assert.equal(registry.unregister('missing'), false);
  assert.deepEqual(registry.ids(), ['late']);

  const hooks = buildTurnPostHooks(makeTurnDeps(), [], registry);
  assert.equal(hooks.length, 7);
});

// ── PromptStage 调度器 ──────────────────────────────────────────────────────

test('promptStages: runPromptStages sorts stably by order and default pipeline matches contract', () => {
  const log: string[] = [];
  const ctx = { log };
  const stages: PromptStage<typeof ctx>[] = [
    { id: 'c', order: 20, run: (c) => c.log.push('c') },
    { id: 'a1', order: 10, run: (c) => c.log.push('a1') },
    { id: 'b', run: (c) => c.log.push('b') }, // default order = 0
    { id: 'a2', order: 10, run: (c) => c.log.push('a2') },
  ];
  runPromptStages(stages, ctx);
  assert.deepEqual(log, ['b', 'a1', 'a2', 'c']);

  assert.ok(DEFAULT_PROMPT_STAGES.length >= 6);
  assert.equal(SECTION_LABELS.system_directive, '系统指令');
  assert.equal(SECTION_LABELS.chat_history, '对话历史');

  const character = {
    id: 'c1',
    name: '林晚',
    tagline: '钟表匠',
    personality: '冷静细腻',
    speakingStyle: '简短克制',
    scenario: '雨夜钟表铺',
    firstMessage: '欢迎来到 {{user}} 的夜晚。',
  } as Character;
  const persona = { id: 'p1', name: '旅人', description: '携带怀表' } as UserPersona;
  const result = buildPromptMessages({
    character,
    persona,
    history: [
      { id: 'm1', role: 'assistant', content: '雨声敲打着玻璃。', timestamp: 1 },
      { id: 'm2', role: 'user', content: '我的表停了。', timestamp: 2 },
    ],
    apiConfig: { ...DEFAULT_API_CONFIG, systemDirective: '保持沉浸叙述。' },
  });

  assert.ok(result.messages.some((m) => m.role === 'system' && m.content.includes('林晚')));
  assert.ok(result.messages.some((m) => m.role === 'user' && m.content === '我的表停了。'));
  assert.equal(result.breakdown.total.chars, result.estimatedChars);
  assert.equal(result.breakdown.total.tokens, result.estimatedTokens);
  assert.ok(result.breakdown.sections.some((s) => s.key === 'char_profile' && s.label === '角色档案'));
});

// ── LlmProtocolAdapter Map 表 ───────────────────────────────────────────────

test('llmProtocols: adapter Map covers openai/anthropic/gemini consistently', () => {
  assert.deepEqual([...LLM_PROTOCOL_ADAPTERS.keys()].sort(), ['anthropic', 'gemini', 'openai']);

  const openai = getProtocolAdapter('openai');
  const req = openai.buildRequest(
    { ...DEFAULT_API_CONFIG, apiKey: 'sk-test', model: 'gpt-4o-mini', topP: 0.9 },
    [{ role: 'user', content: 'hi' }],
    false,
    {
      maxTokens: 321,
      temperature: 0.4,
      applySampling: (body, cfg) => {
        if (cfg.topP) body.top_p = cfg.topP;
      },
    }
  );
  assert.equal(req.path, '/chat/completions');
  assert.equal(req.headers.Authorization, 'Bearer sk-test');
  assert.equal(req.body.max_tokens, 321);
  assert.equal(req.body.temperature, 0.4);
  assert.equal(req.body.top_p, 0.9);
  assert.equal(req.body.stream, false);

  const parsedChunk = openai.parseStreamChunk({
    choices: [{ delta: { content: '你好', reasoning_content: '思考' }, finish_reason: 'stop' }],
  });
  assert.deepEqual(parsedChunk, parseStreamChunkByProtocol('openai', {
    choices: [{ delta: { content: '你好', reasoning_content: '思考' }, finish_reason: 'stop' }],
  }));

  const anthropicData = { content: [{ type: 'text', text: 'ok' }], stop_reason: 'max_tokens' };
  assert.deepEqual(
    getProtocolAdapter('anthropic').extractNonStream(anthropicData),
    extractNonStreamText('anthropic', anthropicData)
  );
  assert.deepEqual(getProtocolAdapter('gemini').extractNonStream({
    candidates: [{ content: { parts: [{ text: 't', thought: true }, { text: 'ans' }] }, finishReason: 'MAX_TOKENS' }],
  }), { text: 'ans', finishReason: 'length' });
});
