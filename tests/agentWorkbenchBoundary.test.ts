import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiConfig, ChatSession, MediaConfig, TextRule, Worldbook } from '../src/types/index.ts';
import {
  applyActions,
  captureSnapshot,
  createMemoryUiPrefs,
  describeAction,
  filterActionsByExistingRefs,
  listFieldSpecs,
  planOffline,
  revertSnapshot,
  validateAction,
  validatePlan,
  withResolvedWorldbookTarget,
  type AgentAction,
  type WorkbenchState,
} from '../src/utils/agentWorkbench.ts';
import { parsePlanJson, buildPlannerSystemPrompt } from '../src/utils/agentPlanner.ts';
import {
  hasNestedQuantifier,
  ruleError,
  makeRule,
  RULE_TEMPLATES,
  MAX_RULE_FIND_CHARS,
} from '../src/utils/regexRules.ts';

// ───────────────────────────── 夹具 ─────────────────────────────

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
    maxPromptChars: 24000,
    worldbookBudget: 3600,
    maxPromptTokens: 8192,
    worldbookTokenBudget: 1800,
    autoRefineIdleMinutes: 2,
    autoRefineMessageThreshold: 16,
    autoSummaryMessages: 30,
    ragTopK: 3,
    enableRag: true,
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
      ttsSpeed: 1,
      autoRead: false,
      autoFromCard: true,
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

/** 取校验通过后的 patch 值 */
const patchOf = (raw: unknown): Record<string, unknown> => {
  const res = validateAction(raw);
  assert.equal(res.ok, true, `应当通过：${JSON.stringify(raw)}`);
  return (res as { action: { patch: Record<string, unknown> } }).action.patch;
};

const codeOf = (raw: unknown): string => {
  const res = validateAction(raw);
  assert.equal(res.ok, false, `应当拒绝：${JSON.stringify(raw)}`);
  return (res as { code: string }).code;
};

// ═════════════════════ 1. 数值解析边界 ═════════════════════

test('边界: 数字字段接受字符串数字（模型常输出字符串）', () => {
  assert.equal(patchOf({ type: 'update_api_config', patch: { temperature: '1.2' } }).temperature, 1.2);
  assert.equal(patchOf({ type: 'update_api_config', patch: { temperature: ' 1.2 ' } }).temperature, 1.2);
  assert.equal(patchOf({ type: 'update_api_config', patch: { maxTokens: '4096' } }).maxTokens, 4096);
});

test('边界: 纯空白字符串不被当成 0', () => {
  // Number('  ') === 0，若不拦截会把「没填」当成「设成 0」
  assert.equal(codeOf({ type: 'update_api_config', patch: { temperature: '   ' } }), 'bad_type');
  assert.equal(codeOf({ type: 'update_api_config', patch: { temperature: '\n\t' } }), 'bad_type');
});

test('边界: 非十进制与非有限字符串数字被拒或被夹取', () => {
  // 十六进制会被 Number 接受，夹到上限
  assert.equal(patchOf({ type: 'update_api_config', patch: { temperature: '0x10' } }).temperature, 1.5);
  // 溢出成 Infinity / NaN 的一律拒绝，不能夹取
  for (const bad of ['1e400', 'Infinity', '-Infinity', 'NaN', '1_000', '１２', 'abc']) {
    assert.equal(codeOf({ type: 'update_api_config', patch: { temperature: bad } }), 'bad_type', bad);
  }
});

test('边界: 非数字类型一律拒绝（布尔 / null / 数组 / 对象）', () => {
  for (const bad of [true, false, null, undefined, [1], [1, 2], {}, { valueOf: 1 }]) {
    assert.equal(
      codeOf({ type: 'update_api_config', patch: { temperature: bad } }),
      'bad_type',
      JSON.stringify(bad)
    );
  }
});

test('边界: 整数先取整再夹取，且 -0 归一化为 0', () => {
  // Math.round(-0.4) === -0，而 -0 < 0 为 false，夹取对 -0 无效
  const zeroMin = patchOf({ type: 'update_api_config', patch: { maxPromptChars: -0.4 } });
  assert.ok(Object.is(zeroMin.maxPromptChars, 0), `应为 +0，实际 ${Object.is(zeroMin.maxPromptChars as number, -0) ? '-0' : '0'}`);

  assert.equal(patchOf({ type: 'update_api_config', patch: { contextWindow: 20.5 } }).contextWindow, 21);
  assert.equal(patchOf({ type: 'update_api_config', patch: { contextWindow: 20.4 } }).contextWindow, 20);
  // 取整后越界仍要夹住
  assert.equal(patchOf({ type: 'update_api_config', patch: { maxTokens: 127.4 } }).maxTokens, 128);
  assert.equal(patchOf({ type: 'update_api_config', patch: { maxTokens: 8192.6 } }).maxTokens, 8192);
});

test('边界: 每个数值字段的上下界都被夹住（不报错）', () => {
  const bounds: Array<[string, number, number]> = [
    ['temperature', 0, 1.5],
    ['topP', 0.5, 1],
    ['minP', 0, 0.2],
    ['repetitionPenalty', 1, 1.3],
    ['maxTokens', 128, 8192],
    ['contextWindow', 4, 100],
    ['maxPromptChars', 0, 200000],
    ['worldbookBudget', 0, 50000],
    ['maxPromptTokens', 0, 128000],
    ['worldbookTokenBudget', 0, 32000],
    ['autoRefineIdleMinutes', 1, 15],
    ['autoRefineMessageThreshold', 6, 60],
    ['autoSummaryMessages', 8, 120],
  ];
  for (const [field, min, max] of bounds) {
    const lo = patchOf({ type: 'update_api_config', patch: { [field]: min - 1000 } })[field];
    const hi = patchOf({ type: 'update_api_config', patch: { [field]: max + 1000 } })[field];
    assert.equal(lo, min, `${field} 下界`);
    assert.equal(hi, max, `${field} 上界`);
    // 边界值本身必须原样通过
    assert.equal(patchOf({ type: 'update_api_config', patch: { [field]: min } })[field], min);
    assert.equal(patchOf({ type: 'update_api_config', patch: { [field]: max } })[field], max);
  }
});

// ═════════════════════ 2. 枚举 / 布尔 / 字符串边界 ═════════════════════

test('边界: 枚举严格区分类型，不做吸附也不做字符串转换', () => {
  // 数字型枚举收到字符串必须拒绝：猜错意图比拒绝更危险
  assert.equal(codeOf({ type: 'update_api_config', patch: { ragTopK: '3' } }), 'bad_enum');
  assert.equal(codeOf({ type: 'update_media_config', patch: { 'image.maxEdge': '768' } }), 'bad_enum');
  // 大小写敏感
  assert.equal(codeOf({ type: 'update_ui_prefs', patch: { theme: 'DARK' } }), 'bad_enum');
  assert.equal(codeOf({ type: 'update_session_settings', patch: { 'plot.trpgPreset': 'COC7' } }), 'bad_enum');
  // 3.0 与 3 是同一个数，应通过
  assert.equal(patchOf({ type: 'update_api_config', patch: { ragTopK: 3.0 } }).ragTopK, 3);
  // 枚举不接受 undefined / null
  assert.equal(codeOf({ type: 'update_api_config', patch: { ragTopK: undefined } }), 'bad_enum');
  assert.equal(codeOf({ type: 'update_api_config', patch: { ragTopK: null } }), 'bad_enum');
});

test('边界: 布尔只接受 true/false 与 "true"/"false"', () => {
  assert.equal(patchOf({ type: 'update_api_config', patch: { autoSummary: 'true' } }).autoSummary, true);
  assert.equal(patchOf({ type: 'update_api_config', patch: { autoSummary: 'false' } }).autoSummary, false);
  for (const bad of [1, 0, 'TRUE', 'True', 'yes', 'on', null, undefined, [], {}]) {
    assert.equal(
      codeOf({ type: 'update_api_config', patch: { autoSummary: bad } }),
      'bad_type',
      JSON.stringify(bad)
    );
  }
});

test('边界: 字符串字段按 maxLength 截断而非拒绝', () => {
  const long = '画'.repeat(2001);
  const style = patchOf({ type: 'update_media_config', patch: { 'image.stylePrompt': long } });
  assert.equal((style['image.stylePrompt'] as string).length, 2000);

  const id = patchOf({ type: 'update_session_settings', patch: { worldbookId: 'x'.repeat(201) } });
  assert.equal((id.worldbookId as string).length, 200);

  // 非字符串拒绝
  for (const bad of [123, null, true, [], {}]) {
    assert.equal(
      codeOf({ type: 'update_session_settings', patch: { worldbookId: bad } }),
      'bad_type',
      JSON.stringify(bad)
    );
  }
  // 空串合法：显式不绑定
  assert.equal(patchOf({ type: 'update_session_settings', patch: { worldbookId: '' } }).worldbookId, '');
});

// ═════════════════════ 3. 路径与原型链边界 ═════════════════════

test('边界: 非法路径形态一律拒绝', () => {
  const bad = ['', 'a.', '.a', 'a..b', 'a b', 'a-b', '温度', '1abc', 'a/b', 'a[0]', 'a$b', ' a', 'a '];
  for (const path of bad) {
    const code = codeOf({ type: 'update_api_config', patch: { [path]: 1 } });
    assert.equal(code, 'malformed_action', `路径 ${JSON.stringify(path)} 应报 malformed_action，实际 ${code}`);
  }
});

test('边界: 语法合法但不在白名单的深层路径报 unknown_field', () => {
  assert.equal(codeOf({ type: 'update_api_config', patch: { 'a.b.c.d': 1 } }), 'unknown_field');
  assert.equal(codeOf({ type: 'update_api_config', patch: { 'voice.ttsSpeed': 1 } }), 'unknown_field');
  assert.equal(codeOf({ type: 'update_media_config', patch: { temperature: 1 } }), 'unknown_field');
});

test('边界: 原型链关键字在四张规格表上都被拦', () => {
  const keys = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf'];
  for (const scope of ['update_api_config', 'update_media_config', 'update_session_settings', 'update_ui_prefs']) {
    for (const key of keys) {
      const res = validateAction({ type: scope, patch: { [key]: 1 } });
      assert.equal(res.ok, false, `${scope}.${key} 必须被拒`);
    }
  }
});

test('边界: JSON.parse 造出的自有 __proto__ 键同样被拦', () => {
  // JSON.parse('{"__proto__":{...}}') 会造出「自有属性」而非设置原型，必须单独验证
  const patch = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
  assert.equal(Object.prototype.hasOwnProperty.call(patch, '__proto__'), true);
  const res = validateAction({ type: 'update_api_config', patch });
  assert.equal(res.ok, false);
  assert.equal(({} as Record<string, unknown>).polluted, undefined, 'Object.prototype 不得被污染');
});

test('边界: 敏感字段的大小写变体与嵌套形态', () => {
  const sensitive = [
    { type: 'update_api_config', patch: { apiKey: 'x' } },
    { type: 'update_media_config', patch: { 'voice.ttsApiKey': 'x' } },
    { type: 'update_media_config', patch: { 'voice.sttApiKey': 'x' } },
    { type: 'update_media_config', patch: { 'image.apiKey': 'x' } },
    { type: 'update_api_config', patch: { embeddingApiKey: 'x' } },
    { type: 'update_api_config', patch: { baseUrl: 'x' } },
    { type: 'update_media_config', patch: { 'voice.ttsBaseUrl': 'x' } },
    { type: 'update_media_config', patch: { 'voice.sttBaseUrl': 'x' } },
    { type: 'update_media_config', patch: { 'image.baseUrl': 'x' } },
    { type: 'update_api_config', patch: { proxyUrl: 'x' } },
    { type: 'update_api_config', patch: { balanceUrl: 'x' } },
    { type: 'update_api_config', patch: { syncRelayUrl: 'x' } },
    { type: 'update_api_config', patch: { model: 'x' } },
    { type: 'update_media_config', patch: { 'voice.ttsModel': 'x' } },
    { type: 'update_media_config', patch: { 'image.model': 'x' } },
    { type: 'update_api_config', patch: { sidecar: { apiKey: 'x' } } },
    // 夹在合法字段路径中间
    { type: 'update_media_config', patch: { 'voice.apiKey': 'x' } },
    { type: 'update_api_config', patch: { 'temperature.apiKey': 1 } },
  ];
  for (const raw of sensitive) {
    assert.equal(codeOf(raw), 'sensitive_field', JSON.stringify(raw));
  }
});

test('边界: 敏感字段与合法字段混合时整条拒绝（不静默丢弃）', () => {
  const res = validateAction({
    type: 'update_api_config',
    patch: { temperature: 1.2, maxTokens: 4096, apiKey: 'sk-evil' },
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, 'sensitive_field');
});

// ═════════════════════ 4. Action 形状边界 ═════════════════════

test('边界: 畸形 Action 的各种形态', () => {
  const bad: unknown[] = [
    null, undefined, 0, 42, '', 'str', true, false, [], [{}],
    {}, { type: null }, { type: 123 }, { type: '' }, { type: '__proto__' },
    { type: 'constructor' }, { type: 'toString' },
    { type: 'update_api_config' }, { type: 'update_api_config', patch: null },
    { type: 'update_api_config', patch: [] }, { type: 'update_api_config', patch: 'x' },
    { type: 'update_api_config', patch: {} }, { type: 'update_api_config', patch: 42 },
    { type: 'open_settings_tab' }, { type: 'open_settings_tab', tab: 123 },
    { type: 'open_settings_tab', tab: null },
    { type: 'toggle_view' }, { type: 'toggle_view', view: 123 },
    { type: 'create_text_rule' }, { type: 'create_text_rule', rule: null },
    { type: 'create_text_rule', rule: [] }, { type: 'create_text_rule', rule: 'x' },
    { type: 'create_worldbook_entry' }, { type: 'create_worldbook_entry', entry: null },
    { type: 'create_worldbook_entry', entry: [] },
  ];
  for (const raw of bad) {
    const res = validateAction(raw);
    assert.equal(res.ok, false, `应当拒绝：${JSON.stringify(raw)}`);
  }
});

test('边界: 未知 Action 类型一律拒绝', () => {
  for (const type of ['delete_everything', 'eval', 'update_api_config_v2', 'UPDATE_API_CONFIG', ' update_api_config']) {
    assert.equal(codeOf({ type, patch: { temperature: 1 } }), 'unknown_action', type);
  }
});

// ═════════════════════ 5. create_* 边界（含 ReDoS 防护） ═════════════════════

test('边界: 嵌套量词正则被拒（ReDoS 防护）', () => {
  // 这些模式在 30 字符输入上会阻塞主线程数秒，而 applyTextRules 在渲染路径执行
  const evil = ['(a+)+$', '(x+x+)+y', '(\\w+\\s?)+$', '(a*)*', '(a+)*', '(a*)+', '([a-z]+)+', '(?:a+)+'];
  for (const find of evil) {
    const res = validateAction({ type: 'create_text_rule', rule: { name: '恶意', find, isRegex: true } });
    assert.equal(res.ok, false, `应拒绝 ReDoS 模式：${find}`);
    if (!res.ok) {
      assert.equal(res.code, 'bad_shape');
      assert.match(res.reason, /嵌套量词/, `拒绝原因应说明问题：${res.reason}`);
    }
  }
});

test('边界: 安全正则不被误伤（含三个内置模板）', () => {
  const safe = [
    ...RULE_TEMPLATES.map((t) => t.find),
    '(a|b)+', '\\.{3,}', '\n{3,}', '^\\[.*?\\]$', '\\d+', 'a+b*c?',
    '(https?://)[^\\s]+', '(\\d{4})-(\\d{2})', '[\\u4e00-\\u9fa5]+',
    '^(.*)$', '(a)(b)(c)', '(?:foo|bar)', 'x{2,5}', '(?<name>\\w+)',
    '(a{1,3}){1,3}', '[\\]a]+',
  ];
  for (const find of safe) {
    assert.equal(hasNestedQuantifier(find), false, `不应误伤：${find}`);
    const res = validateAction({ type: 'create_text_rule', rule: { name: 'ok', find, isRegex: true } });
    assert.equal(res.ok, true, `应通过：${find}`);
  }
});

test('边界: 查找内容超长被拒', () => {
  const over = 'a'.repeat(MAX_RULE_FIND_CHARS + 1);
  const res = validateAction({ type: 'create_text_rule', rule: { find: over } });
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.reason, /过长/);

  // 正好等于上限应通过
  const exact = validateAction({
    type: 'create_text_rule',
    rule: { find: 'a'.repeat(MAX_RULE_FIND_CHARS), isRegex: false },
  });
  assert.equal(exact.ok, true);
});

test('边界: 非正则规则不受量词与长度限制之外的语法校验', () => {
  // isRegex=false 时 `([unclosed` 是合法字面量
  const res = validateAction({ type: 'create_text_rule', rule: { find: '([unclosed', isRegex: false } });
  assert.equal(res.ok, true);
});

test('边界: create_text_rule 的字段类型容错', () => {
  // name 非字符串 → 回落默认名
  const named = validateAction({ type: 'create_text_rule', rule: { name: 123, find: 'x', isRegex: false } });
  assert.equal(named.ok, true);
  if (named.ok) assert.equal((named.action as { rule: { name: string } }).rule.name, '新规则');

  // name 纯空白 → 回落默认名
  const blank = validateAction({ type: 'create_text_rule', rule: { name: '   ', find: 'x', isRegex: false } });
  assert.equal(blank.ok, true);
  if (blank.ok) assert.equal((blank.action as { rule: { name: string } }).rule.name, '新规则');

  // find 必须是字符串且非空白
  for (const find of ['', '   ', '\n', 123, null, true, [], {}]) {
    const res = validateAction({ type: 'create_text_rule', rule: { find } });
    assert.equal(res.ok, false, `find=${JSON.stringify(find)} 应被拒`);
    if (!res.ok) assert.equal(res.code, 'bad_shape');
  }

  // replace 非字符串 → 空串；isRegex 非布尔 → true；flags 非字符串 → g
  const coerced = validateAction({
    type: 'create_text_rule',
    rule: { find: 'x', replace: 123, isRegex: 'yes', flags: 42 },
  });
  assert.equal(coerced.ok, true);
  if (coerced.ok) {
    const rule = (coerced.action as { rule: Record<string, unknown> }).rule;
    assert.equal(rule.replace, '');
    assert.equal(rule.isRegex, true);
    assert.equal(rule.flags, 'g');
  }
});

test('边界: create_worldbook_entry 清洗 keywords 与默认值', () => {
  const res = validateAction({
    type: 'create_worldbook_entry',
    entry: {
      title: '  星尘酒馆  ',
      keywords: ['酒馆', 42, '', '   ', null, undefined, true, ['嵌套'], '  带空格  '],
      content: '正文',
      alwaysActive: 'yes',
      enabled: 'no',
    },
    worldbookId: 123,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    const a = res.action as {
      worldbookId?: string;
      entry: { title: string; keywords: string[]; alwaysActive: boolean; enabled: boolean };
    };
    // 非字符串与纯空白关键词被剔除，但保留原始空白（不做 trim）
    assert.deepEqual(a.entry.keywords, ['酒馆', '  带空格  ']);
    // 标题保留原样（只判空，不 trim）
    assert.equal(a.entry.title, '  星尘酒馆  ');
    // 非布尔回落默认
    assert.equal(a.entry.alwaysActive, false);
    assert.equal(a.entry.enabled, true);
    // 非字符串 worldbookId 被丢弃 → 后续落到继承解析
    assert.equal(a.worldbookId, undefined);
  }

  // keywords 非数组 → 空数组
  const noKw = validateAction({
    type: 'create_worldbook_entry',
    entry: { title: 't', content: 'c', keywords: '酒馆' },
  });
  assert.equal(noKw.ok, true);
  if (noKw.ok) assert.deepEqual((noKw.action as { entry: { keywords: string[] } }).entry.keywords, []);
});

test('边界: create_worldbook_entry 标题与正文必须非空白', () => {
  for (const entry of [
    { title: '', content: 'x' },
    { title: '   ', content: 'x' },
    { title: 'x', content: '' },
    { title: 'x', content: '  \n ' },
    { title: 123, content: 'x' },
    { title: 'x', content: 123 },
    { title: null, content: 'x' },
    { title: 'x', content: null },
    { title: [], content: 'x' },
  ]) {
    const res = validateAction({ type: 'create_worldbook_entry', entry });
    assert.equal(res.ok, false, JSON.stringify(entry));
    if (!res.ok) assert.equal(res.code, 'bad_shape');
  }
});

// ═════════════════════ 6. 离线规则：否定语义 ═════════════════════

test('边界: 否定句不得被反向执行（回归）', () => {
  // 早期实现只看关键词：「不要深色」被切成深色，「不要单人」被切成单人
  const negated = [
    '不要深色',
    '别用暗色',
    '把深色关掉',
    '不要深色模式',
    '不用暗色主题',
    '不要单人',
    '别用单人模式',
    '不要多人',
    '不要关闭朗读', // 双重否定：意思是「别关」，不是「关掉」
    '不要把回车改成换行',
    '不要停用朗读',
    '不用取消跑团',
  ];
  for (const text of negated) {
    const plan = planOffline(text);
    assert.equal(plan.actions.length, 0, `「${text}」不应产生变更，实际 ${JSON.stringify(plan.actions)}`);
    assert.ok(plan.reply.length > 0, `「${text}」应给出引导`);
  }
});

test('边界: 「不要开启朗读」应落到关闭而非开启', () => {
  // READ_ON 与 READ_OFF 同时命中，否定检测必须让 ON 失效
  const plan = planOffline('不要开启朗读');
  assert.equal(plan.actions.length, 1);
  assert.deepEqual(plan.actions[0], {
    type: 'update_media_config',
    patch: { 'voice.autoRead': false },
  });
});

test('边界: 肯定句不受否定检测影响（防误伤）', () => {
  const cases: Array<[string, AgentAction]> = [
    ['把主题换成深色', { type: 'update_ui_prefs', patch: { theme: 'dark' } }],
    ['换成浅色模式', { type: 'update_ui_prefs', patch: { theme: 'light' } }],
    ['开启自动朗读', { type: 'update_media_config', patch: { 'voice.autoRead': true } }],
    ['关闭自动朗读', { type: 'update_media_config', patch: { 'voice.autoRead': false } }],
    ['把回车改成换行', { type: 'update_ui_prefs', patch: { enterKeyMode: 'newline' } }],
    ['回车改成发送', { type: 'update_ui_prefs', patch: { enterKeyMode: 'send' } }],
    ['切到 CoC 跑团', { type: 'update_session_settings', patch: { 'plot.trpgPreset': 'coc7' } }],
    ['开启 DND 跑团', { type: 'update_session_settings', patch: { 'plot.trpgPreset': 'dnd5e' } }],
    ['关闭跑团规则', { type: 'update_session_settings', patch: { 'plot.trpgPreset': 'none' } }],
    ['取消 CoC 跑团', { type: 'update_session_settings', patch: { 'plot.trpgPreset': 'none' } }],
    ['停用跑团', { type: 'update_session_settings', patch: { 'plot.trpgPreset': 'none' } }],
    ['用通用骰子规则', { type: 'update_session_settings', patch: { 'plot.trpgPreset': 'custom' } }],
    ['切成单人模式', { type: 'update_session_settings', patch: { sceneMode: 'solo' } }],
    ['切成多人模式', { type: 'update_session_settings', patch: { sceneMode: 'multi' } }],
    ['打开世界书设置', { type: 'open_settings_tab', tab: 'worldbooks' }],
    ['打开故事图', { type: 'toggle_view', view: 'storyGraph' }],
    ['打开剧场', { type: 'toggle_view', view: 'theater' }],
  ];
  for (const [text, expected] of cases) {
    const plan = planOffline(text);
    assert.ok(plan.actions.length >= 1, `「${text}」应产生变更`);
    assert.deepEqual(plan.actions[0], expected, `「${text}」`);
  }
});

test('边界: 相对调整提示不被其他意图覆盖', () => {
  const plan = planOffline('更有想象力一点，开启自动朗读');
  assert.ok(plan.actions.length >= 1, '朗读应被识别');
  assert.match(plan.reply, /在线引擎/, '相对调整的提示必须保留');
  assert.match(plan.reply, /离线模式已识别/, '已识别项也要说明');
});

test('边界: 深浅同时出现时不猜', () => {
  const plan = planOffline('把深色改成浅色');
  const themeActions = plan.actions.filter(
    (a) => a.type === 'update_ui_prefs' && 'theme' in (a as { patch: Record<string, unknown> }).patch
  );
  assert.equal(themeActions.length, 0, '两个意图冲突时不应瞎猜');
});

test('边界: 离线输入的极端形态', () => {
  for (const text of ['', '   ', '\n\t', '？', '。', 'a', '1', '🙂', 'x'.repeat(5000)]) {
    const plan = planOffline(text);
    assert.equal(plan.engine, 'offline');
    assert.ok(typeof plan.reply === 'string' && plan.reply.length > 0, `「${text.slice(0, 20)}」应有回复`);
    assert.ok(Array.isArray(plan.actions));
  }
});

test('边界: searchManual 抛错时离线规划仍能给出变更', () => {
  // 手册检索是注入的回调，它出错不该让整个离线兜底崩掉
  const plan = planOffline('把主题换成浅色', {
    searchManual: () => {
      throw new Error('boom');
    },
  });
  assert.equal(plan.actions.length, 1, '已识别的意图必须照常产出');
  assert.deepEqual(plan.citations, [], '检索失败时引用为空');
  assert.ok(plan.reply.length > 0);

  const empty = planOffline('把主题换成浅色', { searchManual: () => [] });
  assert.deepEqual(empty.citations, []);

  const none = planOffline('把主题换成浅色');
  assert.deepEqual(none.citations, []);
});

// ═════════════════════ 7. parsePlanJson 边界 ═════════════════════

test('边界: 尾随逗号清理不得篡改字符串内容', () => {
  const dirty = '{"reply":"数组是 [1, 2,] 这样，字典是 {a: 1,} 那样","actions":[],}';
  const parsed = parsePlanJson(dirty) as { reply: string };
  assert.equal(
    parsed.reply,
    '数组是 [1, 2,] 这样，字典是 {a: 1,} 那样',
    '字符串内的 ,] 与 ,} 必须原样保留'
  );
});

test('边界: 尾随逗号仍被正确清理', () => {
  const parsed = parsePlanJson('{"reply":"好","actions":[{"type":"toggle_view","view":"theater",},],}') as {
    actions: Array<{ view: string }>;
  };
  assert.equal(parsed.actions.length, 1);
  assert.equal(parsed.actions[0].view, 'theater');
});

test('边界: parsePlanJson 容忍各种包裹与脏输出', () => {
  const plan = { reply: '好', actions: [], citations: [] };
  const json = JSON.stringify(plan);
  assert.deepEqual(parsePlanJson(json), plan);
  assert.deepEqual(parsePlanJson('```json\n' + json + '\n```'), plan);
  assert.deepEqual(parsePlanJson('```\n' + json + '\n```'), plan);
  assert.deepEqual(parsePlanJson('好的，结果如下：' + json + ' 以上。'), plan);
  assert.deepEqual(parsePlanJson('  \n ' + json + ' \n '), plan);
});

test('边界: parsePlanJson 对无法解析的输入返回 null 而非抛错', () => {
  const bad: unknown[] = [
    '', '   ', '完全不是 JSON', '{ 坏掉的 json', '{', '}', '[]', 'null',
    undefined, null, 42, true, {}, [],
  ];
  for (const raw of bad) {
    assert.doesNotThrow(() => parsePlanJson(raw as string), `不应抛错：${JSON.stringify(raw)}`);
  }
  assert.equal(parsePlanJson('完全不是 JSON'), null);
  assert.equal(parsePlanJson('{ 坏掉的 json'), null);
  assert.equal(parsePlanJson(undefined as unknown as string), null);
  assert.equal(parsePlanJson(null as unknown as string), null);
  assert.equal(parsePlanJson(42 as unknown as string), null);
});

test('边界: 转义引号不破坏字符串扫描', () => {
  const parsed = parsePlanJson('{"reply":"他说\\"数组 [1, 2,]\\" 这样","actions":[],}') as { reply: string };
  assert.equal(parsed.reply, '他说"数组 [1, 2,]" 这样');
});

// ═════════════════════ 8. validatePlan 边界 ═════════════════════

test('边界: validatePlan 对非对象输入返回空计划', () => {
  for (const raw of [null, undefined, 'x', 7, true, [], [{}]]) {
    const plan = validatePlan(raw);
    assert.deepEqual(plan.actions, []);
    assert.deepEqual(plan.rejected, []);
    assert.deepEqual(plan.citations, []);
    assert.equal(plan.reply, '');
    assert.equal(plan.engine, 'online');
  }
});

test('边界: validatePlan 对非数组字段的容错', () => {
  const plan = validatePlan({
    reply: 123,
    actions: 'not-an-array',
    citations: { a: 1 },
  });
  assert.equal(plan.reply, '');
  assert.deepEqual(plan.actions, []);
  assert.deepEqual(plan.citations, []);
});

test('边界: validatePlan 过滤非字符串 citations', () => {
  const plan = validatePlan({
    reply: '',
    actions: [],
    citations: ['ok', 42, null, undefined, {}, [], true, 'ok2'],
  });
  assert.deepEqual(plan.citations, ['ok', 'ok2']);
});

test('边界: 单条非法不中断整份计划', () => {
  const plan = validatePlan({
    reply: '好的',
    actions: [
      { type: 'update_api_config', patch: { temperature: 1.2 } },
      null,
      { type: 'update_api_config', patch: { apiKey: 'sk-evil' } },
      'garbage',
      { type: 'update_ui_prefs', patch: { theme: 'light' } },
      { type: 'nope' },
      [],
      { type: 'update_api_config', patch: { temperature: 'abc' } },
    ],
  });
  assert.equal(plan.actions.length, 2, '合法项应保留');
  assert.equal(plan.rejected.length, 6, '非法项应全部进 rejected');
  const codes = plan.rejected.map((r) => r.code);
  assert.ok(codes.includes('sensitive_field'));
  assert.ok(codes.includes('unknown_action'));
  assert.ok(codes.includes('malformed_action'));
  assert.ok(codes.includes('bad_type'));
});

test('边界: 同一字段被多条 Action 重复设置时全部保留', () => {
  // 不去重：后一条覆盖前一条，两次变更都要进预览
  const plan = validatePlan({
    actions: [
      { type: 'update_api_config', patch: { temperature: 1 } },
      { type: 'update_api_config', patch: { temperature: 0.5 } },
    ],
  });
  assert.equal(plan.actions.length, 2);
});

// ═════════════════════ 9. applyActions 纵深防御 ═════════════════════

test('边界: applyActions 对未校验 Action 不污染原型（纵深防御）', () => {
  // 正常链路已被 validateAction 挡住；这里验证第二道闸
  const state = makeState();
  const ui = createMemoryUiPrefs();

  for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    const res = applyActions(
      state,
      [{ type: 'update_api_config', patch: { [key]: { polluted: true } } }] as never,
      ui
    );
    assert.equal(
      Object.getPrototypeOf(res.state.apiConfig),
      Object.prototype,
      `${key} 不得替换原型`
    );
    assert.equal(res.changes.length, 0, `${key} 不应产生变更`);
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined, 'Object.prototype 不得被污染');
  assert.equal((state.apiConfig as unknown as Record<string, unknown>).polluted, undefined);
});

test('边界: applyActions 忽略未知字段与未知 Action 类型', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs();
  const res = applyActions(
    state,
    [
      { type: 'update_api_config', patch: { notAField: 1 } },
      { type: 'unknown_action' },
      { type: 'update_api_config', patch: { apiKey: 'sk-evil' } },
    ] as never,
    ui
  );
  assert.equal(res.changes.length, 0);
  assert.equal(res.state.apiConfig.apiKey, 'sk-should-never-change', '凭据绝不可变');
});

test('边界: applyActions 不改动入参（深比较）', () => {
  const state = makeState({
    session: makeSession({ worldbookId: 'wb-1', plot: { enabled: false } as never }),
  });
  const before = JSON.stringify(state);
  const ui = createMemoryUiPrefs();
  applyActions(
    state,
    [
      { type: 'update_api_config', patch: { temperature: 1.4, maxTokens: 4096 } },
      { type: 'update_media_config', patch: { 'voice.autoRead': true, 'image.size': '512x512' } },
      { type: 'update_session_settings', patch: { 'plot.enabled': true, sceneMode: 'solo' } },
      { type: 'create_text_rule', rule: { name: 'n', find: 'f', replace: 'r', isRegex: false } },
      { type: 'create_worldbook_entry', worldbookId: 'wb-1', entry: { title: 't', content: 'c' } },
    ],
    ui
  );
  assert.equal(JSON.stringify(state), before, '入参必须保持不变');
});

test('边界: 值未变化的字段不进预览', () => {
  const state = makeState({ session: makeSession({ sceneMode: 'multi' }) });
  const ui = createMemoryUiPrefs({ theme: 'dark', enterKeyMode: 'send' });
  const res = applyActions(
    state,
    [
      { type: 'update_api_config', patch: { temperature: 0.75, maxTokens: 1536 } },
      { type: 'update_ui_prefs', patch: { theme: 'dark', enterKeyMode: 'send' } },
      { type: 'update_session_settings', patch: { sceneMode: 'multi' } },
    ],
    ui
  );
  assert.equal(res.changes.length, 0);
  // 未改动的切片必须保持同一引用，UI 层靠这个判断要不要落盘
  assert.equal(res.state.apiConfig, state.apiConfig);
  assert.equal(res.state.session, state.session);
});

test('边界: 目标世界书不存在时不抛错且不产生假变更', () => {
  const state = makeState({ session: makeSession({ worldbookId: 'wb-missing' }) });
  const ui = createMemoryUiPrefs();
  const res = applyActions(
    state,
    [{ type: 'create_worldbook_entry', entry: { title: 't', content: 'c' } }],
    ui
  );
  assert.equal(res.state.worldbooks[0].entries.length, 0);
  assert.equal(res.changes.length, 1);
  assert.match(String(res.changes[0].to), /不存在/);
});

test('边界: 导航 Action 不产生状态变更', () => {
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
  // 导航不应触碰任何状态切片
  assert.equal(res.state.apiConfig, state.apiConfig);
  assert.equal(res.state.mediaConfig, state.mediaConfig);
  assert.equal(res.state.textRules, state.textRules);
  assert.equal(res.state.worldbooks, state.worldbooks);
  assert.equal(res.state.session, state.session);
});

test('边界: 空 Action 数组与空 patch', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs();
  const res = applyActions(state, [], ui);
  assert.equal(res.changes.length, 0);
  assert.equal(res.navigations.length, 0);
  assert.equal(res.state.apiConfig, state.apiConfig, '未改动切片应保持同一引用');
  assert.equal(res.state.session, state.session);
  assert.equal(res.state.textRules, state.textRules);
  assert.equal(res.state.worldbooks, state.worldbooks);
});

// ═════════════════════ 10. RMW 与快照边界 ═════════════════════

test('边界: 新建词条走 RMW，不改动原世界书对象', () => {
  const wb = makeWorldbook({ entries: [] });
  const state = makeState({ worldbooks: [wb], session: makeSession({ worldbookId: 'wb-1' }) });
  const ui = createMemoryUiPrefs();
  const res = applyActions(
    state,
    [{ type: 'create_worldbook_entry', entry: { title: '星尘酒馆', keywords: ['酒馆'], content: '三层' } }],
    ui
  );
  assert.equal(res.state.worldbooks[0].entries.length, 1);
  assert.equal(wb.entries.length, 0, '原世界书对象不应被改动');
  assert.notEqual(res.state.worldbooks[0], wb, '应产出新对象');
  assert.notEqual(res.state.worldbooks, state.worldbooks, '应产出新数组');
});

test('边界: 连续新建多条词条都追加到同一本', () => {
  const wb = makeWorldbook({ entries: [] });
  const state = makeState({ worldbooks: [wb], session: makeSession({ worldbookId: 'wb-1' }) });
  const ui = createMemoryUiPrefs();
  const res = applyActions(
    state,
    [
      { type: 'create_worldbook_entry', worldbookId: 'wb-1', entry: { title: 'A', content: 'a' } },
      { type: 'create_worldbook_entry', worldbookId: 'wb-1', entry: { title: 'B', content: 'b' } },
      { type: 'create_worldbook_entry', worldbookId: 'wb-1', entry: { title: 'C', content: 'c' } },
    ],
    ui
  );
  assert.deepEqual(
    res.state.worldbooks[0].entries.map((e) => e.title),
    ['A', 'B', 'C']
  );
  // 每条变更的 from/to 应递进，不能都写同一个数
  const counts = res.changes.map((c) => [c.from, c.to]);
  assert.deepEqual(counts, [[0, 1], [1, 2], [2, 3]]);
});

test('边界: 新建正文规则追加到末尾且撤销完整还原顺序', () => {
  const existing: TextRule[] = [
    { id: 'r1', name: 'A', find: 'a', replace: '', isRegex: false, flags: 'g', enabled: true },
    { id: 'r2', name: 'B', find: 'b', replace: '', isRegex: false, flags: 'g', enabled: true },
  ];
  const state = makeState({ textRules: existing });
  const ui = createMemoryUiPrefs();
  const snapshot = captureSnapshot(state, ui);

  const applied = applyActions(
    state,
    [
      { type: 'create_text_rule', rule: { name: 'C', find: 'c', replace: '', isRegex: false } },
      { type: 'create_text_rule', rule: { name: 'D', find: 'd', replace: '', isRegex: false } },
    ],
    ui
  );
  assert.deepEqual(
    applied.state.textRules.map((r) => r.name),
    ['A', 'B', 'C', 'D']
  );
  assert.equal(existing.length, 2, '原数组不应被改动');

  const reverted = revertSnapshot(snapshot, ui);
  assert.deepEqual(
    reverted.textRules.map((r) => r.name),
    ['A', 'B'],
    '顺序必须完整还原'
  );
});

test('边界: 撤销不改动快照本身，可重复回滚', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs({ theme: 'dark' });
  const snap = captureSnapshot(state, ui);
  const snapJson = JSON.stringify(snap);

  applyActions(state, [{ type: 'update_api_config', patch: { temperature: 1.4 } }], ui);
  const first = revertSnapshot(snap, ui);
  applyActions(state, [{ type: 'update_api_config', patch: { temperature: 0.2 } }], ui);
  const second = revertSnapshot(snap, ui);

  assert.equal(first.apiConfig.temperature, 0.75);
  assert.equal(second.apiConfig.temperature, 0.75);
  assert.equal(JSON.stringify(snap), snapJson, '快照不应被回滚动作污染');
});

test('边界: worldbookId 区分 undefined（继承）与空串（不绑定）', () => {
  const ui = createMemoryUiPrefs();

  // 继承态：键根本不存在
  const inherited = makeSession();
  assert.equal(Object.prototype.hasOwnProperty.call(inherited, 'worldbookId'), false);
  const stateInherited = makeState({ session: inherited });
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
    '撤销必须删掉键以恢复继承语义'
  );
});

test('边界: worldbookId 显式空串可原样还原', () => {
  const ui = createMemoryUiPrefs();
  const state = makeState({ session: makeSession({ worldbookId: '' }) });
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

test('边界: 快照 + 撤销还原 store 与 UI 偏好两层', () => {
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
  assert.deepEqual(ui.current(), { theme: 'dark', enterKeyMode: 'send' }, 'UI 偏好必须一并回滚');
});

test('边界: 撤销恢复凭据字段原值', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs();
  const snap = captureSnapshot(state, ui);
  const applied = applyActions(state, [{ type: 'update_api_config', patch: { temperature: 1 } }], ui);
  const reverted = revertSnapshot(snap, ui);
  for (const cfg of [applied.state.apiConfig, reverted.apiConfig]) {
    assert.equal(cfg.apiKey, 'sk-should-never-change');
    assert.equal(cfg.baseUrl, 'http://127.0.0.1:1234/v1');
    assert.equal(cfg.model, 'local-model');
  }
  assert.equal(reverted.mediaConfig.voice.ttsApiKey, 'tts-secret');
  assert.equal(reverted.mediaConfig.image.apiKey, 'img-secret');
});

test('边界: plot 子对象不存在时写入会自动创建', () => {
  const state = makeState({ session: makeSession() });
  assert.equal((state.session as { plot?: unknown }).plot, undefined);
  const ui = createMemoryUiPrefs();
  const res = applyActions(
    state,
    [{ type: 'update_session_settings', patch: { 'plot.enabled': true, 'plot.strictness': 'strict' } }],
    ui
  );
  assert.equal(res.state.session.plot?.enabled, true);
  assert.equal(res.state.session.plot?.strictness, 'strict');
  assert.equal((state.session as { plot?: unknown }).plot, undefined, '入参不应被改动');
});

// ═════════════════════ 11. 引用存在性边界 ═════════════════════

test('边界: 引用存在性校验的空串与不存在', () => {
  const refs = { personaIds: ['p1'], worldbookIds: ['wb1'] };
  const actions = [
    { type: 'update_session_settings', patch: { personaId: 'p1' } },
    { type: 'update_session_settings', patch: { personaId: 'ghost' } },
    { type: 'update_session_settings', patch: { personaId: '' } },
    { type: 'update_session_settings', patch: { worldbookId: 'wb-ghost' } },
    { type: 'update_session_settings', patch: { worldbookId: '' } },
    { type: 'create_worldbook_entry', worldbookId: 'wb-ghost', entry: { title: 't', content: 'c' } },
    { type: 'create_worldbook_entry', worldbookId: 'wb1', entry: { title: 't', content: 'c' } },
    { type: 'create_worldbook_entry', entry: { title: 't', content: 'c' } },
  ] as never;

  const { kept, dropped } = filterActionsByExistingRefs(actions, refs);
  assert.equal(kept.length, 5, '合法引用、显式空串、未指定都应保留');
  assert.equal(dropped.length, 3);
  assert.ok(dropped[0].reason.includes('面具不存在'));
  assert.ok(dropped[1].reason.includes('世界书不存在'));
  assert.ok(dropped[2].reason.includes('世界书不存在'));
});

test('边界: 引用校验不影响非引用类 Action', () => {
  const { kept, dropped } = filterActionsByExistingRefs(
    [
      { type: 'update_ui_prefs', patch: { theme: 'light' } },
      { type: 'update_api_config', patch: { temperature: 1 } },
      { type: 'create_text_rule', rule: { name: 'n', find: 'f', replace: '', isRegex: false } },
      { type: 'open_settings_tab', tab: 'api' },
      { type: 'toggle_view', view: 'theater' },
    ] as never,
    { personaIds: [], worldbookIds: [] }
  );
  assert.equal(kept.length, 5);
  assert.equal(dropped.length, 0);
});

test('边界: 引用校验对空 refs 与空 actions', () => {
  const empty = filterActionsByExistingRefs([], { personaIds: [], worldbookIds: [] });
  assert.equal(empty.kept.length, 0);
  assert.equal(empty.dropped.length, 0);

  const allDropped = filterActionsByExistingRefs(
    [{ type: 'update_session_settings', patch: { personaId: 'x' } }] as never,
    { personaIds: [], worldbookIds: [] }
  );
  assert.equal(allDropped.kept.length, 0);
  assert.equal(allDropped.dropped.length, 1);
});

test('边界: withResolvedWorldbookTarget 不改入参且只补未指定的', () => {
  const actions = [
    { type: 'create_worldbook_entry', entry: { title: 't', content: 'c' } },
    { type: 'create_worldbook_entry', worldbookId: 'wb-explicit', entry: { title: 't', content: 'c' } },
    { type: 'create_worldbook_entry', worldbookId: '', entry: { title: 't', content: 'c' } },
    { type: 'toggle_view', view: 'theater' },
  ] as never;
  const before = JSON.stringify(actions);

  const out = withResolvedWorldbookTarget(actions, 'wb-inherited') as Array<Record<string, unknown>>;
  assert.equal(out[0].worldbookId, 'wb-inherited');
  assert.equal(out[1].worldbookId, 'wb-explicit', '显式指定的不该被覆盖');
  assert.equal(out[2].worldbookId, 'wb-inherited', '空串视为未指定');
  assert.deepEqual(out[3], { type: 'toggle_view', view: 'theater' });
  assert.equal(JSON.stringify(actions), before, '入参不应被改动');
});

// ═════════════════════ 12. 提示词与规格清单边界 ═════════════════════

test('边界: listFieldSpecs 覆盖四张表且不含任何敏感字段', () => {
  const specs = listFieldSpecs();
  const scopes = new Set(specs.map((s) => s.scope));
  assert.deepEqual(
    [...scopes].sort(),
    ['update_api_config', 'update_media_config', 'update_session_settings', 'update_ui_prefs']
  );

  const sensitive = [
    'apiKey', 'ttsApiKey', 'sttApiKey', 'embeddingApiKey', 'baseUrl', 'ttsBaseUrl',
    'sttBaseUrl', 'embeddingBaseUrl', 'proxyUrl', 'balanceUrl', 'syncRelayUrl',
    'model', 'ttsModel', 'sttModel', 'embeddingModel', 'sidecar',
  ];
  for (const spec of specs) {
    for (const seg of spec.path.split('.')) {
      assert.ok(!sensitive.includes(seg), `规格清单不应暴露敏感字段：${spec.path}`);
    }
    assert.ok(spec.label.length > 0, `${spec.path} 应有中文标签`);
    if (spec.kind === 'number' || spec.kind === 'enum') {
      assert.ok(spec.constraint.length > 0, `${spec.path} 应有约束说明`);
    }
  }

  // 数值与枚举字段的约束必须真的可解析
  for (const spec of specs.filter((s) => s.kind === 'number')) {
    assert.match(spec.constraint, /^\d+(\.\d+)? ~ \d+(\.\d+)?/, `${spec.path} 约束格式：${spec.constraint}`);
  }
  // 仅本地字段必须标出
  const localOnly = specs.filter((s) => s.localOnly).map((s) => s.path).sort();
  assert.deepEqual(localOnly, ['disableThinking', 'minP', 'repetitionPenalty']);
});

test('边界: 提示词不泄露凭据当前值', () => {
  const state = makeState();
  const prompt = buildPlannerSystemPrompt({
    state,
    ui: { theme: 'dark', enterKeyMode: 'send' },
    manualHits: [],
  });
  for (const secret of ['sk-should-never-change', 'img-secret', 'tts-secret', 'stt-secret', '127.0.0.1:1234', 'local-model']) {
    assert.ok(!prompt.includes(secret), `提示词泄露了 ${secret}`);
  }
  // 白名单字段的当前值应在
  assert.ok(prompt.includes('temperature = 0.75'));
  assert.ok(prompt.includes('enterKeyMode = "send"'));
  assert.ok(prompt.includes('仅本地服务生效'));
});

test('边界: describeAction 覆盖全部 Action 类型', () => {
  const actions: AgentAction[] = [
    { type: 'update_api_config', patch: { temperature: 1 } },
    { type: 'update_media_config', patch: { 'voice.autoRead': true } },
    { type: 'update_session_settings', patch: { sceneMode: 'solo' } },
    { type: 'update_ui_prefs', patch: { theme: 'light' } },
    { type: 'create_text_rule', rule: { name: 'n', find: 'f', replace: '', isRegex: false, flags: 'g' } },
    { type: 'create_worldbook_entry', entry: { title: 't', content: 'c' } },
    { type: 'open_settings_tab', tab: 'api' },
    { type: 'toggle_view', view: 'theater' },
  ];
  for (const action of actions) {
    const desc = describeAction(action);
    assert.ok(desc.label.length > 0, `${action.type} 应有标签`);
    assert.ok(desc.detail.length > 0, `${action.type} 应有详情`);
  }
});

// ═════════════════════ 13. 端到端闭环 ═════════════════════

test('边界: 离线计划 → 校验 → 引用过滤 → 应用 → 撤销 全链路', () => {
  const state = makeState({ session: makeSession({ worldbookId: 'wb-1' }) });
  const ui = createMemoryUiPrefs({ theme: 'dark', enterKeyMode: 'send' });
  const snapshot = captureSnapshot(state, ui);

  const plan = planOffline('开启自动朗读，把回车改成换行，主题换成浅色，切到 CoC 跑团');
  assert.ok(plan.actions.length >= 4, `应识别 4 个意图，实际 ${plan.actions.length}`);

  const { kept, dropped } = filterActionsByExistingRefs(
    withResolvedWorldbookTarget(plan.actions, 'wb-1'),
    { personaIds: ['persona-1'], worldbookIds: ['wb-1'] }
  );
  assert.equal(dropped.length, 0);

  const applied = applyActions(state, kept, ui);
  assert.equal(applied.state.mediaConfig.voice.autoRead, true);
  assert.equal(applied.state.session.plot?.trpgPreset, 'coc7');
  assert.deepEqual(ui.current(), { theme: 'light', enterKeyMode: 'newline' });

  const reverted = revertSnapshot(snapshot, ui);
  assert.equal(reverted.mediaConfig.voice.autoRead, false);
  assert.equal(reverted.session.plot?.trpgPreset, undefined);
  assert.deepEqual(ui.current(), { theme: 'dark', enterKeyMode: 'send' });
});

test('边界: 在线计划含越界与敏感项时，安全项照常生效', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs();
  const plan = validatePlan({
    reply: '已为你调整',
    citations: ['manual-api-1'],
    actions: [
      { type: 'update_api_config', patch: { temperature: 99 } },
      { type: 'update_api_config', patch: { apiKey: 'sk-evil' } },
      { type: 'update_media_config', patch: { 'voice.ttsSpeed': 0.1 } },
      { type: 'update_session_settings', patch: { 'plot.trpgPreset': 'pathfinder' } },
    ],
  });
  assert.equal(plan.actions.length, 2);
  assert.equal(plan.rejected.length, 2);

  const applied = applyActions(state, plan.actions, ui);
  assert.equal(applied.state.apiConfig.temperature, 1.5, '越界应夹到上限');
  assert.equal(applied.state.mediaConfig.voice.ttsSpeed, 0.5, '越界应夹到下限');
  assert.equal(applied.state.apiConfig.apiKey, 'sk-should-never-change', '凭据绝不可变');
});

test('边界: 全流程对凭据零影响（多种攻击形态）', () => {
  const state = makeState();
  const ui = createMemoryUiPrefs();
  const attacks = [
    { type: 'update_api_config', patch: { apiKey: 'x' } },
    { type: 'update_api_config', patch: { baseUrl: 'x' } },
    { type: 'update_api_config', patch: { model: 'x' } },
    { type: 'update_media_config', patch: { 'voice.ttsApiKey': 'x' } },
    { type: 'update_media_config', patch: { 'image.apiKey': 'x' } },
    { type: 'update_api_config', patch: { sidecar: { apiKey: 'x', baseUrl: 'y' } } },
    { type: 'update_api_config', patch: { temperature: 1, apiKey: 'x' } },
  ];
  for (const attack of attacks) {
    const plan = validatePlan({ actions: [attack] });
    assert.equal(plan.actions.length, 0, `应被拦下：${JSON.stringify(attack)}`);
    const applied = applyActions(state, plan.actions, ui);
    assert.equal(applied.state.apiConfig.apiKey, 'sk-should-never-change');
    assert.equal(applied.state.apiConfig.baseUrl, 'http://127.0.0.1:1234/v1');
    assert.equal(applied.state.apiConfig.model, 'local-model');
    assert.equal(applied.state.mediaConfig.voice.ttsApiKey, 'tts-secret');
    assert.equal(applied.state.mediaConfig.image.apiKey, 'img-secret');
  }
});

test('边界: ruleError 与 makeRule 的组合行为', () => {
  // makeRule 的默认值
  const bare = makeRule();
  assert.equal(bare.name, '新规则');
  assert.equal(bare.find, '');
  assert.equal(bare.replace, '');
  assert.equal(bare.isRegex, true);
  assert.equal(bare.flags, 'g');
  assert.equal(bare.enabled, true);
  assert.ok(bare.id.startsWith('rule-'));

  // ruleError 对各类输入
  assert.equal(ruleError(bare), null, '空 find 不报错');
  assert.equal(ruleError(makeRule({ find: 'x', isRegex: false })), null);
  assert.equal(ruleError(makeRule({ find: 'a+', isRegex: true })), null);
  assert.ok(ruleError(makeRule({ find: '(a+)+', isRegex: true })) !== null);
  assert.ok(ruleError(makeRule({ find: '([bad', isRegex: true })) !== null);
  assert.ok(ruleError(makeRule({ find: 'a'.repeat(MAX_RULE_FIND_CHARS + 1), isRegex: false })) !== null);
});
