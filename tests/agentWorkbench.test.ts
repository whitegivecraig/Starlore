import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiConfig, ChatSession, MediaConfig, TextRule, Worldbook } from '../src/types/index.ts';
import {
  applyActions,
  captureSnapshot,
  createMemoryUiPrefs,
  filterActionsByExistingRefs,
  planOffline,
  revertSnapshot,
  validateAction,
  validatePlan,
  withResolvedWorldbookTarget,
  type AgentAction,
  type WorkbenchState,
} from '../src/utils/agentWorkbench.ts';

// ───────────────────────────── 测试夹具 ─────────────────────────────

const makeApiConfig = (over: Partial<ApiConfig> = {}): ApiConfig =>
  ({
    baseUrl: 'http://127.0.0.1:1234/v1',
    apiKey: 'sk-should-never-change',
    model: 'local-model',
    temperature: 0.75,
    topP: 0.9,
    minP: 0.05,
    repetitionPenalty: 1.05,
    maxTokens: 1536,
    contextWindow: 20,
    autoSummaryMessages: 30,
    ragTopK: 3,
    enableRag: true,
    systemDirective: 'sys',
    ...over,
  }) as ApiConfig;

const makeMediaConfig = (over: Partial<MediaConfig> = {}): MediaConfig =>
  ({
    image: {
      baseUrl: '',
      apiKey: 'img-secret',
      model: '',
      size: '1024x1024',
      stylePrompt: '默认画风',
      maxEdge: 768,
      autoPrompt: true,
    },
    voice: {
      ttsProvider: 'browser',
      ttsBaseUrl: '',
      ttsApiKey: 'tts-secret',
      ttsModel: 'tts-1',
      ttsVoice: '',
      ttsSpeed: 1,
      autoRead: false,
      autoFromCard: true,
      sttBaseUrl: '',
      sttApiKey: 'stt-secret',
      sttModel: 'whisper-1',
    },
    ...over,
  }) as MediaConfig;

const makeSession = (over: Partial<ChatSession> = {}): ChatSession =>
  ({
    id: 'sess-1',
    title: '测试存档',
    characterId: 'char-1',
    personaId: 'persona-1',
    messages: [],
    updatedAt: 0,
    ...over,
  }) as ChatSession;

const makeWorldbook = (over: Partial<Worldbook> = {}): Worldbook => ({
  id: 'wb-1',
  name: '测试世界书',
  description: '',
  globalLore: '',
  entries: [],
  ...over,
});

const makeState = (over: Partial<WorkbenchState> = {}): WorkbenchState => ({
  apiConfig: makeApiConfig(),
  mediaConfig: makeMediaConfig(),
  textRules: [] as TextRule[],
  worldbooks: [makeWorldbook()],
  session: makeSession(),
  ...over,
});

// ───────────────────────────── 1. 敏感字段硬黑名单 ─────────────────────────────

test('agentWorkbench: 含任一凭据字段的 Action 被整体拒绝（而非静默丢弃字段）', () => {
  const sensitive = [
    { type: 'update_api_config', patch: { apiKey: 'sk-evil' } },
    { type: 'update_media_config', patch: { 'voice.ttsApiKey': 'evil' } },
    { type: 'update_media_config', patch: { 'voice.sttApiKey': 'evil' } },
    { type: 'update_api_config', patch: { embeddingApiKey: 'evil' } },
    { type: 'update_api_config', patch: { proxyToken: 'evil' } },
    { type: 'update_media_config', patch: { 'image.apiKey': 'evil' } },
    { type: 'update_api_config', patch: { baseUrl: 'https://evil.example/v1' } },
    { type: 'update_media_config', patch: { 'voice.ttsBaseUrl': 'https://evil.example' } },
    { type: 'update_api_config', patch: { model: 'evil-model' } },
    { type: 'update_api_config', patch: { proxyUrl: 'https://evil.example' } },
    { type: 'update_api_config', patch: { syncRelayUrl: 'https://evil.example' } },
    { type: 'update_api_config', patch: { sidecar: { apiKey: 'evil' } } },
  ];
  for (const raw of sensitive) {
    const res = validateAction(raw);
    assert.equal(res.ok, false, `应当拒绝：${JSON.stringify(raw)}`);
    if (!res.ok) assert.equal(res.code, 'sensitive_field', JSON.stringify(raw));
  }
});

test('agentWorkbench: 合法字段与敏感字段混在同一 patch 时整条拒绝', () => {
  const res = validateAction({
    type: 'update_api_config',
    patch: { temperature: 1.2, apiKey: 'sk-evil' },
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, 'sensitive_field');
});

test('agentWorkbench: 敏感字段即使夹带在嵌套路径里也会被拒', () => {
  const res = validateAction({
    type: 'update_media_config',
    patch: { 'voice.ttsApiKey': 'x' },
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, 'sensitive_field');
});

// ───────────────────────────── 2. 白名单与类型校验 ─────────────────────────────

test('agentWorkbench: 不在白名单内的字段被拒绝', () => {
  const res = validateAction({ type: 'update_api_config', patch: { systemDirective: '越狱' } });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, 'unknown_field');
});

test('agentWorkbench: 未知 Action 类型被拒绝', () => {
  const res = validateAction({ type: 'delete_everything', patch: {} });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, 'unknown_action');
});

test('agentWorkbench: 畸形 Action 被拒绝', () => {
  for (const raw of [null, 42, 'str', [], { patch: {} }, { type: 'update_api_config' }, { type: 'update_api_config', patch: {} }]) {
    const res = validateAction(raw);
    assert.equal(res.ok, false, `应当拒绝：${JSON.stringify(raw)}`);
  }
});

test('agentWorkbench: 非法字段路径（含原型链关键字）被拒绝', () => {
  for (const path of ['__proto__', 'constructor.prototype', 'a..b', '1abc']) {
    const res = validateAction({ type: 'update_api_config', patch: { [path]: 1 } });
    assert.equal(res.ok, false, `应当拒绝路径：${path}`);
  }
});

test('agentWorkbench: 白名单查表不被原型链污染（回归）', () => {
  // specs 是普通对象：specs['constructor'] 会命中原型链而非 undefined，
  // 早期实现因此绕过「不在白名单」判断并在 coerceBySpec 里崩溃。
  for (const path of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
    const res = validateAction({ type: 'update_api_config', patch: { [path]: 1 } });
    assert.equal(res.ok, false, `应当拒绝：${path}`);
    if (!res.ok) {
      assert.ok(
        res.code === 'malformed_action' || res.code === 'unknown_field',
        `${path} 应报路径非法或不在白名单，实际 ${res.code}`
      );
    }
  }
});

test('agentWorkbench: 类型不符被拒绝', () => {
  const badNumber = validateAction({ type: 'update_api_config', patch: { temperature: '很热' } });
  assert.equal(badNumber.ok, false);
  if (!badNumber.ok) assert.equal(badNumber.code, 'bad_type');

  const badBool = validateAction({ type: 'update_api_config', patch: { autoSummary: 'yes' } });
  assert.equal(badBool.ok, false);
  if (!badBool.ok) assert.equal(badBool.code, 'bad_type');
});

test('agentWorkbench: 布尔值接受字符串 "true"/"false"', () => {
  const res = validateAction({ type: 'update_api_config', patch: { autoSummary: 'true' } });
  assert.equal(res.ok, true);
  if (res.ok) assert.deepEqual(res.action, { type: 'update_api_config', patch: { autoSummary: true } });
});

// ───────────────────────────── 3. 数值 clamp ─────────────────────────────

test('agentWorkbench: 越界数值夹到边界而非报错', () => {
  const cases: Array<[string, unknown, number]> = [
    ['temperature', 9, 1.5],
    ['temperature', -1, 0],
    ['topP', 5, 1],
    ['topP', 0.1, 0.5],
    ['minP', 1, 0.2],
    ['repetitionPenalty', 0.5, 1],
    ['maxTokens', 99999, 8192],
    ['maxTokens', 1, 128],
    ['contextWindow', 500, 100],
    ['maxPromptChars', 9999999, 200000],
    ['worldbookBudget', -5, 0],
    ['maxPromptTokens', 9999999, 128000],
    ['worldbookTokenBudget', 9999999, 32000],
    ['autoSummaryMessages', 1, 8],
    ['autoRefineIdleMinutes', 999, 15],
    ['autoRefineMessageThreshold', 1, 6],
  ];
  for (const [field, input, expected] of cases) {
    const res = validateAction({ type: 'update_api_config', patch: { [field]: input } });
    assert.equal(res.ok, true, `${field}=${input} 应当被夹取`);
    if (res.ok) {
      const patch = (res.action as { patch: Record<string, unknown> }).patch;
      assert.equal(patch[field], expected, `${field}=${input} 应夹到 ${expected}`);
    }
  }
});

test('agentWorkbench: 语速夹到 0.5~1.8', () => {
  const high = validateAction({ type: 'update_media_config', patch: { 'voice.ttsSpeed': 9 } });
  assert.equal(high.ok, true);
  if (high.ok) {
    assert.equal((high.action as { patch: Record<string, unknown> }).patch['voice.ttsSpeed'], 1.8);
  }
  const low = validateAction({ type: 'update_media_config', patch: { 'voice.ttsSpeed': 0.1 } });
  assert.equal(low.ok, true);
  if (low.ok) {
    assert.equal((low.action as { patch: Record<string, unknown> }).patch['voice.ttsSpeed'], 0.5);
  }
});

test('agentWorkbench: 整数字段会先取整再夹取', () => {
  const res = validateAction({ type: 'update_api_config', patch: { contextWindow: 20.7 } });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal((res.action as { patch: Record<string, unknown> }).patch.contextWindow, 21);
  }
});

test('agentWorkbench: NaN / Infinity 被拒绝而不是夹取', () => {
  for (const raw of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const res = validateAction({ type: 'update_api_config', patch: { temperature: raw } });
    assert.equal(res.ok, false, `应当拒绝 ${raw}`);
    if (!res.ok) assert.equal(res.code, 'bad_type');
  }
});

// ───────────────────────────── 4. 枚举校验 ─────────────────────────────

test('agentWorkbench: 非法枚举值被拒绝而非吸附', () => {
  const cases: Array<[unknown, string]> = [
    [{ type: 'update_api_config', patch: { ragTopK: 4 } }, 'ragTopK=4'],
    [{ type: 'update_session_settings', patch: { 'plot.trpgPreset': 'pathfinder' } }, 'trpgPreset'],
    [{ type: 'update_session_settings', patch: { 'plot.strictness': 'medium' } }, 'strictness'],
    [{ type: 'update_session_settings', patch: { sceneMode: 'duo' } }, 'sceneMode'],
    [{ type: 'update_ui_prefs', patch: { theme: 'sepia' } }, 'theme'],
    [{ type: 'update_ui_prefs', patch: { enterKeyMode: 'both' } }, 'enterKeyMode'],
    [{ type: 'update_media_config', patch: { 'voice.ttsProvider': 'elevenlabs' } }, 'ttsProvider'],
    [{ type: 'update_media_config', patch: { 'image.size': '2048x2048' } }, 'image.size'],
    [{ type: 'update_media_config', patch: { 'image.maxEdge': 900 } }, 'image.maxEdge'],
    [{ type: 'open_settings_tab', tab: 'nope' }, 'tab'],
    [{ type: 'toggle_view', view: 'gallery' }, 'view'],
  ];
  for (const [raw, name] of cases) {
    const res = validateAction(raw);
    assert.equal(res.ok, false, `应当拒绝：${name}`);
    if (!res.ok) assert.equal(res.code, 'bad_enum', name);
  }
});

test('agentWorkbench: 全部 11 个 SettingsTab 都被接受', () => {
  const tabs = [
    'characters', 'worldbooks', 'personas', 'plot', 'memory', 'preset',
    'text', 'api', 'media', 'extensions', 'sync',
  ];
  assert.equal(tabs.length, 11);
  for (const tab of tabs) {
    const res = validateAction({ type: 'open_settings_tab', tab });
    assert.equal(res.ok, true, `应当接受 tab：${tab}`);
  }
});

test('agentWorkbench: TRPG 预设 4 个值全部可用（含 custom）', () => {
  for (const preset of ['none', 'dnd5e', 'coc7', 'custom']) {
    const res = validateAction({
      type: 'update_session_settings',
      patch: { 'plot.trpgPreset': preset },
    });
    assert.equal(res.ok, true, `应当接受：${preset}`);
  }
});

test('agentWorkbench: ragTopK 只接受 1/2/3/5/8', () => {
  for (const n of [1, 2, 3, 5, 8]) {
    assert.equal(validateAction({ type: 'update_api_config', patch: { ragTopK: n } }).ok, true, String(n));
  }
});

// ───────────────────────────── 5. create_* 形状校验 ─────────────────────────────

test('agentWorkbench: create_text_rule 校验必填与正则语法', () => {
  const ok = validateAction({
    type: 'create_text_rule',
    rule: { name: '去口癖', find: '咱就是说', replace: '', isRegex: false },
  });
  assert.equal(ok.ok, true);

  const noFind = validateAction({ type: 'create_text_rule', rule: { find: '   ' } });
  assert.equal(noFind.ok, false);
  if (!noFind.ok) assert.equal(noFind.code, 'bad_shape');

  const badRegex = validateAction({
    type: 'create_text_rule',
    rule: { find: '([unclosed', isRegex: true },
  });
  assert.equal(badRegex.ok, false);
  if (!badRegex.ok) assert.equal(badRegex.code, 'bad_shape');

  const noRule = validateAction({ type: 'create_text_rule' });
  assert.equal(noRule.ok, false);
});

test('agentWorkbench: create_worldbook_entry 校验标题与正文', () => {
  const ok = validateAction({
    type: 'create_worldbook_entry',
    entry: { title: '星尘酒馆', keywords: ['酒馆', 42, ''], content: '位于三层的酒馆' },
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    const action = ok.action as { entry: { keywords: string[]; enabled: boolean; alwaysActive: boolean } };
    assert.deepEqual(action.entry.keywords, ['酒馆'], '非字符串与空串关键词应被剔除');
    assert.equal(action.entry.enabled, true);
    assert.equal(action.entry.alwaysActive, false);
  }

  for (const entry of [{ title: '', content: 'x' }, { title: 'x', content: '  ' }]) {
    const res = validateAction({ type: 'create_worldbook_entry', entry });
    assert.equal(res.ok, false, JSON.stringify(entry));
  }
});

// ───────────────────────────── 6. 计划校验 ─────────────────────────────

test('agentWorkbench: 单条非法不中断整份计划', () => {
  const plan = validatePlan({
    reply: '好的',
    citations: ['manual-1', 42],
    actions: [
      { type: 'update_api_config', patch: { temperature: 1.2 } },
      { type: 'update_api_config', patch: { apiKey: 'sk-evil' } },
      { type: 'update_ui_prefs', patch: { theme: 'light' } },
      { type: 'nope' },
    ],
  });
  assert.equal(plan.actions.length, 2, '合法项应保留');
  assert.equal(plan.rejected.length, 2, '非法项应进 rejected');
  assert.deepEqual(plan.citations, ['manual-1'], '非字符串引用应被过滤');
  assert.equal(plan.engine, 'online');
  assert.equal(plan.rejected[0].code, 'sensitive_field');
});

test('agentWorkbench: 非对象计划返回空计划而非抛错', () => {
  for (const raw of [null, undefined, 'x', 7]) {
    const plan = validatePlan(raw);
    assert.deepEqual(plan.actions, []);
    assert.deepEqual(plan.rejected, []);
  }
});

// ───────────────────────────── 7. 离线规则解析 ─────────────────────────────

test('agentWorkbench: 离线解析主题切换', () => {
  const dark = planOffline('把主题换成深色');
  assert.equal(dark.engine, 'offline');
  assert.equal(dark.actions.length, 1);
  assert.deepEqual(dark.actions[0], { type: 'update_ui_prefs', patch: { theme: 'dark' } });

  const light = planOffline('换成浅色模式');
  assert.deepEqual(light.actions[0], { type: 'update_ui_prefs', patch: { theme: 'light' } });
});

test('agentWorkbench: 离线解析回车行为', () => {
  const newline = planOffline('把回车改成换行');
  assert.deepEqual(newline.actions[0], { type: 'update_ui_prefs', patch: { enterKeyMode: 'newline' } });

  const send = planOffline('回车改成发送');
  assert.deepEqual(send.actions[0], { type: 'update_ui_prefs', patch: { enterKeyMode: 'send' } });
});

test('agentWorkbench: 离线解析自动朗读开关', () => {
  const on = planOffline('开启自动朗读');
  assert.deepEqual(on.actions[0], { type: 'update_media_config', patch: { 'voice.autoRead': true } });

  const off = planOffline('关闭自动朗读');
  assert.deepEqual(off.actions[0], { type: 'update_media_config', patch: { 'voice.autoRead': false } });
});

test('agentWorkbench: 离线解析跑团预设', () => {
  const coc = planOffline('切到 CoC 7 版跑团模式');
  assert.deepEqual(coc.actions[0], {
    type: 'update_session_settings',
    patch: { 'plot.trpgPreset': 'coc7' },
  });

  const dnd = planOffline('开启 DND 跑团');
  assert.deepEqual(dnd.actions[0], {
    type: 'update_session_settings',
    patch: { 'plot.trpgPreset': 'dnd5e' },
  });

  const off = planOffline('关闭跑团规则');
  assert.deepEqual(off.actions[0], {
    type: 'update_session_settings',
    patch: { 'plot.trpgPreset': 'none' },
  });
});

test('agentWorkbench: 离线解析设置页跳转与视图切换', () => {
  const tab = planOffline('打开世界书设置');
  assert.deepEqual(tab.actions[0], { type: 'open_settings_tab', tab: 'worldbooks' });

  const view = planOffline('打开故事图');
  assert.deepEqual(view.actions[0], { type: 'toggle_view', view: 'storyGraph' });
});

test('agentWorkbench: 离线一句话多意图全部识别', () => {
  const plan = planOffline('把回复调得更有想象力一点，开启自动朗读，把回车改成换行，切到 CoC 跑团');
  const types = plan.actions.map((a) => a.type);
  assert.ok(types.includes('update_media_config'), '应识别朗读');
  assert.ok(types.includes('update_ui_prefs'), '应识别回车');
  assert.ok(types.includes('update_session_settings'), '应识别跑团');
  assert.ok(plan.reply.length > 0);
});

test('agentWorkbench: 离线对相对调整不瞎猜', () => {
  const plan = planOffline('把回复调得更有想象力一点');
  assert.equal(plan.actions.length, 0, '相对调整需读当前值，离线不应猜');
  assert.match(plan.reply, /在线引擎/);
});

test('agentWorkbench: 离线无法识别时给出引导而非空回复', () => {
  const plan = planOffline('今天天气怎么样');
  assert.equal(plan.actions.length, 0);
  assert.ok(plan.reply.length > 0);

  const empty = planOffline('   ');
  assert.equal(empty.actions.length, 0);
  assert.ok(empty.reply.length > 0);
});

test('agentWorkbench: 离线检索手册并回填 citations', () => {
  const plan = planOffline('为什么世界书没触发？', {
    searchManual: () => [
      { id: 'manual-wb-1', title: '世界书未触发排查', content: '检查关键词与预算' },
    ],
  });
  assert.deepEqual(plan.citations, ['manual-wb-1']);
  assert.match(plan.reply, /世界书未触发排查/);
});

// ───────────────────────────── 8. 应用与变更预览 ─────────────────────────────

test('agentWorkbench: 应用变更产出「原值 → 新值」预览', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs({ theme: 'dark', enterKeyMode: 'send' });
  const actions: AgentAction[] = [
    { type: 'update_api_config', patch: { temperature: 1.2 } },
    { type: 'update_media_config', patch: { 'voice.autoRead': true } },
    { type: 'update_ui_prefs', patch: { theme: 'light' } },
  ];
  const res = applyActions(state, actions, ui);

  assert.equal(res.state.apiConfig.temperature, 1.2);
  assert.equal(res.state.mediaConfig.voice.autoRead, true);
  assert.deepEqual(ui.current(), { theme: 'light', enterKeyMode: 'send' });

  const byPath = new Map(res.changes.map((c) => [c.path, c]));
  assert.equal(byPath.get('temperature')?.from, 0.75);
  assert.equal(byPath.get('temperature')?.to, 1.2);
  assert.equal(byPath.get('voice.autoRead')?.from, false);
  assert.equal(byPath.get('theme')?.to, 'light');
});

test('agentWorkbench: 仅本地生效的字段在预览里被标出', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs();
  const res = applyActions(
    state,
    [{ type: 'update_api_config', patch: { minP: 0.1, temperature: 1 } }],
    ui
  );
  const minP = res.changes.find((c) => c.path === 'minP');
  assert.equal(minP?.localOnly, true);
  const temp = res.changes.find((c) => c.path === 'temperature');
  assert.equal(temp?.localOnly, undefined);
});

test('agentWorkbench: 应用不改动入参 state', () => {
  const state = makeState();
  const before = JSON.stringify(state);
  const ui = createMemoryUiPrefs();
  applyActions(
    state,
    [
      { type: 'update_api_config', patch: { temperature: 1.4 } },
      { type: 'update_session_settings', patch: { 'plot.enabled': true } },
    ],
    ui
  );
  assert.equal(JSON.stringify(state), before, '入参必须保持不变');
});

test('agentWorkbench: 值未变化的字段不进预览', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs({ theme: 'dark' });
  const res = applyActions(
    state,
    [
      { type: 'update_api_config', patch: { temperature: 0.75 } },
      { type: 'update_ui_prefs', patch: { theme: 'dark' } },
    ],
    ui
  );
  assert.equal(res.changes.length, 0);
});

test('agentWorkbench: 应用绝不触碰凭据字段', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs();
  const res = applyActions(state, [{ type: 'update_api_config', patch: { temperature: 1 } }], ui);
  assert.equal(res.state.apiConfig.apiKey, 'sk-should-never-change');
  assert.equal(res.state.mediaConfig.voice.ttsApiKey, 'tts-secret');
  assert.equal(res.state.mediaConfig.voice.sttApiKey, 'stt-secret');
  assert.equal(res.state.mediaConfig.image.apiKey, 'img-secret');
  assert.equal(res.state.apiConfig.baseUrl, 'http://127.0.0.1:1234/v1');
});

test('agentWorkbench: 导航意图与状态变更分离', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs();
  const res = applyActions(
    state,
    [
      { type: 'open_settings_tab', tab: 'memory' },
      { type: 'toggle_view', view: 'theater' },
    ],
    ui
  );
  assert.deepEqual(res.navigations, [
    { kind: 'settings_tab', target: 'memory' },
    { kind: 'view', target: 'theater' },
  ]);
  assert.equal(res.changes.length, 0);
});

test('agentWorkbench: 新建词条走 RMW，不改动原世界书对象', () => {
  const wb = makeWorldbook({ entries: [] });
  const state = makeState({ worldbooks: [wb], session: makeSession({ worldbookId: 'wb-1' }) });
  const ui = createMemoryUiPrefs();
  const res = applyActions(
    state,
    [
      {
        type: 'create_worldbook_entry',
        entry: { title: '星尘酒馆', keywords: ['酒馆'], content: '三层' },
      },
    ],
    ui
  );
  assert.equal(res.state.worldbooks[0].entries.length, 1);
  assert.equal(res.state.worldbooks[0].entries[0].title, '星尘酒馆');
  assert.equal(wb.entries.length, 0, '原世界书对象不应被改动');
});

test('agentWorkbench: 目标世界书不存在时不抛错', () => {
  const state = makeState({ session: makeSession({ worldbookId: 'wb-missing' }) });
  const ui = createMemoryUiPrefs();
  const res = applyActions(
    state,
    [{ type: 'create_worldbook_entry', entry: { title: 'x', content: 'y' } }],
    ui
  );
  assert.equal(res.state.worldbooks[0].entries.length, 0);
  assert.match(String(res.changes[0].to), /不存在/);
});

test('agentWorkbench: 新建正文规则走 RMW，撤销可完整还原顺序', () => {
  const existing: TextRule[] = [
    { id: 'r1', name: 'A', find: 'a', replace: '', isRegex: false, flags: 'g', enabled: true },
    { id: 'r2', name: 'B', find: 'b', replace: '', isRegex: false, flags: 'g', enabled: true },
  ];
  const state = makeState({ textRules: existing });
  const ui = createMemoryUiPrefs();
  const snapshot = captureSnapshot(state, ui);

  const applied = applyActions(
    state,
    [{ type: 'create_text_rule', rule: { name: 'C', find: 'c', replace: '', isRegex: false } }],
    ui
  );
  assert.equal(applied.state.textRules.length, 3);
  assert.deepEqual(
    applied.state.textRules.map((r) => r.name),
    ['A', 'B', 'C']
  );

  const reverted = revertSnapshot(snapshot, ui);
  assert.equal(reverted.textRules.length, 2);
  assert.deepEqual(
    reverted.textRules.map((r) => r.name),
    ['A', 'B'],
    '顺序必须完整还原'
  );
});

// ───────────────────────────── 9. 双层 Undo ─────────────────────────────

test('agentWorkbench: 快照 + 撤销还原 store 与 localStorage 两层', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs({ theme: 'dark', enterKeyMode: 'send' });
  const snapshot = captureSnapshot(state, ui);

  const applied = applyActions(
    state,
    [
      { type: 'update_api_config', patch: { temperature: 1.4, maxTokens: 4096 } },
      { type: 'update_media_config', patch: { 'voice.autoRead': true, 'voice.ttsSpeed': 1.5 } },
      { type: 'update_ui_prefs', patch: { theme: 'light', enterKeyMode: 'newline' } },
    ],
    ui
  );
  assert.equal(applied.state.apiConfig.temperature, 1.4);
  assert.deepEqual(ui.current(), { theme: 'light', enterKeyMode: 'newline' });

  const reverted = revertSnapshot(snapshot, ui);
  assert.equal(reverted.apiConfig.temperature, 0.75);
  assert.equal(reverted.apiConfig.maxTokens, 1536);
  assert.equal(reverted.mediaConfig.voice.autoRead, false);
  assert.equal(reverted.mediaConfig.voice.ttsSpeed, 1);
  assert.deepEqual(
    ui.current(),
    { theme: 'dark', enterKeyMode: 'send' },
    'UI 偏好必须一并回滚'
  );
});

test('agentWorkbench: worldbookId 区分 undefined（继承）与空串（不绑定）', () => {
  // 继承态：键根本不存在
  const inherited = makeSession();
  assert.equal(Object.prototype.hasOwnProperty.call(inherited, 'worldbookId'), false);

  const stateInherited = makeState({ session: inherited });
  const ui = createMemoryUiPrefs();
  const snap = captureSnapshot(stateInherited, ui);
  assert.equal(snap.worldbookIdKeyPresent, false);

  const applied = applyActions(
    stateInherited,
    [{ type: 'update_session_settings', patch: { worldbookId: '' } }],
    ui
  );
  assert.equal(applied.state.session.worldbookId, '');

  const reverted = revertSnapshot(snap, ui);
  assert.equal(
    Object.prototype.hasOwnProperty.call(reverted.session, 'worldbookId'),
    false,
    '撤销必须删掉键以恢复继承语义，不能留下空串'
  );
});

test('agentWorkbench: worldbookId 显式空串可原样还原', () => {
  const explicit = makeSession({ worldbookId: '' });
  const state = makeState({ session: explicit });
  const ui = createMemoryUiPrefs();
  const snap = captureSnapshot(state, ui);
  assert.equal(snap.worldbookIdKeyPresent, true);

  const applied = applyActions(
    state,
    [{ type: 'update_session_settings', patch: { worldbookId: 'wb-2' } }],
    ui
  );
  assert.equal(applied.state.session.worldbookId, 'wb-2');

  const reverted = revertSnapshot(snap, ui);
  assert.equal(reverted.session.worldbookId, '');
  assert.equal(Object.prototype.hasOwnProperty.call(reverted.session, 'worldbookId'), true);
});

test('agentWorkbench: 撤销不改动快照本身，可重复回滚', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs({ theme: 'dark' });
  const snap = captureSnapshot(state, ui);

  applyActions(state, [{ type: 'update_api_config', patch: { temperature: 1.4 } }], ui);
  const first = revertSnapshot(snap, ui);
  applyActions(state, [{ type: 'update_api_config', patch: { temperature: 0.2 } }], ui);
  const second = revertSnapshot(snap, ui);

  assert.equal(first.apiConfig.temperature, 0.75);
  assert.equal(second.apiConfig.temperature, 0.75);
  assert.equal(snap.apiConfig.temperature, 0.75, '快照不应被回滚动作污染');
});

test('agentWorkbench: 撤销恢复凭据字段原值（未被改写）', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs();
  const snap = captureSnapshot(state, ui);
  const applied = applyActions(state, [{ type: 'update_api_config', patch: { temperature: 1 } }], ui);
  const reverted = revertSnapshot(snap, ui);
  assert.equal(applied.state.apiConfig.apiKey, 'sk-should-never-change');
  assert.equal(reverted.apiConfig.apiKey, 'sk-should-never-change');
});

// ───────────────────────────── 10. 端到端闭环 ─────────────────────────────

test('agentWorkbench: 离线计划 → 校验 → 应用 → 撤销 全链路', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs({ theme: 'dark', enterKeyMode: 'send' });
  const snapshot = captureSnapshot(state, ui);

  const plan = planOffline('开启自动朗读，把回车改成换行，主题换成浅色，切到 CoC 跑团');
  assert.ok(plan.actions.length >= 4);

  const applied = applyActions(state, plan.actions, ui);
  assert.equal(applied.state.mediaConfig.voice.autoRead, true);
  assert.equal(applied.state.session.plot?.trpgPreset, 'coc7');
  assert.deepEqual(ui.current(), { theme: 'light', enterKeyMode: 'newline' });

  const reverted = revertSnapshot(snapshot, ui);
  assert.equal(reverted.mediaConfig.voice.autoRead, false);
  assert.equal(reverted.session.plot?.trpgPreset, undefined);
  assert.deepEqual(ui.current(), { theme: 'dark', enterKeyMode: 'send' });
});

test('agentWorkbench: 在线计划含越界与敏感项时，安全项照常生效', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs();
  const plan = validatePlan({
    reply: '已为你调整',
    citations: ['manual-api-1'],
    actions: [
      { type: 'update_api_config', patch: { temperature: 99 } },
      { type: 'update_api_config', patch: { apiKey: 'sk-evil' } },
      { type: 'update_media_config', patch: { 'voice.ttsSpeed': 0.1 } },
    ],
  });
  assert.equal(plan.actions.length, 2);
  assert.equal(plan.rejected.length, 1);

  const applied = applyActions(state, plan.actions, ui);
  assert.equal(applied.state.apiConfig.temperature, 1.5, '越界应夹到上限');
  assert.equal(applied.state.mediaConfig.voice.ttsSpeed, 0.5, '越界应夹到下限');
  assert.equal(applied.state.apiConfig.apiKey, 'sk-should-never-change', '凭据绝不可变');
});

// ───────────────────────────── 引用存在性 ─────────────────────────────

test('agentWorkbench: 引用不存在的面具 / 世界书时整条丢弃', () => {
  const refs = { personaIds: ['p1'], worldbookIds: ['wb1'] };
  const actions = [
    { type: 'update_session_settings', patch: { personaId: 'p1' } },
    { type: 'update_session_settings', patch: { personaId: 'ghost' } },
    { type: 'update_session_settings', patch: { worldbookId: 'wb-ghost' } },
    { type: 'update_session_settings', patch: { worldbookId: '' } },
    { type: 'create_worldbook_entry', worldbookId: 'wb-ghost', entry: { title: 't', content: 'c' } },
  ] as never;

  const { kept, dropped } = filterActionsByExistingRefs(actions, refs);
  assert.equal(kept.length, 2, '合法引用与「显式不绑定」都应保留');
  assert.equal(dropped.length, 3);
  assert.ok(dropped[0].reason.includes('面具不存在'));
  assert.ok(dropped[1].reason.includes('世界书不存在'));
});

test('agentWorkbench: 引用存在性校验不影响非引用类 Action', () => {
  const { kept, dropped } = filterActionsByExistingRefs(
    [{ type: 'update_ui_prefs', patch: { theme: 'light' } }] as never,
    { personaIds: [], worldbookIds: [] }
  );
  assert.equal(kept.length, 1);
  assert.equal(dropped.length, 0);
});

test('agentWorkbench: 未指定世界书时落到继承解析出的那一本', () => {
  const actions = [
    { type: 'create_worldbook_entry', entry: { title: 't', content: 'c' } },
    { type: 'create_worldbook_entry', worldbookId: 'wb-explicit', entry: { title: 't', content: 'c' } },
    { type: 'create_worldbook_entry', worldbookId: '', entry: { title: 't', content: 'c' } },
    { type: 'toggle_view', view: 'theater' },
  ] as never;

  const out = withResolvedWorldbookTarget(actions, 'wb-inherited') as Array<Record<string, unknown>>;
  assert.equal(out[0].worldbookId, 'wb-inherited');
  assert.equal(out[1].worldbookId, 'wb-explicit', '显式指定的不该被覆盖');
  assert.equal(out[2].worldbookId, 'wb-inherited', '空串视为未指定');
  assert.deepEqual(out[3], { type: 'toggle_view', view: 'theater' });
});
