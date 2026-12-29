/** Agent 工作台 · 校验层：白名单 + 类型 + 枚举 + 范围 + 引用存在性 */
import type {
  AgentAction, FieldSpec, RejectCode, ValidationFail, ValidationResult,
  ActionRefIndex, AgentPlan,
  CreateTextRuleAction, CreateWorldbookEntryAction, CreatePromptPresetAction, CreateWorldbookAction,
} from './types.ts';
import { isPlainObject, SENSITIVE_KEYS, SETTINGS_TABS, TOGGLE_VIEWS } from './types.ts';
import {
  API_CONFIG_SPECS, MEDIA_CONFIG_SPECS, SESSION_SPECS, UI_PREF_SPECS, CREATION_LIMITS,
} from './schema.ts';
import { makeRule, ruleError } from '../regexRules.ts';

const fail = (code: RejectCode, reason: string): ValidationFail => ({ ok: false, code, reason });

const PATH_SEGMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

type RuleDraft = { name?: string; find: string; replace?: string; isRegex?: boolean; flags?: string };

/** 截断而不是拒绝：创作型动作里超长正文很常见，直接丢弃整条对用户更糟 */
function clampText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/** 只截断、不去首尾空白：词条正文里的缩进与排版是用户内容的一部分 */
function sliceText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.length > max ? value.slice(0, max) : value;
}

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
  if (!isPlainObject(raw)) return fail('malformed_action', 'create_text_rule 必须是对象');
  const obj = raw;
  const drafts: { draft: RuleDraft; index: number }[] = [];
  const rulesRaw = obj.rules;
  const batch = Array.isArray(rulesRaw);
  if (batch) {
    (rulesRaw as unknown[]).forEach((item, index) => {
      if (isPlainObject(item)) drafts.push({ draft: item as RuleDraft, index });
    });
    if (drafts.length === 0) return fail('bad_shape', 'rules 里没有可用的规则');
  } else if (isPlainObject(obj.rule)) {
    drafts.push({ draft: obj.rule as RuleDraft, index: 0 });
  } else {
    return fail('bad_shape', 'create_text_rule 需要 rule 对象或 rules 数组');
  }

  if (drafts.length > CREATION_LIMITS.textRules) {
    return fail('bad_shape', `一次最多新建 ${CREATION_LIMITS.textRules} 条规则，收到 ${drafts.length} 条`);
  }

  const rules: NonNullable<CreateTextRuleAction['rules']> = [];
  for (const { draft, index } of drafts) {
    const where = drafts.length > 1 ? `第 ${index + 1} 条规则：` : '';
    if (typeof draft.find !== 'string' || draft.find.trim() === '') {
      return fail('bad_shape', `${where}「查找内容」不能为空`);
    }
    if (draft.find.length > CREATION_LIMITS.textRulePatternChars) {
      return fail(
        'bad_shape',
        `${where}查找内容过长（上限 ${CREATION_LIMITS.textRulePatternChars} 字，当前 ${draft.find.length} 字），请拆成多条规则`
      );
    }
    const candidate = makeRule({
      name: clampText(draft.name, CREATION_LIMITS.textRuleNameChars) || '新规则',
      find: draft.find,
      replace: typeof draft.replace === 'string' ? draft.replace : '',
      isRegex: typeof draft.isRegex === 'boolean' ? draft.isRegex : true,
      flags: typeof draft.flags === 'string' ? draft.flags : 'g',
    });
    const err = ruleError(candidate);
    if (err) return fail('bad_shape', `${where}正则语法错误：${err}`);
    rules.push({
      name: candidate.name,
      find: candidate.find,
      replace: candidate.replace,
      isRegex: candidate.isRegex,
      flags: candidate.flags,
    });
  }

  // 单条仍按旧形状返回，批量才带 rules，方便既有调用方与预览文案继续工作
  if (rules.length === 1 && !batch) {
    return { ok: true, action: { type: 'create_text_rule', rule: rules[0] } };
  }
  return { ok: true, action: { type: 'create_text_rule', rules } };
}

type EntryDraft = {
  title: string;
  keywords?: string[];
  content: string;
  alwaysActive?: boolean;
  enabled?: boolean;
};

function validateCreateWorldbookEntry(raw: unknown): ValidationResult {
  if (!isPlainObject(raw)) return fail('malformed_action', 'create_worldbook_entry 必须是对象');
  const obj = raw;
  const drafts: { draft: EntryDraft; index: number }[] = [];
  const entriesRaw = obj.entries;
  const batch = Array.isArray(entriesRaw);
  if (batch) {
    (entriesRaw as unknown[]).forEach((item, index) => {
      if (isPlainObject(item)) drafts.push({ draft: item as unknown as EntryDraft, index });
    });
    if (drafts.length === 0) return fail('bad_shape', 'entries 里没有可用的词条');
  } else if (isPlainObject(obj.entry)) {
    drafts.push({ draft: obj.entry as unknown as EntryDraft, index: 0 });
  } else {
    return fail('bad_shape', 'create_worldbook_entry 需要 entry 对象或 entries 数组');
  }

  if (drafts.length > CREATION_LIMITS.worldbookEntries) {
    return fail(
      'bad_shape',
      `一次最多写入 ${CREATION_LIMITS.worldbookEntries} 条词条，收到 ${drafts.length} 条`
    );
  }

  const entries: NonNullable<CreateWorldbookEntryAction['entries']> = [];
  for (const { draft, index } of drafts) {
    const where = drafts.length > 1 ? `第 ${index + 1} 条词条：` : '';
    const title = sliceText(draft.title, CREATION_LIMITS.worldbookEntryTitleChars);
    const content = sliceText(draft.content, CREATION_LIMITS.worldbookEntryContentChars);
    if (!title.trim()) return fail('bad_shape', `${where}词条标题不能为空`);
    if (!content.trim()) return fail('bad_shape', `${where}词条正文不能为空`);
    const keywords = Array.isArray(draft.keywords)
      ? draft.keywords
          .filter((k): k is string => typeof k === 'string' && k.trim() !== '')
          .slice(0, CREATION_LIMITS.worldbookEntryKeywords)
      : [];
    entries.push({
      title,
      keywords,
      content,
      alwaysActive: typeof draft.alwaysActive === 'boolean' ? draft.alwaysActive : false,
      enabled: typeof draft.enabled === 'boolean' ? draft.enabled : true,
    });
  }

  const worldbookId = typeof obj.worldbookId === 'string' ? obj.worldbookId : undefined;
  if (entries.length === 1 && !batch) {
    return { ok: true, action: { type: 'create_worldbook_entry', worldbookId, entry: entries[0] } };
  }
  return { ok: true, action: { type: 'create_worldbook_entry', worldbookId, entries } };
}

const PRESET_BASES = ['current', 'default', 'immersive_strict', 'trpg_dm', 'lite_fast'] as const;
const PRESET_TEMPLATES = ['default', 'immersive_strict', 'trpg_dm', 'lite_fast'] as const;

function validateCreatePromptPreset(raw: unknown): ValidationResult {
  if (!isPlainObject(raw)) return fail('malformed_action', 'create_prompt_preset 必须是对象');
  const blocksRaw = raw.blocks;
  if (!Array.isArray(blocksRaw) || blocksRaw.length === 0) {
    return fail('bad_shape', 'create_prompt_preset 需要 blocks 数组');
  }
  if (blocksRaw.length > CREATION_LIMITS.presetBlocks) {
    return fail(
      'bad_shape',
      `一次最多新增 ${CREATION_LIMITS.presetBlocks} 个提示块，收到 ${blocksRaw.length} 个`
    );
  }

  const baseRaw = raw.base;
  let base: CreatePromptPresetAction['base'] = 'current';
  if (baseRaw !== undefined) {
    if (typeof baseRaw !== 'string' || !PRESET_BASES.some((b) => b === baseRaw)) {
      return fail('bad_enum', `base 只能是 ${PRESET_BASES.join(' / ')}，收到 ${JSON.stringify(baseRaw)}`);
    }
    base = baseRaw as CreatePromptPresetAction['base'];
  }

  const blocks: CreatePromptPresetAction['blocks'] = [];
  for (let i = 0; i < blocksRaw.length; i += 1) {
    const item = blocksRaw[i];
    if (!isPlainObject(item)) return fail('bad_shape', `第 ${i + 1} 个提示块不是对象`);
    const name = clampText(item.name, CREATION_LIMITS.presetBlockNameChars);
    const content = clampText(item.content, CREATION_LIMITS.presetBlockContentChars);
    if (!name) return fail('bad_shape', `第 ${i + 1} 个提示块缺少名称`);
    if (!content) return fail('bad_shape', `第 ${i + 1} 个提示块正文不能为空`);
    const roleRaw = item.role === undefined ? 'system' : item.role;
    if (roleRaw !== 'system' && roleRaw !== 'user' && roleRaw !== 'assistant') {
      return fail('bad_enum', `第 ${i + 1} 个提示块 role 只能是 system / user / assistant`);
    }
    const positionRaw = item.position === undefined ? 'default' : item.position;
    if (positionRaw !== 'default' && positionRaw !== 'at_depth') {
      return fail('bad_enum', `第 ${i + 1} 个提示块 position 只能是 default / at_depth`);
    }
    let depth: number | undefined;
    if (positionRaw === 'at_depth') {
      const num = typeof item.depth === 'string' && item.depth.trim() !== '' ? Number(item.depth) : item.depth;
      if (num !== undefined && (typeof num !== 'number' || !Number.isFinite(num))) {
        return fail('bad_type', `第 ${i + 1} 个提示块的 depth 需要数字`);
      }
      depth = typeof num === 'number' ? Math.min(12, Math.max(0, Math.round(num))) : 4;
    }
    blocks.push({
      name,
      role: roleRaw,
      content,
      enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
      position: positionRaw,
      ...(depth === undefined ? {} : { depth }),
    });
  }

  return {
    ok: true,
    action: {
      type: 'create_prompt_preset',
      base,
      name: clampText(raw.name, CREATION_LIMITS.presetNameChars) || undefined,
      blocks,
    },
  };
}

function validateApplyPromptTemplate(raw: unknown): ValidationResult {
  if (!isPlainObject(raw)) return fail('malformed_action', 'apply_prompt_template 必须是对象');
  const template = PRESET_TEMPLATES.find((t) => t === raw.template);
  if (!template) {
    return fail('bad_enum', `template 只能是 ${PRESET_TEMPLATES.join(' / ')}`);
  }
  return { ok: true, action: { type: 'apply_prompt_template', template } };
}

function validateCreateCharacter(raw: unknown): ValidationResult {
  if (!isPlainObject(raw) || !isPlainObject(raw.character)) {
    return fail('bad_shape', 'create_character 需要 character 对象');
  }
  const c = raw.character;
  const name = clampText(c.name, CREATION_LIMITS.characterNameChars);
  if (!name) return fail('bad_shape', '角色姓名不能为空');
  const personality = clampText(c.personality, CREATION_LIMITS.characterFieldChars);
  if (!personality) return fail('bad_shape', '角色性格设定不能为空');

  const opt = (value: unknown) => clampText(value, CREATION_LIMITS.characterFieldChars);
  const avatar = clampText(c.avatar, CREATION_LIMITS.characterAvatarChars);

  return {
    ok: true,
    action: {
      type: 'create_character',
      character: {
        name,
        personality,
        ...(avatar ? { avatar } : {}),
        ...(opt(c.tagline) ? { tagline: opt(c.tagline) } : {}),
        ...(opt(c.scenario) ? { scenario: opt(c.scenario) } : {}),
        ...(opt(c.speakingStyle) ? { speakingStyle: opt(c.speakingStyle) } : {}),
        ...(opt(c.firstMessage) ? { firstMessage: opt(c.firstMessage) } : {}),
        ...(opt(c.exampleDialogue) ? { exampleDialogue: opt(c.exampleDialogue) } : {}),
        ...(opt(c.appearance) ? { appearance: opt(c.appearance) } : {}),
        ...(typeof c.worldbookId === 'string' && c.worldbookId ? { worldbookId: c.worldbookId } : {}),
        addToScene: typeof c.addToScene === 'boolean' ? c.addToScene : true,
      },
    },
  };
}

function validateCreatePersona(raw: unknown): ValidationResult {
  if (!isPlainObject(raw) || !isPlainObject(raw.persona)) {
    return fail('bad_shape', 'create_persona 需要 persona 对象');
  }
  const p = raw.persona;
  const name = clampText(p.name, CREATION_LIMITS.personaNameChars);
  if (!name) return fail('bad_shape', '面具姓名不能为空');
  const description = clampText(p.description, CREATION_LIMITS.characterFieldChars);
  if (!description) return fail('bad_shape', '面具设定不能为空');
  const avatar = clampText(p.avatar, CREATION_LIMITS.characterAvatarChars);
  return {
    ok: true,
    action: {
      type: 'create_persona',
      persona: { name, description, ...(avatar ? { avatar } : {}) },
    },
  };
}

function validateCreateWorldbook(raw: unknown): ValidationResult {
  if (!isPlainObject(raw)) return fail('malformed_action', 'create_worldbook 必须是对象');
  const obj = raw;
  if (!isPlainObject(obj.worldbook)) {
    return fail('bad_shape', 'create_worldbook 需要 worldbook 对象');
  }
  const wb = obj.worldbook;
  const name = clampText(wb.name, CREATION_LIMITS.worldbookNameChars);
  if (!name) return fail('bad_shape', '世界观名称不能为空');

  const entriesRaw = Array.isArray(wb.entries) ? wb.entries : [];
  if (entriesRaw.length > CREATION_LIMITS.worldbookEntries) {
    return fail(
      'bad_shape',
      `一本世界书一次最多写入 ${CREATION_LIMITS.worldbookEntries} 条词条，收到 ${entriesRaw.length} 条`
    );
  }
  const entries: NonNullable<CreateWorldbookAction['worldbook']['entries']> = [];
  for (let i = 0; i < entriesRaw.length; i += 1) {
    const item = entriesRaw[i];
    if (!isPlainObject(item)) return fail('bad_shape', `第 ${i + 1} 条词条不是对象`);
    const title = sliceText(item.title, CREATION_LIMITS.worldbookEntryTitleChars);
    const content = sliceText(item.content, CREATION_LIMITS.worldbookEntryContentChars);
    if (!title.trim()) return fail('bad_shape', `第 ${i + 1} 条词条缺少标题`);
    if (!content.trim()) return fail('bad_shape', `第 ${i + 1} 条词条正文不能为空`);
    const keywords = Array.isArray(item.keywords)
      ? item.keywords
          .filter((k): k is string => typeof k === 'string' && k.trim() !== '')
          .slice(0, CREATION_LIMITS.worldbookEntryKeywords)
      : [];
    entries.push({
      title,
      keywords,
      content,
      alwaysActive: typeof item.alwaysActive === 'boolean' ? item.alwaysActive : false,
      enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
    });
  }

  const globalLore = clampText(wb.globalLore, CREATION_LIMITS.characterFieldChars * 2);
  return {
    ok: true,
    action: {
      type: 'create_worldbook',
      worldbook: {
        name,
        description: clampText(wb.description, CREATION_LIMITS.characterFieldChars),
        globalLore,
        entries,
      },
      bindToSession: typeof obj.bindToSession === 'boolean' ? obj.bindToSession : true,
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
    case 'create_prompt_preset':
      return validateCreatePromptPreset(raw);
    case 'apply_prompt_template':
      return validateApplyPromptTemplate(raw);
    case 'create_character':
      return validateCreateCharacter(raw);
    case 'create_persona':
      return validateCreatePersona(raw);
    case 'create_worldbook':
      return validateCreateWorldbook(raw);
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
    if (action.type === 'create_character') {
      const id = action.character.worldbookId;
      if (typeof id === 'string' && id !== '' && !worldbooks.has(id)) {
        dropped.push({ action, reason: `角色卡指定的世界书不存在：${id}` });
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
