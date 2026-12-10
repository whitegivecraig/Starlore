import type {
  ApiConfig,
  ChatSession,
  MediaConfig,
  Worldbook,
  WorldbookEntry,
} from '../types/index.ts';
import { normalizeFuzzyQuery } from './fuzzyText.ts';
import { uid } from './id.ts';
import { makeRule, ruleError, type TextRule } from './regexRules.ts';
import { ENTER_KEY_SYNC_EVENT } from './workbenchEvents.ts';

/**
 * Agent 工作台 · 纯逻辑层
 *
 * 只做三件事：把自然语言变成「受控的变更计划」、严格校验这份计划、
 * 以及在应用前后维护可回滚的双层快照。
 *
 * 这里不引入 React、不直接读写 DOM，也不碰真实的 store：
 * UI 偏好（主题 / 回车行为）通过 UiPrefsPort 注入，因此在 node --test 里可直接跑。
 *
 * 安全底线：
 * - 任何触及凭据或接口地址的字段，整条 Action 直接拒绝，而不是静默丢弃该字段；
 * - 模型只能「提议」，真正落库前必须过白名单 + 类型 + 枚举 + 数值范围四道校验；
 * - 越界数值夹到边界（用户本意明确），非法枚举直接拒绝（猜错意图更危险）。
 */

// ───────────────────────────── 字段规格 ─────────────────────────────

interface FieldSpecBase {
  /** 界面上的中文名，用于变更预览 */
  label: string;
  /** 仅对本地服务生效：云端接口收不到这些字段，手册必须写明 */
  localOnly?: boolean;
}

interface NumberFieldSpec extends FieldSpecBase {
  kind: 'number';
  min: number;
  max: number;
  integer?: boolean;
  /** 夹到边界后仍非法时回退到这个值 */
  fallback: number;
}

interface BooleanFieldSpec extends FieldSpecBase {
  kind: 'boolean';
  fallback: boolean;
}

interface EnumFieldSpec extends FieldSpecBase {
  kind: 'enum';
  values: readonly (string | number)[];
  fallback: string | number;
}

interface StringFieldSpec extends FieldSpecBase {
  kind: 'string';
  maxLength?: number;
}

type FieldSpec = NumberFieldSpec | BooleanFieldSpec | EnumFieldSpec | StringFieldSpec;

/**
 * 接口与模型参数。
 * 范围与默认值全部取自各设置面板滑块的 min / max，不是拍脑袋定的。
 */
const API_CONFIG_SPECS: Record<string, FieldSpec> = {
  temperature: { kind: 'number', label: '创意度', min: 0, max: 1.5, fallback: 0.75 },
  topP: { kind: 'number', label: 'top_p 核采样', min: 0.5, max: 1, fallback: 0.9 },
  minP: {
    kind: 'number',
    label: 'min_p 长尾阈值',
    min: 0,
    max: 0.2,
    fallback: 0.05,
    localOnly: true,
  },
  repetitionPenalty: {
    kind: 'number',
    label: '重复惩罚',
    min: 1,
    max: 1.3,
    fallback: 1.05,
    localOnly: true,
  },
  maxTokens: { kind: 'number', label: '最大回复 Token', min: 128, max: 8192, integer: true, fallback: 1536 },
  contextWindow: { kind: 'number', label: '上下文消息数', min: 4, max: 100, integer: true, fallback: 20 },
  maxPromptChars: { kind: 'number', label: '总提示词字数上限', min: 0, max: 200000, integer: true, fallback: 24000 },
  worldbookBudget: { kind: 'number', label: '世界书字数预算', min: 0, max: 50000, integer: true, fallback: 3600 },
  maxPromptTokens: { kind: 'number', label: '输入 Token 上限', min: 0, max: 128000, integer: true, fallback: 8192 },
  worldbookTokenBudget: { kind: 'number', label: '世界书 Token 预算', min: 0, max: 32000, integer: true, fallback: 1800 },
  autoRefineIdleMinutes: { kind: 'number', label: '空闲多久后优化', min: 1, max: 15, integer: true, fallback: 2 },
  autoRefineMessageThreshold: { kind: 'number', label: '累计多少条后优化', min: 6, max: 60, integer: true, fallback: 16 },
  autoSummaryMessages: { kind: 'number', label: '累计多少条后总结', min: 8, max: 120, integer: true, fallback: 30 },
  ragTopK: { kind: 'enum', label: 'RAG 召回条数', values: [1, 2, 3, 5, 8], fallback: 3 },
  experimentalTokenBudget: { kind: 'boolean', label: '精确 Token 预算（实验性）', fallback: false },
  disableThinking: { kind: 'boolean', label: '关闭思考型模型的 reasoning', fallback: true, localOnly: true },
  autoCast: { kind: 'boolean', label: '自动引入新配角', fallback: true },
  autoRefineCards: { kind: 'boolean', label: '自动优化角色卡', fallback: false },
  autoSummary: { kind: 'boolean', label: '自动生成长期摘要', fallback: false },
  enableRag: { kind: 'boolean', label: 'RAG 历史记忆检索', fallback: true },
};

/** 生图与语音：键用点号路径，落到 mediaConfig 的对应子对象 */
const MEDIA_CONFIG_SPECS: Record<string, FieldSpec> = {
  'voice.autoRead': { kind: 'boolean', label: '新回复自动朗读', fallback: false },
  'voice.autoFromCard': { kind: 'boolean', label: '按角色卡推断音色', fallback: true },
  'voice.ttsSpeed': { kind: 'number', label: '朗读语速', min: 0.5, max: 1.8, fallback: 1 },
  'voice.ttsProvider': { kind: 'enum', label: '朗读服务', values: ['browser', 'openai'], fallback: 'browser' },
  'image.stylePrompt': { kind: 'string', label: '统一画风前缀', maxLength: 2000 },
  'image.autoPrompt': { kind: 'boolean', label: '让模型先读卡做分镜', fallback: true },
  'image.size': {
    kind: 'enum',
    label: '默认出图尺寸',
    values: ['1024x1024', '832x1216', '1216x832', '512x512'],
    fallback: '1024x1024',
  },
  'image.maxEdge': { kind: 'enum', label: '入库最长边', values: [512, 768, 1024], fallback: 768 },
};

/** 当前存档的会话级设置 */
const SESSION_SPECS: Record<string, FieldSpec> = {
  sceneMode: { kind: 'enum', label: '场景模式', values: ['multi', 'solo'], fallback: 'multi' },
  trackAffection: { kind: 'boolean', label: '好感度与情绪追踪', fallback: true },
  worldbookId: { kind: 'string', label: '绑定世界书', maxLength: 200 },
  personaId: { kind: 'string', label: '我的面具', maxLength: 200 },
  'plot.enabled': { kind: 'boolean', label: '启用剧情大纲', fallback: false },
  'plot.strictness': {
    kind: 'enum',
    label: '大纲遵循强度',
    values: ['loose', 'balanced', 'strict'],
    fallback: 'balanced',
  },
  'plot.trpgPreset': {
    kind: 'enum',
    label: 'TRPG 规则驱动',
    values: ['none', 'dnd5e', 'coc7', 'custom'],
    fallback: 'none',
  },
};

export type ThemeValue = 'dark' | 'light';
export type EnterKeyValue = 'send' | 'newline';

/** 设备本地偏好：存在 localStorage，不在 PersistedState 里 */
const UI_PREF_SPECS: Record<string, FieldSpec> = {
  theme: { kind: 'enum', label: '主题', values: ['dark', 'light'], fallback: 'dark' },
  enterKeyMode: { kind: 'enum', label: '回车键行为', values: ['send', 'newline'], fallback: 'send' },
};

/** 字段规格的对外摘要：给在线引擎拼系统提示词用，避免提示词与白名单各写一份而跑偏 */
export interface FieldSpecSummary {
  scope: 'update_api_config' | 'update_media_config' | 'update_session_settings' | 'update_ui_prefs';
  path: string;
  label: string;
  kind: FieldSpec['kind'];
  /** 数值范围或枚举取值；字符串类型为空 */
  constraint: string;
  localOnly?: boolean;
}

function summarize(
  scope: FieldSpecSummary['scope'],
  specs: Record<string, FieldSpec>
): FieldSpecSummary[] {
  return Object.entries(specs).map(([path, spec]) => {
    let constraint = '';
    if (spec.kind === 'number') {
      constraint = `${spec.min} ~ ${spec.max}${spec.integer ? '（整数）' : ''}`;
    } else if (spec.kind === 'enum') {
      constraint = spec.values.map((v) => JSON.stringify(v)).join(' | ');
    } else if (spec.kind === 'string') {
      constraint = `文本，最长 ${spec.maxLength ?? 4000} 字`;
    }
    return { scope, path, label: spec.label, kind: spec.kind, constraint, localOnly: spec.localOnly };
  });
}

/** 全部可改字段的规格清单（单一事实来源：白名单即提示词） */
export function listFieldSpecs(): FieldSpecSummary[] {
  return [
    ...summarize('update_api_config', API_CONFIG_SPECS),
    ...summarize('update_media_config', MEDIA_CONFIG_SPECS),
    ...summarize('update_session_settings', SESSION_SPECS),
    ...summarize('update_ui_prefs', UI_PREF_SPECS),
  ];
}

/**
 * 敏感字段黑名单。
 * 命中任意一段路径即整条 Action 拒绝——凭据与接口地址绝不能由模型改写。
 */
const SENSITIVE_KEYS = new Set([
  'apiKey',
  'ttsApiKey',
  'sttApiKey',
  'embeddingApiKey',
  'proxyToken',
  'baseUrl',
  'ttsBaseUrl',
  'sttBaseUrl',
  'embeddingBaseUrl',
  'proxyUrl',
  'balanceUrl',
  'syncRelayUrl',
  'model',
  'ttsModel',
  'sttModel',
  'embeddingModel',
  'sidecar',
]);

/** 全部设置页 id，与 `src/components/chat/types.ts` 的 `SettingsTab` 保持一致 */
export const SETTINGS_TABS = [
  'characters',
  'worldbooks',
  'personas',
  'plot',
  'memory',
  'preset',
  'text',
  'api',
  'media',
  'extensions',
  'sync',
] as const;

export type SettingsTabId = (typeof SETTINGS_TABS)[number];

const TOGGLE_VIEWS = ['storyGraph', 'theater'] as const;
export type ToggleViewId = (typeof TOGGLE_VIEWS)[number];

// ───────────────────────────── Action 类型 ─────────────────────────────

export interface UpdateApiConfigAction {
  type: 'update_api_config';
  patch: Record<string, unknown>;
}

export interface UpdateMediaConfigAction {
  type: 'update_media_config';
  patch: Record<string, unknown>;
}

export interface UpdateSessionSettingsAction {
  type: 'update_session_settings';
  patch: Record<string, unknown>;
}

export interface UpdateUiPrefsAction {
  type: 'update_ui_prefs';
  patch: Record<string, unknown>;
}

export interface CreateTextRuleAction {
  type: 'create_text_rule';
  rule: { name?: string; find: string; replace?: string; isRegex?: boolean; flags?: string };
}

export interface CreateWorldbookEntryAction {
  type: 'create_worldbook_entry';
  /** 目标世界书；留空则用当前存档解析出的那本 */
  worldbookId?: string;
  entry: {
    title: string;
    keywords?: string[];
    content: string;
    alwaysActive?: boolean;
    enabled?: boolean;
  };
}

export interface OpenSettingsTabAction {
  type: 'open_settings_tab';
  tab: SettingsTabId;
}

export interface ToggleViewAction {
  type: 'toggle_view';
  view: ToggleViewId;
}

export type AgentAction =
  | UpdateApiConfigAction
  | UpdateMediaConfigAction
  | UpdateSessionSettingsAction
  | UpdateUiPrefsAction
  | CreateTextRuleAction
  | CreateWorldbookEntryAction
  | OpenSettingsTabAction
  | ToggleViewAction;

// ───────────────────────────── 校验 ─────────────────────────────

export type RejectCode =
  | 'malformed_action'
  | 'unknown_action'
  | 'sensitive_field'
  | 'unknown_field'
  | 'bad_type'
  | 'bad_enum'
  | 'bad_shape'
  | 'bad_reference';

export interface ValidationOk {
  ok: true;
  action: AgentAction;
}

export interface ValidationFail {
  ok: false;
  code: RejectCode;
  /** 给用户看的中文原因 */
  reason: string;
}

export type ValidationResult = ValidationOk | ValidationFail;

const fail = (code: RejectCode, reason: string): ValidationFail => ({ ok: false, code, reason });

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const PATH_SEGMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 永远不允许作为路径片段的名字。
 * 白名单查表用的是普通对象，`specs['__proto__']` 会拿到 Object.prototype 而不是 undefined，
 * 于是「不在白名单」的判断被绕过，coerceBySpec 拿到没有 kind 的对象直接崩。
 */
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

type CoerceResult = { ok: true; value: string | number | boolean } | ValidationFail;

function coerceBySpec(spec: FieldSpec, raw: unknown): CoerceResult {
  switch (spec.kind) {
    case 'number': {
      const num = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
      if (typeof num !== 'number' || !Number.isFinite(num)) {
        return fail('bad_type', `「${spec.label}」需要数字，收到 ${JSON.stringify(raw)}`);
      }
      let value = spec.integer ? Math.round(num) : num;
      // 越界不报错，夹到边界：用户说「创意度调到 5」本意明确，只是不知道上限是 1.5
      if (value < spec.min) value = spec.min;
      if (value > spec.max) value = spec.max;
      // Math.round(-0.4) 得到 -0，夹取对 -0 无效（-0 < 0 为 false），会原样落库
      if (value === 0) value = 0;
      return { ok: true, value };
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return { ok: true, value: raw };
      if (raw === 'true' || raw === 'false') return { ok: true, value: raw === 'true' };
      return fail('bad_type', `「${spec.label}」需要布尔值，收到 ${JSON.stringify(raw)}`);
    }
    case 'enum': {
      // 枚举不做吸附：猜错意图比拒绝更危险
      const hit = spec.values.find((v) => v === raw);
      if (hit === undefined) {
        return fail(
          'bad_enum',
          `「${spec.label}」只能是 ${spec.values.map((v) => String(v)).join(' / ')}，收到 ${JSON.stringify(raw)}`
        );
      }
      return { ok: true, value: hit };
    }
    case 'string': {
      if (typeof raw !== 'string') {
        return fail('bad_type', `「${spec.label}」需要文本，收到 ${JSON.stringify(raw)}`);
      }
      const max = spec.maxLength ?? 4000;
      return { ok: true, value: raw.length > max ? raw.slice(0, max) : raw };
    }
  }
}

/** 校验一个 patch 对象：逐字段查白名单、查敏感、查类型 */
function validatePatch(
  patch: unknown,
  specs: Record<string, FieldSpec>,
  wrap: (patch: Record<string, unknown>) => AgentAction
): ValidationResult {
  if (!isPlainObject(patch)) return fail('malformed_action', 'patch 必须是对象');
  const entries = Object.entries(patch);
  if (entries.length === 0) return fail('malformed_action', 'patch 不能为空');

  const out: Record<string, unknown> = {};
  for (const [path, raw] of entries) {
    const segments = path.split('.');
    if (!segments.every((seg) => PATH_SEGMENT_RE.test(seg))) {
      return fail('malformed_action', `字段路径非法：${path}`);
    }
    if (segments.some((seg) => FORBIDDEN_SEGMENTS.has(seg))) {
      return fail('malformed_action', `字段路径非法：${path}`);
    }
    if (segments.some((seg) => SENSITIVE_KEYS.has(seg))) {
      return fail('sensitive_field', `「${path}」是凭据或接口地址，禁止修改`);
    }
    // 必须用 hasOwnProperty：普通对象上 `specs['constructor']` 等会命中原型链
    if (!Object.prototype.hasOwnProperty.call(specs, path)) {
      return fail('unknown_field', `「${path}」不在可修改范围内`);
    }
    const spec = specs[path];
    const coerced = coerceBySpec(spec, raw);
    if (!coerced.ok) return coerced;
    out[path] = coerced.value;
  }
  return { ok: true, action: wrap(out) };
}

function validateCreateTextRule(raw: unknown): ValidationResult {
  if (!isPlainObject(raw) || !isPlainObject(raw.rule)) {
    return fail('bad_shape', 'create_text_rule 需要 rule 对象');
  }
  const rule = raw.rule;
  if (typeof rule.find !== 'string' || rule.find.trim() === '') {
    return fail('bad_shape', '规则的「查找内容」不能为空');
  }
  const candidate = makeRule({
    name: typeof rule.name === 'string' && rule.name.trim() ? rule.name : '新规则',
    find: rule.find,
    replace: typeof rule.replace === 'string' ? rule.replace : '',
    isRegex: typeof rule.isRegex === 'boolean' ? rule.isRegex : true,
    flags: typeof rule.flags === 'string' ? rule.flags : 'g',
  });
  const err = ruleError(candidate);
  if (err) return fail('bad_shape', `正则语法错误：${err}`);
  return {
    ok: true,
    action: {
      type: 'create_text_rule',
      rule: {
        name: candidate.name,
        find: candidate.find,
        replace: candidate.replace,
        isRegex: candidate.isRegex,
        flags: candidate.flags,
      },
    },
  };
}

function validateCreateWorldbookEntry(raw: unknown): ValidationResult {
  if (!isPlainObject(raw) || !isPlainObject(raw.entry)) {
    return fail('bad_shape', 'create_worldbook_entry 需要 entry 对象');
  }
  const entry = raw.entry;
  if (typeof entry.title !== 'string' || entry.title.trim() === '') {
    return fail('bad_shape', '词条标题不能为空');
  }
  if (typeof entry.content !== 'string' || entry.content.trim() === '') {
    return fail('bad_shape', '词条正文不能为空');
  }
  const keywords = Array.isArray(entry.keywords)
    ? entry.keywords.filter((k): k is string => typeof k === 'string' && k.trim() !== '')
    : [];
  const worldbookId = typeof raw.worldbookId === 'string' ? raw.worldbookId : undefined;
  return {
    ok: true,
    action: {
      type: 'create_worldbook_entry',
      worldbookId,
      entry: {
        title: entry.title,
        keywords,
        content: entry.content,
        alwaysActive: typeof entry.alwaysActive === 'boolean' ? entry.alwaysActive : false,
        enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
      },
    },
  };
}

/**
 * 校验单条 Action。
 * 返回的 Action 已经过类型规整与范围夹取，可直接用于预览与落库。
 */
export function validateAction(raw: unknown): ValidationResult {
  if (!isPlainObject(raw)) return fail('malformed_action', 'Action 必须是对象');
  const type = raw.type;
  if (typeof type !== 'string') return fail('malformed_action', 'Action 缺少 type');

  switch (type) {
    case 'update_api_config':
      return validatePatch(raw.patch, API_CONFIG_SPECS, (patch) => ({ type, patch }));
    case 'update_media_config':
      return validatePatch(raw.patch, MEDIA_CONFIG_SPECS, (patch) => ({ type, patch }));
    case 'update_session_settings':
      return validatePatch(raw.patch, SESSION_SPECS, (patch) => ({ type, patch }));
    case 'update_ui_prefs':
      return validatePatch(raw.patch, UI_PREF_SPECS, (patch) => ({ type, patch }));
    case 'create_text_rule':
      return validateCreateTextRule(raw);
    case 'create_worldbook_entry':
      return validateCreateWorldbookEntry(raw);
    case 'open_settings_tab': {
      const tab = raw.tab;
      if (typeof tab !== 'string') return fail('bad_type', 'tab 必须是字符串');
      const hit = SETTINGS_TABS.find((t) => t === tab);
      if (!hit) {
        return fail('bad_enum', `设置页只能是 ${SETTINGS_TABS.join(' / ')}，收到 ${JSON.stringify(tab)}`);
      }
      return { ok: true, action: { type, tab: hit } };
    }
    case 'toggle_view': {
      const view = raw.view;
      if (typeof view !== 'string') return fail('bad_type', 'view 必须是字符串');
      const hit = TOGGLE_VIEWS.find((v) => v === view);
      if (!hit) {
        return fail('bad_enum', `视图只能是 ${TOGGLE_VIEWS.join(' / ')}，收到 ${JSON.stringify(view)}`);
      }
      return { ok: true, action: { type, view: hit } };
    }
    default:
      return fail('unknown_action', `不支持的 Action：${type}`);
  }
}

// ───────────────────────────── 引用存在性校验 ─────────────────────────────

export interface ActionRefIndex {
  personaIds: string[];
  worldbookIds: string[];
}

/**
 * 白名单只能保证「字段名合法」，保证不了「引用的 id 真的存在」。
 * 这一层在落库前用 store 的真实 id 集合再过一遍：引用了不存在的面具或世界书，
 * 整条 Action 丢弃并说明原因，避免把存档指到一个空引用上。
 *
 * `worldbookId` 传空串是合法语义（显式不绑定），不算「不存在」。
 */
export function filterActionsByExistingRefs(
  actions: AgentAction[],
  refs: ActionRefIndex
): { kept: AgentAction[]; dropped: Array<{ action: AgentAction; reason: string }> } {
  const personas = new Set(refs.personaIds);
  const worldbooks = new Set(refs.worldbookIds);
  const kept: AgentAction[] = [];
  const dropped: Array<{ action: AgentAction; reason: string }> = [];

  for (const action of actions) {
    if (action.type === 'update_session_settings') {
      const personaId = action.patch.personaId;
      if (typeof personaId === 'string' && personaId !== '' && !personas.has(personaId)) {
        dropped.push({ action, reason: `面具不存在：${personaId}` });
        continue;
      }
      const worldbookId = action.patch.worldbookId;
      if (typeof worldbookId === 'string' && worldbookId !== '' && !worldbooks.has(worldbookId)) {
        dropped.push({ action, reason: `世界书不存在：${worldbookId}` });
        continue;
      }
    }
    if (action.type === 'create_worldbook_entry') {
      const id = action.worldbookId;
      if (typeof id === 'string' && id !== '' && !worldbooks.has(id)) {
        dropped.push({ action, reason: `世界书不存在：${id}` });
        continue;
      }
    }
    kept.push(action);
  }
  return { kept, dropped };
}

/**
 * `create_worldbook_entry` 没显式指定世界书时，落到「存档实际生效的那一本」。
 * 存档没绑定世界书时会继承主角角色卡自带的世界书——直接拿 `session.worldbookId` 会漏掉这层继承，
 * 报成「未绑定」。
 */
export function withResolvedWorldbookTarget(
  actions: AgentAction[],
  resolvedWorldbookId: string
): AgentAction[] {
  return actions.map((action) => {
    if (action.type !== 'create_worldbook_entry') return action;
    if (action.worldbookId !== undefined && action.worldbookId !== '') return action;
    return { ...action, worldbookId: resolvedWorldbookId };
  });
}

// ───────────────────────────── 计划 ─────────────────────────────

export interface ManualHit {
  id: string;
  title: string;
  content: string;
}

export interface AgentPlan {
  /** 给用户看的自然语言回复 */
  reply: string;
  /** 已通过校验的变更；被拒绝的不会出现在这里 */
  actions: AgentAction[];
  /** 手册引用来源 id */
  citations: string[];
  /** 被拒绝的原始 Action 及原因，用于在界面里告知用户 */
  rejected: Array<{ raw: unknown; code: RejectCode; reason: string }>;
  engine: 'online' | 'offline';
}

export interface PlanContext {
  /** 手册检索回调；M1 第 2 步接入 manualKnowledge 后由调用方传入 */
  searchManual?: (query: string) => ManualHit[];
}

/**
 * 校验模型返回的整份计划。
 * 单条 Action 非法时**不中断整份计划**：其余合法项照常生效，被拒项进 rejected 供界面提示。
 */
export function validatePlan(raw: unknown): AgentPlan {
  const empty: AgentPlan = { reply: '', actions: [], citations: [], rejected: [], engine: 'online' };
  if (!isPlainObject(raw)) return empty;

  const reply = typeof raw.reply === 'string' ? raw.reply : '';
  const citations = Array.isArray(raw.citations)
    ? raw.citations.filter((c): c is string => typeof c === 'string')
    : [];
  const rawActions = Array.isArray(raw.actions) ? raw.actions : [];

  const actions: AgentAction[] = [];
  const rejected: AgentPlan['rejected'] = [];
  for (const item of rawActions) {
    const res = validateAction(item);
    if (res.ok) actions.push(res.action);
    else rejected.push({ raw: item, code: res.code, reason: res.reason });
  }
  return { reply, actions, citations, rejected, engine: 'online' };
}

// ───────────────────────────── 离线兜底 ─────────────────────────────

const THEME_DARK_RE = /深色|暗色|夜间|黑夜|暗黑|\bdark\b/i;
const THEME_LIGHT_RE = /浅色|亮色|日间|白天|明亮|\blight\b/i;
const ENTER_NEWLINE_RE = /回车.{0,6}换行|换行.{0,6}回车|enter.{0,6}换行/i;
const ENTER_SEND_RE = /回车.{0,6}发送|发送.{0,6}回车|enter.{0,6}发送/i;
const READ_ON_RE = /(开启|打开|启用|开一下).{0,8}朗读|朗读.{0,6}(开启|打开|启用)/;
const READ_OFF_RE = /(关闭|关掉|停用|别|不要).{0,8}朗读|朗读.{0,6}(关闭|关掉|停用)/;
const SUMMARY_ON_RE = /(开启|打开|启用|开一下).{0,8}(自动摘要|自动总结)|(自动摘要|自动总结).{0,6}(开启|打开|启用)/;
const SUMMARY_OFF_RE = /(关闭|关掉|停用).{0,8}(自动摘要|自动总结)|(自动摘要|自动总结).{0,6}(关闭|关掉|停用)/;
const RAG_ON_RE = /(开启|打开|启用|开一下).{0,8}(rag|历史记忆|记忆检索)|(rag|历史记忆|记忆检索).{0,6}(开启|打开|启用)/i;
const RAG_OFF_RE = /(关闭|关掉|停用).{0,8}(rag|历史记忆|记忆检索)|(rag|历史记忆|记忆检索).{0,6}(关闭|关掉|停用)/i;
const THINKING_OFF_RE = /(关闭|关掉|禁用|停用).{0,8}(思考|推理)|(思考|推理).{0,6}(关闭|关掉|禁用|停用)/;
const THINKING_ON_RE = /(开启|打开|启用).{0,8}(思考|推理)|(思考|推理).{0,6}(开启|打开|启用)/;
const AFFECTION_ON_RE = /(开启|打开|启用).{0,8}(好感度|情绪追踪)|(好感度|情绪追踪).{0,6}(开启|打开|启用)/;
const AFFECTION_OFF_RE = /(关闭|关掉|停用).{0,8}(好感度|情绪追踪)|(好感度|情绪追踪).{0,6}(关闭|关掉|停用)/;
const TRPG_COC_RE = /coc|克苏鲁/i;
const TRPG_DND_RE = /dnd|d20|龙与地下城/i;
const TRPG_CUSTOM_RE = /通用骰子|自由投骰/i;
const TRPG_OFF_RE = /(关闭|关掉|停用|取消).{0,8}(跑团|规则驱动|trpg)|纯叙事/i;
const SOLO_RE = /单人|独白|单线|\bsolo\b/i;
const MULTI_RE = /多人|同场|\bmulti\b/i;
const MORE_IMAGINATIVE_RE = /更有(想象力|创意|发散)|脑洞.{0,4}(大|开)|创意.{0,4}(高|拉满)/;
const MORE_RIGOROUS_RE = /更(严谨|保守|稳定|收敛)|别那么(跳|发散)/;

const TAB_KEYWORDS: Array<{ tab: SettingsTabId; re: RegExp }> = [
  { tab: 'characters', re: /登场角色|角色卡|角色面板|建卡|立绘/ },
  { tab: 'worldbooks', re: /世界书|世界观|词条/ },
  { tab: 'personas', re: /面具|身份|persona/i },
  { tab: 'plot', re: /剧情玩法|大纲|阶段目标|跑团设置/ },
  { tab: 'memory', re: /剧情记忆|摘要|总结|rag|embedding/i },
  { tab: 'preset', re: /预设|编排|提示词预设/ },
  { tab: 'text', re: /正文|正则|清洗|字号|排版/ },
  { tab: 'api', re: /接口|模型|旁路|api\s*key|温度|上下文长度|中转|代理|余额/i },
  { tab: 'media', re: /生图|语音|朗读|tts|画风/i },
  { tab: 'extensions', re: /扩展|插件|沙盒/ },
  { tab: 'sync', re: /同步|备份|导入导出/ },
];

/**
 * 否定词出现在命中位置之前（可隔着几个字）。
 * 「不要深色」「别用暗色」「不要开启朗读」都是**取消**而非**设置**，
 * 早期实现只看关键词、不看否定，于是把「不要深色」执行成了「设为深色」。
 */
const NEGATION_PREFIX_RE = /(?:不要|别|不用|不必|取消|关掉|关闭|停用|去掉|移除|甭|勿|不|没)[^，。,.!！?？\s]{0,4}$/;
/** 否定词紧跟在命中位置之后：「把深色关掉」 */
const NEGATION_SUFFIX_RE = /^\s*(?:关掉|关闭|取消|去掉|移除|停用|不要了|别用了|不用了)/;
/**
 * 否定词 + 关闭类关键词 = 双重否定：「不要关闭朗读」意思是「别关」，不是「关掉」。
 *
 * 这类句子单看 `READ_OFF_RE` 会命中（它的候选里本来就有「不要」），匹配起点就在否定词上，
 * 前后都没有可检测的否定词，所以必须单独拦一道，离线一律不猜。
 */
const NEGATED_OFF_RE = /(?:不要|别|不用|不必|甭|勿)[^，。,.!！?？\s]{0,4}(?:关闭|关掉|停用|取消|去掉|移除)/;

/**
 * 命中位置前后是否带否定词。
 *
 * 离线模式没有读当前值的能力，猜错比不猜更糟（用户说「不要深色」却被切成深色），
 * 所以否定句一律不生成 Action，交给引导文案。
 */
function isNegated(text: string, re: RegExp): boolean {
  if (NEGATED_OFF_RE.test(text)) return true;
  const hit = re.exec(text);
  if (!hit) return false;
  const before = text.slice(Math.max(0, hit.index - 8), hit.index);
  if (NEGATION_PREFIX_RE.test(before)) return true;
  const afterStart = hit.index + hit[0].length;
  return NEGATION_SUFFIX_RE.test(text.slice(afterStart, afterStart + 6));
}

/** 关键词命中且未被否定 */
const wants = (text: string, re: RegExp): boolean => re.test(text) && !isNegated(text, re);

/**
 * 离线规则匹配器：未配置 API Key 时也能响应高频指令。
 * 只覆盖意图明确的说法；含糊的一律不猜，返回空计划并附上手册检索结果。
 */
export function planOffline(input: string, ctx: PlanContext = {}): AgentPlan {
  const text = input.trim();
  const plan: AgentPlan = { reply: '', actions: [], citations: [], rejected: [], engine: 'offline' };
  if (!text) {
    plan.reply = '想调什么设置？可以直接说，比如「把主题换成浅色」「开启自动朗读」。';
    return plan;
  }
  const normalized = normalizeFuzzyQuery(text);

  const push = (raw: unknown) => {
    const res = validateAction(raw);
    if (res.ok) plan.actions.push(res.action);
    else plan.rejected.push({ raw, code: res.code, reason: res.reason });
  };
  const said = (parts: string[]) => parts.join('、');

  if (wants(normalized, THEME_DARK_RE) && !THEME_LIGHT_RE.test(normalized)) {
    push({ type: 'update_ui_prefs', patch: { theme: 'dark' } });
  } else if (wants(normalized, THEME_LIGHT_RE) && !THEME_DARK_RE.test(normalized)) {
    push({ type: 'update_ui_prefs', patch: { theme: 'light' } });
  }

  if (wants(normalized, ENTER_NEWLINE_RE)) {
    push({ type: 'update_ui_prefs', patch: { enterKeyMode: 'newline' } });
  } else if (wants(normalized, ENTER_SEND_RE)) {
    push({ type: 'update_ui_prefs', patch: { enterKeyMode: 'send' } });
  }

  if (wants(normalized, READ_ON_RE)) {
    push({ type: 'update_media_config', patch: { 'voice.autoRead': true } });
  } else if (wants(normalized, READ_OFF_RE)) {
    push({ type: 'update_media_config', patch: { 'voice.autoRead': false } });
  }

  if (wants(normalized, SUMMARY_ON_RE)) {
    push({ type: 'update_api_config', patch: { autoSummary: true } });
  } else if (wants(normalized, SUMMARY_OFF_RE)) {
    push({ type: 'update_api_config', patch: { autoSummary: false } });
  }

  if (wants(normalized, RAG_ON_RE)) {
    push({ type: 'update_api_config', patch: { enableRag: true } });
  } else if (wants(normalized, RAG_OFF_RE)) {
    push({ type: 'update_api_config', patch: { enableRag: false } });
  }

  if (wants(normalized, THINKING_OFF_RE)) {
    push({ type: 'update_api_config', patch: { disableThinking: true } });
  } else if (wants(normalized, THINKING_ON_RE)) {
    push({ type: 'update_api_config', patch: { disableThinking: false } });
  }

  if (wants(normalized, AFFECTION_ON_RE)) {
    push({ type: 'update_session_settings', patch: { trackAffection: true } });
  } else if (wants(normalized, AFFECTION_OFF_RE)) {
    push({ type: 'update_session_settings', patch: { trackAffection: false } });
  }

  if (wants(normalized, TRPG_OFF_RE)) {
    push({ type: 'update_session_settings', patch: { 'plot.trpgPreset': 'none' } });
  } else if (wants(normalized, TRPG_COC_RE)) {
    push({ type: 'update_session_settings', patch: { 'plot.trpgPreset': 'coc7' } });
  } else if (wants(normalized, TRPG_DND_RE)) {
    push({ type: 'update_session_settings', patch: { 'plot.trpgPreset': 'dnd5e' } });
  } else if (wants(normalized, TRPG_CUSTOM_RE)) {
    push({ type: 'update_session_settings', patch: { 'plot.trpgPreset': 'custom' } });
  }

  if (wants(normalized, SOLO_RE) && !MULTI_RE.test(normalized)) {
    push({ type: 'update_session_settings', patch: { sceneMode: 'solo' } });
  } else if (wants(normalized, MULTI_RE) && !SOLO_RE.test(normalized)) {
    push({ type: 'update_session_settings', patch: { sceneMode: 'multi' } });
  }

  // 相对调整需要读当前值，交给在线引擎；离线只做绝对意图
  if (MORE_IMAGINATIVE_RE.test(normalized) || MORE_RIGOROUS_RE.test(normalized)) {
    plan.reply = '「更发散 / 更严谨」这类相对调整需要读取当前参数，请配置接口后由在线引擎处理。';
  }

  if (/故事图|剧情图|关系图/.test(normalized)) {
    push({ type: 'toggle_view', view: 'storyGraph' });
  } else if (/剧场|舞台/.test(normalized)) {
    push({ type: 'toggle_view', view: 'theater' });
  } else if (plan.actions.length === 0) {
    const hitTab = TAB_KEYWORDS.find((k) => k.re.test(normalized));
    if (hitTab && /(打开|跳转|去|进入|看看|设置|配置|在哪|怎么调|想改|调整|管理)/.test(normalized)) {
      push({ type: 'open_settings_tab', tab: hitTab.tab });
    }
  }

  // 手册检索由调用方注入；它出错不该让整个离线兜底崩掉
  let manual: ManualHit[] = [];
  try {
    manual = ctx.searchManual?.(text) ?? [];
  } catch {
    manual = [];
  }
  plan.citations = manual.map((m) => m.id);

  if (plan.actions.length > 0) {
    const labels = plan.actions.map((a) => describeAction(a).label);
    const recognized = `离线模式已识别：${said(labels)}。确认无误后点应用。`;
    // 相对调整的提示不能被覆盖：否则用户以为「更有想象力」也被处理了
    plan.reply = plan.reply ? `${plan.reply}\n${recognized}` : recognized;
  } else if (!plan.reply) {
    plan.reply = manual.length
      ? `没识别出要改的设置，先给你查了手册：${manual.map((m) => m.title).join('、')}。`
      : '没识别出要改的设置。可以说「主题换成浅色」「开启自动朗读」「切到 CoC 跑团」这类明确的指令。';
  }
  return plan;
}

// ───────────────────────────── 应用与快照 ─────────────────────────────

/** 工作台允许触碰的状态切片 */
export interface WorkbenchState {
  apiConfig: ApiConfig;
  mediaConfig: MediaConfig;
  textRules: TextRule[];
  worldbooks: Worldbook[];
  session: ChatSession;
}

/** UI 偏好端口：把 localStorage / DOM 副作用挡在纯逻辑之外 */
export interface UiPrefsPort {
  readTheme(): ThemeValue;
  writeTheme(value: ThemeValue): void;
  readEnterKeyMode(): EnterKeyValue;
  writeEnterKeyMode(value: EnterKeyValue): void;
}

export const UI_PREF_STORAGE_KEYS = {
  theme: 'starlore.theme',
  enterKeyMode: 'starlore.enterKeyMode',
} as const;

/**
 * 事件名定义在 `workbenchEvents.ts`，这里只做转发：
 * ChatView 只需要事件名，不该为此拽进整个工作台模块。
 */
export { ENTER_KEY_SYNC_EVENT, TOGGLE_VIEW_EVENT } from './workbenchEvents.ts';
/** 浏览器实现：读写 localStorage，并同步 <html data-theme> 与回车行为事件 */
export function createBrowserUiPrefs(): UiPrefsPort {
  return {
    readTheme() {
      if (typeof document === 'undefined') return 'dark';
      return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    },
    writeTheme(value) {
      try {
        window.localStorage.setItem(UI_PREF_STORAGE_KEYS.theme, value);
      } catch {
        // 隐私模式下写不进去：本次会话内仍生效
      }
      document.documentElement.setAttribute('data-theme', value);
    },
    readEnterKeyMode() {
      try {
        return window.localStorage.getItem(UI_PREF_STORAGE_KEYS.enterKeyMode) === 'newline'
          ? 'newline'
          : 'send';
      } catch {
        return 'send';
      }
    },
    writeEnterKeyMode(value) {
      try {
        window.localStorage.setItem(UI_PREF_STORAGE_KEYS.enterKeyMode, value);
      } catch {
        // 同上
      }
      window.dispatchEvent(new CustomEvent<EnterKeyValue>(ENTER_KEY_SYNC_EVENT, { detail: value }));
    },
  };
}

/** 内存实现：单测与演示用 */
export function createMemoryUiPrefs(
  initial: { theme?: ThemeValue; enterKeyMode?: EnterKeyValue } = {}
): UiPrefsPort & { current(): { theme: ThemeValue; enterKeyMode: EnterKeyValue } } {
  let theme: ThemeValue = initial.theme ?? 'dark';
  let enterKeyMode: EnterKeyValue = initial.enterKeyMode ?? 'send';
  return {
    readTheme: () => theme,
    writeTheme: (v) => {
      theme = v;
    },
    readEnterKeyMode: () => enterKeyMode,
    writeEnterKeyMode: (v) => {
      enterKeyMode = v;
    },
    current: () => ({ theme, enterKeyMode }),
  };
}

export interface FieldChange {
  path: string;
  label: string;
  from: unknown;
  to: unknown;
  /** 仅本地生效的字段，预览里要标出来 */
  localOnly?: boolean;
}

export interface NavigationIntent {
  kind: 'settings_tab' | 'view';
  target: string;
}

export interface ApplyResult {
  state: WorkbenchState;
  changes: FieldChange[];
  navigations: NavigationIntent[];
}

export interface WorkbenchSnapshot {
  apiConfig: ApiConfig;
  mediaConfig: MediaConfig;
  textRules: TextRule[];
  worldbooks: Worldbook[];
  session: ChatSession;
  /**
   * session.worldbookId 这个键当时是否存在。
   * 缺失表示「继承主角的世界书」，与显式空串「不绑定」是两回事，撤销时必须原样还原。
   */
  worldbookIdKeyPresent: boolean;
  ui: { theme: ThemeValue; enterKeyMode: EnterKeyValue };
}

/** 拍快照：必须在应用任何变更之前调用 */
export function captureSnapshot(state: WorkbenchState, ui: UiPrefsPort): WorkbenchSnapshot {
  return {
    apiConfig: state.apiConfig,
    mediaConfig: state.mediaConfig,
    textRules: state.textRules,
    worldbooks: state.worldbooks,
    session: state.session,
    worldbookIdKeyPresent: Object.prototype.hasOwnProperty.call(state.session, 'worldbookId'),
    ui: { theme: ui.readTheme(), enterKeyMode: ui.readEnterKeyMode() },
  };
}

function readPath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const seg of path.split('.')) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

/** 沿路径逐层浅拷贝后写入，不改动入参 */
function writePath<T extends object>(root: T, path: string, value: unknown): T {
  const segs = path.split('.');
  const clone: Record<string, unknown> = { ...(root as Record<string, unknown>) };
  let cursor: Record<string, unknown> = clone;
  for (let i = 0; i < segs.length - 1; i += 1) {
    const seg = segs[i];
    const next = cursor[seg];
    const nextClone = isPlainObject(next) ? { ...next } : {};
    cursor[seg] = nextClone;
    cursor = nextClone;
  }
  cursor[segs[segs.length - 1]] = value;
  return clone as T;
}

/**
 * 查字段规格。
 *
 * 必须用 hasOwnProperty：`applyActions` 是导出的公共函数，UI 层直接把 Action 数组传进来，
 * 用 `specs[path]` 查表时 `__proto__` 会拿到 Object.prototype（truthy），
 * 于是 writePath 走到 `cursor['__proto__'] = value` 把对象原型换掉。
 * 正常链路已被 validateAction 挡住，这里是纵深防御。
 */
function lookupSpec(
  specs: Record<string, FieldSpec>,
  path: string
): FieldSpec | undefined {
  return Object.prototype.hasOwnProperty.call(specs, path) ? specs[path] : undefined;
}

/** 人类可读的 Action 描述，用于变更预览标题 */
export function describeAction(action: AgentAction): { label: string; detail: string } {
  switch (action.type) {
    case 'update_api_config':
      return { label: '接口与模型参数', detail: Object.keys(action.patch).join('、') };
    case 'update_media_config':
      return { label: '生图与语音', detail: Object.keys(action.patch).join('、') };
    case 'update_session_settings':
      return { label: '当前存档设置', detail: Object.keys(action.patch).join('、') };
    case 'update_ui_prefs':
      return { label: '界面偏好', detail: Object.keys(action.patch).join('、') };
    case 'create_text_rule':
      return { label: '新建正文规则', detail: action.rule.name ?? action.rule.find };
    case 'create_worldbook_entry':
      return { label: '新建世界书词条', detail: action.entry.title };
    case 'open_settings_tab':
      return { label: '打开设置页', detail: action.tab };
    case 'toggle_view':
      return { label: '切换视图', detail: action.view };
  }
}

/**
 * 应用一份已校验的变更计划。
 * 纯函数：不改动入参 state；UI 偏好通过端口写入。
 */
export function applyActions(
  state: WorkbenchState,
  actions: AgentAction[],
  ui: UiPrefsPort
): ApplyResult {
  let next: WorkbenchState = {
    apiConfig: state.apiConfig,
    mediaConfig: state.mediaConfig,
    textRules: state.textRules,
    worldbooks: state.worldbooks,
    session: state.session,
  };
  const changes: FieldChange[] = [];
  const navigations: NavigationIntent[] = [];

  const record = (path: string, spec: FieldSpec, from: unknown, to: unknown) => {
    changes.push({ path, label: spec.label, from, to, localOnly: spec.localOnly });
  };

  for (const action of actions) {
    switch (action.type) {
      case 'update_api_config': {
        for (const [path, value] of Object.entries(action.patch)) {
          const spec = lookupSpec(API_CONFIG_SPECS, path);
          if (!spec) continue;
          const from = readPath(next.apiConfig, path);
          if (from === value) continue;
          record(path, spec, from, value);
          next = { ...next, apiConfig: writePath(next.apiConfig, path, value) };
        }
        break;
      }
      case 'update_media_config': {
        for (const [path, value] of Object.entries(action.patch)) {
          const spec = lookupSpec(MEDIA_CONFIG_SPECS, path);
          if (!spec) continue;
          const from = readPath(next.mediaConfig, path);
          if (from === value) continue;
          record(path, spec, from, value);
          next = { ...next, mediaConfig: writePath(next.mediaConfig, path, value) };
        }
        break;
      }
      case 'update_session_settings': {
        for (const [path, value] of Object.entries(action.patch)) {
          const spec = lookupSpec(SESSION_SPECS, path);
          if (!spec) continue;
          const from = readPath(next.session, path);
          if (from === value) continue;
          record(path, spec, from, value);
          next = { ...next, session: writePath(next.session, path, value) };
        }
        break;
      }
      case 'update_ui_prefs': {
        for (const [path, value] of Object.entries(action.patch)) {
          const spec = lookupSpec(UI_PREF_SPECS, path);
          if (!spec) continue;
          if (path === 'theme') {
            const from = ui.readTheme();
            if (from === value) continue;
            record(path, spec, from, value);
            ui.writeTheme(value as ThemeValue);
          } else if (path === 'enterKeyMode') {
            const from = ui.readEnterKeyMode();
            if (from === value) continue;
            record(path, spec, from, value);
            ui.writeEnterKeyMode(value as EnterKeyValue);
          }
        }
        break;
      }
      case 'create_text_rule': {
        // RMW：store 只有整体替换入口，所以这里必须读全量再写全量
        const rule = makeRule(action.rule);
        next = { ...next, textRules: [...next.textRules, rule] };
        changes.push({
          path: 'textRules',
          label: '正文规则',
          from: next.textRules.length - 1,
          to: next.textRules.length,
        });
        break;
      }
      case 'create_worldbook_entry': {
        const targetId = action.worldbookId ?? next.session.worldbookId ?? '';
        const index = next.worldbooks.findIndex((w) => w.id === targetId);
        if (index < 0) {
          changes.push({
            path: 'worldbooks',
            label: '世界书',
            from: '未找到',
            to: `目标世界书不存在：${targetId || '(未绑定)'}`,
          });
          break;
        }
        const entry: WorldbookEntry = {
          id: uid('wbe'),
          title: action.entry.title,
          keywords: action.entry.keywords ?? [],
          alwaysActive: action.entry.alwaysActive ?? false,
          content: action.entry.content,
          enabled: action.entry.enabled ?? true,
        };
        const worldbooks = next.worldbooks.slice();
        const target = worldbooks[index];
        worldbooks[index] = { ...target, entries: [...target.entries, entry] };
        next = { ...next, worldbooks };
        changes.push({
          path: `worldbooks[${target.name}].entries`,
          label: '世界书词条',
          from: target.entries.length,
          to: target.entries.length + 1,
        });
        break;
      }
      case 'open_settings_tab':
        navigations.push({ kind: 'settings_tab', target: action.tab });
        break;
      case 'toggle_view':
        navigations.push({ kind: 'view', target: action.view });
        break;
    }
  }

  return { state: next, changes, navigations };
}

/**
 * 回滚到快照。
 * worldbookId 按「键是否存在」原样还原：缺失就删键，保留继承语义。
 */
export function revertSnapshot(snapshot: WorkbenchSnapshot, ui: UiPrefsPort): WorkbenchState {
  const session: ChatSession = { ...snapshot.session };
  if (snapshot.worldbookIdKeyPresent) {
    session.worldbookId = snapshot.session.worldbookId;
  } else {
    delete session.worldbookId;
  }

  ui.writeTheme(snapshot.ui.theme);
  ui.writeEnterKeyMode(snapshot.ui.enterKeyMode);

  return {
    apiConfig: snapshot.apiConfig,
    mediaConfig: snapshot.mediaConfig,
    textRules: snapshot.textRules,
    worldbooks: snapshot.worldbooks,
    session,
  };
}
