/**
 * 宏解析与 MVU 轻量变量引擎
 *
 * 1. 提示词宏（Prompt Macros）：
 *    - {{char}} / {{user}}
 *    - {{time}} / {{date}} / {{weekday}}
 *    - {{random:a,b,c}} / {{random::a::b::c}} / {{pick:...}}
 *    - {{roll:1d20}} / {{roll:2d6+3}}
 *    - {{lastMessage}} / {{lastUserMessage}} / {{lastCharMessage}}
 *    - {{getvar::key}} / {{setvar::key::val}} / {{addvar::key::num}} / {{incvar::key}} / {{decvar::key}}
 *    - {{// 注释}}（自动剥离）
 *
 * 2. 回复侧变量更新（MVU / UpdateVariable）：
 *    - 识别正文中的 {{setvar::...}} / {{addvar::...}} / {{incvar::...}} / {{decvar::...}}
 *      以及 <UpdateVariable>...</UpdateVariable>（支持 _.set('k', v) 或 k = v）
 *    - 自动剥离更新标签并产出新的变量快照，随 ChatMessage 存档以支持重生成/删消息/分支回滚。
 */

export type VariableMap = Record<string, string | number>;

export interface MacroContext {
  charName: string;
  userName: string;
  variables?: VariableMap;
  lastMessage?: string;
  lastUserMessage?: string;
  lastCharMessage?: string;
  /** 传入后会对 {{setvar}} 等写入操作原地更新 */
  mutableVars?: VariableMap;
}

function rollDice(expr: string): string {
  const m = /^\s*(\d*)[dD](\d+)\s*([+-]\s*\d+)?\s*$/.exec(expr);
  if (!m) return expr;
  const count = Math.min(50, Math.max(1, Number(m[1] || 1)));
  const sides = Math.min(10000, Math.max(2, Number(m[2])));
  const mod = m[3] ? Number(m[3].replace(/\s+/g, '')) : 0;
  let total = mod;
  for (let i = 0; i < count; i += 1) {
    total += Math.floor(Math.random() * sides) + 1;
  }
  return String(total);
}

function parseVarValue(raw: string): string | number {
  const trimmed = raw.trim();
  if (trimmed !== '' && /^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  return trimmed;
}

export function replaceMacros(text: string, ctx: MacroContext): string {
  if (!text || !text.includes('{{')) return text;
  const vars: VariableMap = ctx.mutableVars ?? { ...(ctx.variables ?? {}) };
  const now = new Date();

  return text
    .replace(/\{\{\/\/[\s\S]*?\}\}/g, '')
    .replaceAll('{{char}}', ctx.charName || '角色')
    .replaceAll('{{user}}', ctx.userName || '你')
    .replaceAll(
      '{{time}}',
      now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    )
    .replaceAll(
      '{{date}}',
      now.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
    )
    .replaceAll(
      '{{weekday}}',
      ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][now.getDay()]
    )
    .replaceAll('{{lastMessage}}', ctx.lastMessage ?? '')
    .replaceAll('{{lastUserMessage}}', ctx.lastUserMessage ?? '')
    .replaceAll('{{lastCharMessage}}', ctx.lastCharMessage ?? '')
    .replace(/\{\{(?:random|pick)(?:::|:)([\s\S]*?)\}\}/gi, (_, body: string) => {
      const items = body.includes('::')
        ? body.split('::').map((s) => s.trim()).filter(Boolean)
        : body.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      if (items.length === 0) return '';
      return items[Math.floor(Math.random() * items.length)];
    })
    .replace(/\{\{roll(?:::|:|\s+)([^}]+)\}\}/gi, (_, expr: string) => rollDice(expr))
    // 变量宏按出现顺序单遍求值：`{{setvar::hp::10}}{{getvar::hp}}` 必须先写后读，
    // 分多条 replace 串行处理会让 getvar 永远读到旧值（甚至空串）。
    .replace(/\{\{(getvar|setvar|addvar|incvar|decvar)::([\s\S]*?)\}\}/gi, (_, op: string, body: string) => {
      const kind = op.toLowerCase();
      const sepIdx = body.indexOf('::');
      const key = (sepIdx >= 0 ? body.slice(0, sepIdx) : body).trim();
      if (!key) return '';
      if (kind === 'getvar') {
        const v = vars[key];
        return v === undefined ? '' : String(v);
      }
      if (kind === 'setvar') {
        vars[key] = parseVarValue(sepIdx >= 0 ? body.slice(sepIdx + 2) : '');
        return '';
      }
      if (kind === 'addvar') {
        const cur = Number(vars[key] ?? 0) || 0;
        const delta = Number((sepIdx >= 0 ? body.slice(sepIdx + 2) : '').trim()) || 0;
        vars[key] = cur + delta;
        return '';
      }
      const next = (Number(vars[key] ?? 0) || 0) + (kind === 'incvar' ? 1 : -1);
      vars[key] = next;
      return String(next);
    });
}

/** 流式输出阶段隐藏完整及尚未闭合的 <UpdateVariable> / {{setvar}} 标签，避免闪烁 */
export function stripStreamingVariableTags(text: string): string {
  if (!text) return '';
  let out = text
    .replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, '')
    .replace(/\{\{(?:setvar|addvar|incvar|decvar)::[^}]*\}\}/gi, '');
  const openIdx = out.toLowerCase().lastIndexOf('<updatevariable');
  if (openIdx !== -1 && !out.slice(openIdx).toLowerCase().includes('</updatevariable>')) {
    out = out.slice(0, openIdx);
  }
  out = out.replace(/\{\{(?:setvar|addvar|incvar|decvar)[^}]*$/i, '');
  return out.trimEnd();
}

/**
 * 从 AI 回复中提取 MVU / 变量更新指令并清洗标签。
 * 支持：
 * - {{setvar::k::v}} / {{addvar::k::d}} / {{incvar::k}} / {{decvar::k}}
 * - <UpdateVariable> ... </UpdateVariable>（内含 _.set('k', v) / _.add('k', d) / k = v）
 */
export function extractVariableUpdates(
  rawText: string,
  baseVars?: VariableMap
): { cleanedText: string; variables: VariableMap; changed: boolean } {
  const nextVars: VariableMap = { ...(baseVars ?? {}) };
  let changed = false;
  let text = rawText;

  // 1. 提取 <UpdateVariable>...</UpdateVariable>
  text = text.replace(/<UpdateVariable>([\s\S]*?)<\/UpdateVariable>/gi, (_, block: string) => {
    const lines = block.split(/\r?\n|;/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('//')) continue;

      const setCall = /^_\.set\(\s*['"]([^'"]+)['"]\s*,\s*(.+?)\s*\)$/.exec(line);
      if (setCall) {
        const valRaw = setCall[2].replace(/^['"]|['"]$/g, '');
        nextVars[setCall[1].trim()] = parseVarValue(valRaw);
        changed = true;
        continue;
      }

      const addCall = /^_\.add\(\s*['"]([^'"]+)['"]\s*,\s*([-+]?\d+(?:\.\d+)?)\s*\)$/.exec(line);
      if (addCall) {
        const k = addCall[1].trim();
        nextVars[k] = (Number(nextVars[k] ?? 0) || 0) + Number(addCall[2]);
        changed = true;
        continue;
      }

      const assign = /^([a-zA-Z0-9_.\u4e00-\u9fa5-]+)\s*=\s*(.+)$/.exec(line);
      if (assign) {
        const valRaw = assign[2].replace(/^['"]|['"]$/g, '');
        nextVars[assign[1].trim()] = parseVarValue(valRaw);
        changed = true;
      }
    }
    return '';
  });

  // 2. 提取内联变量宏
  text = text
    .replace(/\{\{setvar::([^:}]+)::([^}]*)\}\}/gi, (_, key: string, val: string) => {
      nextVars[key.trim()] = parseVarValue(val);
      changed = true;
      return '';
    })
    .replace(/\{\{addvar::([^:}]+)::([^}]*)\}\}/gi, (_, key: string, delta: string) => {
      const k = key.trim();
      nextVars[k] = (Number(nextVars[k] ?? 0) || 0) + (Number(delta.trim()) || 0);
      changed = true;
      return '';
    })
    .replace(/\{\{incvar::([^}]+)\}\}/gi, (_, key: string) => {
      const k = key.trim();
      nextVars[k] = (Number(nextVars[k] ?? 0) || 0) + 1;
      changed = true;
      return '';
    })
    .replace(/\{\{decvar::([^}]+)\}\}/gi, (_, key: string) => {
      const k = key.trim();
      nextVars[k] = (Number(nextVars[k] ?? 0) || 0) - 1;
      changed = true;
      return '';
    });

  return {
    cleanedText: text.replace(/\n{3,}/g, '\n\n').trimEnd(),
    variables: nextVars,
    changed,
  };
}
