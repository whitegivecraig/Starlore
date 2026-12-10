/** Agent 工作台 · 校验层：白名单 + 类型 + 枚举 + 范围 + 引用存在性 */
import type {
  AgentAction, FieldSpec, RejectCode, ValidationFail, ValidationResult,
  ActionRefIndex, AgentPlan,
} from './types.ts';
import { isPlainObject, SENSITIVE_KEYS, SETTINGS_TABS, TOGGLE_VIEWS } from './types.ts';
import { API_CONFIG_SPECS, MEDIA_CONFIG_SPECS, SESSION_SPECS, UI_PREF_SPECS } from './schema.ts';
import { makeRule, ruleError } from '../regexRules.ts';

const fail = (code: RejectCode, reason: string): ValidationFail => ({ ok: false, code, reason });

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
