/**
 * 宏与回复指令单一数据源注册表（Macro & ReplyDirective Registry）
 *
 * - MacroRegistry：由 MacroDef 统一派生替换求值正则、流式隐藏正则与内联变量更新提取指令。
 * - ReplyDirectiveRegistry：由 ReplyDirective 统一派生流式剥离正则与结算提取结果列表。
 */

export type VariableMap = Record<string, string | number>;

export interface MacroEvalContext {
  charName: string; userName: string; variables: VariableMap; now: Date;
  lastMessage?: string; lastUserMessage?: string; lastCharMessage?: string;
  persona?: string; description?: string; personality?: string;
  scenario?: string; mesExamples?: string; group?: string; original?: string;
}

export type MacroArgSyntax = 'auto' | 'none' | 'colon' | 'spaceOrColon' | 'doubleColon' | 'comment';

export interface MacroDef {
  name: string;
  aliases?: readonly string[];
  argSyntax?: MacroArgSyntax;
  caseSensitive?: boolean;
  streamingHide?: boolean;
  applyUpdate?: (body: string, vars: VariableMap) => boolean;
  eval: (body: string, ctx: MacroEvalContext, matchedName: string) => string;
}

export interface ReplyDirective<T = unknown> {
  id: string;
  pattern: RegExp;
  streamingPrefixRe?: RegExp;
  parse: (match: RegExpExecArray) => T | null | undefined;
  order?: number;
  replaceWith?: string | ((match: RegExpExecArray) => string);
  keepMatchWhenNull?: boolean;
}

export interface DirectiveFilterOpts { ids?: readonly string[]; excludeIds?: readonly string[]; }
export interface DirectiveExtraction { cleanedText: string; results: Record<string, unknown[]>; changed: boolean; }
export interface VariableDirectiveOp { apply: (vars: VariableMap) => boolean; }

export const BUILTIN_VARIABLE_DIRECTIVE_ID = 'update-variable';
export const BUILTIN_INLINE_VAR_DIRECTIVE_ID = 'inline-var-macros';
export const VARIABLE_DIRECTIVE_IDS: readonly string[] = [
  BUILTIN_VARIABLE_DIRECTIVE_ID,
  BUILTIN_INLINE_VAR_DIRECTIVE_ID,
];

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cloneRegex = (re: RegExp, forceGlobal: boolean) =>
  new RegExp(re.source, forceGlobal && !re.flags.includes('g') ? `${re.flags}g` : re.flags);
const allNamesOf = (def: MacroDef) => [def.name, ...(def.aliases ?? [])].filter(Boolean);
const namesAlternation = (names: readonly string[]) =>
  [...new Set(names)].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');

/** 根据 `<Tag>...</Tag>` 完整正则自动推导未闭合流式尾部隐藏正则 */
export function deriveStreamingPrefixRe(pattern: RegExp): RegExp | null {
  const m = /^<([A-Za-z][A-Za-z0-9_-]*)(?:\s[^>]*)?>[\s\S]*?<\\?\/\1>$/.exec(pattern.source);
  if (!m) return null;
  const tag = escapeRegExp(m[1]);
  return new RegExp(`<${tag}(?![A-Za-z0-9_-])(?![\\s\\S]*<\\/${tag}>)[\\s\\S]*$`, 'i');
}

export function parseVarValue(raw: string): string | number {
  const trimmed = raw.trim();
  return trimmed !== '' && /^-?\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : trimmed;
}

function rollDice(expr: string): string {
  const m = /^\s*(\d*)[dD](\d+)\s*([+-]\s*\d+)?\s*$/.exec(expr);
  if (!m) return expr;
  const count = Math.min(50, Math.max(1, Number(m[1] || 1)));
  const sides = Math.min(10000, Math.max(2, Number(m[2])));
  let total = m[3] ? Number(m[3].replace(/\s+/g, '')) : 0;
  for (let i = 0; i < count; i += 1) total += Math.floor(Math.random() * sides) + 1;
  return String(total);
}

function splitVarBody(body: string) {
  const sepIdx = body.indexOf('::');
  return {
    sepIdx,
    key: (sepIdx >= 0 ? body.slice(0, sepIdx) : body).trim(),
    valueRaw: sepIdx >= 0 ? body.slice(sepIdx + 2) : '',
  };
}

/** 解析 `<UpdateVariable>...</UpdateVariable>` 块内的赋值与增量指令 */
export function parseUpdateVariableBlock(block: string): VariableDirectiveOp[] {
  const ops: VariableDirectiveOp[] = [];
  for (const rawLine of block.split(/\r?\n|;/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    const setCall = /^_\.set\(\s*['"]([^'"]+)['"]\s*,\s*(.+?)\s*\)$/.exec(line);
    if (setCall) {
      const [k, val] = [setCall[1].trim(), parseVarValue(setCall[2].replace(/^['"]|['"]$/g, ''))];
      ops.push({ apply: (vars) => ((vars[k] = val), true) });
      continue;
    }
    const addCall = /^_\.add\(\s*['"]([^'"]+)['"]\s*,\s*([-+]?\d+(?:\.\d+)?)\s*\)$/.exec(line);
    if (addCall) {
      const [k, delta] = [addCall[1].trim(), Number(addCall[2])];
      ops.push({ apply: (vars) => ((vars[k] = (Number(vars[k] ?? 0) || 0) + delta), true) });
      continue;
    }
    const assign = /^([a-zA-Z0-9_.\u4e00-\u9fa5-]+)\s*=\s*(.+)$/.exec(line);
    if (assign) {
      const [k, val] = [assign[1].trim(), parseVarValue(assign[2].replace(/^['"]|['"]$/g, ''))];
      ops.push({ apply: (vars) => ((vars[k] = val), true) });
    }
  }
  return ops;
}

const simpleMacro = (name: string, fn: (ctx: MacroEvalContext) => string, aliases?: readonly string[]): MacroDef =>
  ({ name, ...(aliases ? { aliases } : {}), argSyntax: 'none', caseSensitive: false, eval: (_, ctx) => fn(ctx) });
const pad2 = (n: number) => String(n).padStart(2, '0');
const globalKey = (k: string) => `__global__:${k}`;

const kvVarMacro = (name: string, mutate: (vars: VariableMap, key: string, raw: string) => void): MacroDef => ({
  name, argSyntax: 'doubleColon', streamingHide: true,
  applyUpdate: (body, vars) => {
    const { key, valueRaw, sepIdx } = splitVarBody(body);
    if (sepIdx <= 0 || !key || key.includes(':')) return false;
    mutate(vars, key, valueRaw);
    return true;
  },
  eval: (body, ctx) => {
    const { key, valueRaw } = splitVarBody(body);
    if (key) mutate(ctx.variables, key, valueRaw);
    return '';
  },
});

const stepVarMacro = (name: string, step: 1 | -1): MacroDef => ({
  name, argSyntax: 'doubleColon', streamingHide: true,
  applyUpdate: (body, vars) => {
    const key = body.trim();
    if (!key) return false;
    vars[key] = (Number(vars[key] ?? 0) || 0) + step;
    return true;
  },
  eval: (body, ctx) => {
    const { key } = splitVarBody(body);
    if (!key) return '';
    return String((ctx.variables[key] = (Number(ctx.variables[key] ?? 0) || 0) + step));
  },
});

export const BUILTIN_MACROS: readonly MacroDef[] = [
  { name: '//', argSyntax: 'comment', eval: () => '' },
  simpleMacro('char', (ctx) => ctx.charName || '角色'),
  simpleMacro('user', (ctx) => ctx.userName || '你'),
  simpleMacro('time', (ctx) => ctx.now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })),
  simpleMacro('date', (ctx) => ctx.now.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })),
  simpleMacro('weekday', (ctx) => WEEKDAYS[ctx.now.getDay()]),
  simpleMacro('lastMessage', (ctx) => ctx.lastMessage ?? ''),
  simpleMacro('lastUserMessage', (ctx) => ctx.lastUserMessage ?? ''),
  simpleMacro('lastCharMessage', (ctx) => ctx.lastCharMessage ?? ''),
  simpleMacro('newline', () => '\n'),
  simpleMacro('isotime', (ctx) => `${pad2(ctx.now.getHours())}:${pad2(ctx.now.getMinutes())}`),
  simpleMacro('isodate', (ctx) => `${ctx.now.getFullYear()}-${pad2(ctx.now.getMonth() + 1)}-${pad2(ctx.now.getDate())}`),
  simpleMacro('persona', (ctx) => ctx.persona ?? ''), simpleMacro('description', (ctx) => ctx.description ?? ''),
  simpleMacro('personality', (ctx) => ctx.personality ?? ''), simpleMacro('scenario', (ctx) => ctx.scenario ?? ''),
  simpleMacro('mesExamples', (ctx) => ctx.mesExamples ?? ''), simpleMacro('group', (ctx) => ctx.group ?? ctx.charName ?? ''),
  simpleMacro('charIfNotGroup', (ctx) => ctx.group || ctx.charName || '角色'), simpleMacro('original', (ctx) => ctx.original ?? ''),
  { name: 'random', aliases: ['pick'], argSyntax: 'colon', eval: (body) => { const items = body.split(body.includes('::') ? '::' : /[,，]/).map((s) => s.trim()).filter(Boolean); return items.length === 0 ? '' : items[Math.floor(Math.random() * items.length)]; } },
  { name: 'roll', argSyntax: 'spaceOrColon', eval: (body) => rollDice(body) },
  { name: 'getvar', argSyntax: 'doubleColon', eval: (body, ctx) => { const { key } = splitVarBody(body); const v = key ? ctx.variables[key] : undefined; return v === undefined ? '' : String(v); } },
  { name: 'getglobalvar', argSyntax: 'doubleColon', eval: (body, ctx) => { const { key } = splitVarBody(body); const v = key ? (ctx.variables[globalKey(key)] ?? ctx.variables[key]) : undefined; return v === undefined ? '' : String(v); } },
  kvVarMacro('setvar', (vars, key, raw) => { vars[key] = parseVarValue(raw); }),
  kvVarMacro('addvar', (vars, key, raw) => { vars[key] = (Number(vars[key] ?? 0) || 0) + (Number(raw.trim()) || 0); }),
  kvVarMacro('setglobalvar', (vars, key, raw) => { vars[globalKey(key)] = parseVarValue(raw); }),
  kvVarMacro('addglobalvar', (vars, key, raw) => { const gk = globalKey(key); vars[gk] = (Number(vars[gk] ?? 0) || 0) + (Number(raw.trim()) || 0); }),
  stepVarMacro('incvar', 1), stepVarMacro('decvar', -1),
];

interface CompiledMacroPatterns {
  commentRe: RegExp | null;
  noneSensitiveRe: RegExp | null;
  noneSensitiveMap: Map<string, MacroDef>;
  passRe: RegExp | null;
  branches: Array<{ nameIdx: number; bodyIdx: number | null }>;
  exactMap: Map<string, MacroDef>;
  lowerMap: Map<string, MacroDef>;
  streamingCompleteRe: RegExp | null;
  streamingOpenRe: RegExp | null;
}

export interface MacroRegistry {
  register(def: MacroDef): () => void;
  unregister(name: string): boolean;
  get(name: string): MacroDef | undefined;
  list(): MacroDef[];
  clear(): void;
  onChange(listener: () => void): () => void;
  replace(text: string, ctx: MacroEvalContext): string;
  getStreamingPatterns(): { completeRe: RegExp | null; openRe: RegExp | null };
  stripStreamingMacros(text: string): string;
  buildInlineVarDirective(): ReplyDirective<VariableDirectiveOp> | null;
}

export function createMacroRegistry(initial: readonly MacroDef[] = []): MacroRegistry {
  const defs = new Map<string, MacroDef>(initial.map((d) => [d.name, d]));
  const listeners = new Set<() => void>();
  let cache: CompiledMacroPatterns | null = null;
  const notify = () => {
    cache = null;
    for (const fn of listeners) fn();
  };

  const compile = (): CompiledMacroPatterns => {
    if (cache) return cache;
    const exactMap = new Map<string, MacroDef>();
    const lowerMap = new Map<string, MacroDef>();
    const noneSensitiveMap = new Map<string, MacroDef>();
    const commentNames: string[] = [];
    const noneSensitiveNames: string[] = [];
    const streamingNames: string[] = [];
    const buckets: Record<Exclude<MacroArgSyntax, 'comment'>, string[]> = {
      doubleColon: [], colon: [], spaceOrColon: [], auto: [], none: [],
    };

    for (const def of defs.values()) {
      const names = allNamesOf(def);
      const syntax = def.argSyntax ?? 'auto';
      if (def.streamingHide) streamingNames.push(...names);
      if (syntax === 'comment') {
        commentNames.push(...names);
        continue;
      }
      if (syntax === 'none') {
        names.forEach((n) => {
          noneSensitiveNames.push(n);
          if (def.caseSensitive) noneSensitiveMap.set(n, def);
          else lowerMap.set(n.toLowerCase(), def);
        });
        continue;
      }
      names.forEach((n) => (def.caseSensitive ? exactMap.set(n, def) : lowerMap.set(n.toLowerCase(), def)));
      buckets[syntax].push(...names);
    }

    const branchSources: string[] = [];
    const branches: CompiledMacroPatterns['branches'] = [];
    let groupCursor = 1;
    const specs: Array<[keyof typeof buckets, string, boolean]> = [
      ['doubleColon', '::([\\s\\S]*?)', true],
      ['colon', '(?:::|:)([\\s\\S]*?)', true],
      ['spaceOrColon', '(?:::|:|\\s+)([^}]+)', true],
      ['auto', '(?:(?:::|:)([\\s\\S]*?))?', true],
      ['none', '', false],
    ];
    for (const [key, tail, hasBody] of specs) {
      if (!buckets[key].length) continue;
      branchSources.push(`(${namesAlternation(buckets[key])})${tail}`);
      branches.push({ nameIdx: groupCursor, bodyIdx: hasBody ? groupCursor + 1 : null });
      groupCursor += hasBody ? 2 : 1;
    }

    const streamAlt = streamingNames.length ? namesAlternation(streamingNames) : '';
    cache = {
      commentRe: commentNames.length ? new RegExp(`\\{\\{(?:${namesAlternation(commentNames)})[\\s\\S]*?\\}\\}`, 'g') : null,
      noneSensitiveRe: noneSensitiveNames.length ? new RegExp(`\\{\\{(${namesAlternation(noneSensitiveNames)})\\}\\}`, 'gi') : null,
      noneSensitiveMap,
      passRe: branchSources.length ? new RegExp(`\\{\\{(?:${branchSources.join('|')})\\}\\}`, 'gi') : null,
      branches,
      exactMap,
      lowerMap,
      streamingCompleteRe: streamAlt ? new RegExp(`\\{\\{(?:${streamAlt})::[^}]*\\}\\}`, 'gi') : null,
      streamingOpenRe: streamAlt ? new RegExp(`\\{\\{(?:${streamAlt})[^}]*$`, 'i') : null,
    };
    return cache;
  };

  const registry: MacroRegistry = {
    register(def) {
      defs.set(def.name, def);
      notify();
      return () => { if (defs.get(def.name) === def) { defs.delete(def.name); notify(); } };
    },
    unregister: (name) => {
      const removed = defs.delete(name);
      if (removed) notify();
      return removed;
    },
    get: (name) => {
      const direct = defs.get(name);
      if (direct) return direct;
      const lower = name.toLowerCase();
      return [...defs.values()].find((d) =>
        d.caseSensitive
          ? d.aliases?.includes(name)
          : d.name.toLowerCase() === lower || d.aliases?.some((a) => a.toLowerCase() === lower)
      );
    },
    list: () => [...defs.values()],
    clear: () => { defs.clear(); notify(); },
    onChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    replace(text, ctx) {
      if (!text || !text.includes('{{')) return text;
      const c = compile();
      let out = c.commentRe ? (c.commentRe.lastIndex = 0, text.replace(c.commentRe, '')) : text;
      if (c.noneSensitiveRe && out.includes('{{')) {
        c.noneSensitiveRe.lastIndex = 0;
        out = out.replace(c.noneSensitiveRe, (full, name: string) => {
          const def = c.noneSensitiveMap.get(name) ?? c.lowerMap.get(name.toLowerCase());
          return def && (!def.caseSensitive || c.noneSensitiveMap.has(name)) ? def.eval('', ctx, name) : full;
        });
      }
      if (c.passRe && out.includes('{{')) {
        out = out.replace(cloneRegex(c.passRe, true), (full, ...args: unknown[]) => {
          for (const b of c.branches) {
            const name = args[b.nameIdx - 1];
            if (typeof name !== 'string') continue;
            const lowered = c.lowerMap.get(name.toLowerCase());
            const def = c.exactMap.get(name) ?? (lowered && (!lowered.caseSensitive || lowered.name === name || lowered.aliases?.includes(name)) ? lowered : undefined);
            if (!def) return full;
            const rawBody = b.bodyIdx !== null ? args[b.bodyIdx - 1] : '';
            return def.eval(typeof rawBody === 'string' ? rawBody : '', ctx, name);
          }
          return full;
        });
      }
      if (out.includes('{{')) out = out.replace(/[ \t\r\n]*\{\{trim\}\}[ \t\r\n]*/gi, '');
      return out;
    },
    getStreamingPatterns() {
      const c = compile();
      return {
        completeRe: c.streamingCompleteRe ? cloneRegex(c.streamingCompleteRe, true) : null,
        openRe: c.streamingOpenRe ? cloneRegex(c.streamingOpenRe, false) : null,
      };
    },
    stripStreamingMacros(text) {
      if (!text) return '';
      const { completeRe, openRe } = registry.getStreamingPatterns();
      const stripped = completeRe ? text.replace(completeRe, '') : text;
      return openRe ? stripped.replace(openRe, '') : stripped;
    },
    buildInlineVarDirective() {
      const updateMap = new Map<string, (body: string, vars: VariableMap) => boolean>();
      const names: string[] = [];
      for (const def of defs.values()) {
        if (!def.applyUpdate) continue;
        for (const n of allNamesOf(def)) {
          names.push(n);
          updateMap.set(n.toLowerCase(), def.applyUpdate);
        }
      }
      if (!names.length) return null;
      const alt = namesAlternation(names);
      return {
        id: BUILTIN_INLINE_VAR_DIRECTIVE_ID,
        pattern: new RegExp(`\\{\\{(${alt})::([^}]*)\\}\\}`, 'gi'),
        streamingPrefixRe: new RegExp(`\\{\\{(?:${alt})[^}]*$`, 'i'),
        order: -10,
        keepMatchWhenNull: true,
        parse: (match) => {
          const handler = updateMap.get((match[1] ?? '').toLowerCase());
          const body = match[2] ?? '';
          if (!handler) return null;
          if (/^(?:setvar|addvar)$/i.test(match[1] ?? '')) {
            const { sepIdx, key } = splitVarBody(body);
            if (sepIdx <= 0 || !key || key.includes(':')) return null;
          } else if (!body.trim()) {
            return null;
          }
          return { apply: (vars: VariableMap) => handler(body, vars) };
        },
      };
    },
  };
  return registry;
}

export interface ReplyDirectiveRegistry {
  register<T = unknown>(directive: ReplyDirective<T>): () => void;
  unregister(id: string): boolean;
  get<T = unknown>(id: string): ReplyDirective<T> | undefined;
  list(): ReplyDirective[];
  ids(): string[];
  clear(): void;
  extract(text: string, opts?: DirectiveFilterOpts): DirectiveExtraction;
  stripStreaming(text: string, opts?: DirectiveFilterOpts): string;
  getStreamingPatterns(opts?: DirectiveFilterOpts): RegExp[];
}

function selectDirectives(entries: Map<string, ReplyDirective>, opts?: DirectiveFilterOpts): ReplyDirective[] {
  const allow = opts?.ids ? new Set(opts.ids) : null;
  const deny = opts?.excludeIds ? new Set(opts.excludeIds) : null;
  return [...entries.values()]
    .map((entry, idx) => ({ entry, idx }))
    .filter(({ entry }) => (!allow || allow.has(entry.id)) && (!deny || !deny.has(entry.id)))
    .sort((a, b) => (a.entry.order ?? 0) - (b.entry.order ?? 0) || a.idx - b.idx)
    .map((x) => x.entry);
}

export function createReplyDirectiveRegistry(initial: readonly ReplyDirective[] = []): ReplyDirectiveRegistry {
  const entries = new Map<string, ReplyDirective>(initial.map((d) => [d.id, d]));
  const streamingRes = (d: ReplyDirective) => ({
    full: cloneRegex(d.pattern, true),
    prefix: d.streamingPrefixRe ?? deriveStreamingPrefixRe(d.pattern),
  });
  return {
    register(directive) {
      const entry = directive as ReplyDirective;
      entries.set(entry.id, entry);
      return () => { if (entries.get(entry.id) === entry) entries.delete(entry.id); };
    },
    unregister: (id) => entries.delete(id),
    get: <T = unknown>(id: string) => entries.get(id) as ReplyDirective<T> | undefined,
    list: () => selectDirectives(entries),
    ids: () => selectDirectives(entries).map((d) => d.id),
    clear: () => entries.clear(),
    extract(text, opts) {
      const results: Record<string, unknown[]> = {};
      if (!text) return { cleanedText: '', results, changed: false };
      let out = text;
      let changed = false;
      for (const d of selectDirectives(entries, opts)) {
        const bucket: unknown[] = [];
        out = out.replace(cloneRegex(d.pattern, true), (...args: unknown[]) => {
          const match = args.slice(0, -2) as RegExpExecArray;
          match.index = args[args.length - 2] as number;
          match.input = args[args.length - 1] as string;
          const parsed = d.parse(match);
          const hasValue = parsed !== null && parsed !== undefined;
          if (hasValue) bucket.push(parsed);
          if (!hasValue && d.keepMatchWhenNull) return match[0];
          changed = true;
          return typeof d.replaceWith === 'function' ? d.replaceWith(match) : (d.replaceWith ?? '');
        });
        if (bucket.length) results[d.id] = bucket;
      }
      return { cleanedText: out, results, changed };
    },
    stripStreaming(text, opts) {
      if (!text) return '';
      let out = text;
      for (const d of selectDirectives(entries, opts)) {
        const { full, prefix } = streamingRes(d);
        out = out.replace(full, '');
        if (prefix) out = out.replace(cloneRegex(prefix, false), '');
      }
      return out.trimEnd();
    },
    getStreamingPatterns(opts) {
      return selectDirectives(entries, opts).flatMap((d) => {
        const { full, prefix } = streamingRes(d);
        return prefix ? [full, cloneRegex(prefix, false)] : [full];
      });
    },
  };
}

export const UPDATE_VARIABLE_DIRECTIVE: ReplyDirective<VariableDirectiveOp[]> = {
  id: BUILTIN_VARIABLE_DIRECTIVE_ID,
  pattern: /<UpdateVariable(?:\s[^>]*)?>([\s\S]*?)<\/UpdateVariable>/gi,
  streamingPrefixRe: /<UpdateVariable(?:\s[^>]*)?>[\s\S]*$/i,
  order: -20,
  parse: (match) => parseUpdateVariableBlock(match[1] ?? ''),
};

export const defaultMacroRegistry: MacroRegistry = createMacroRegistry(BUILTIN_MACROS);
const initialInlineVar = defaultMacroRegistry.buildInlineVarDirective();
export const defaultReplyDirectiveRegistry: ReplyDirectiveRegistry = createReplyDirectiveRegistry(
  initialInlineVar ? [UPDATE_VARIABLE_DIRECTIVE, initialInlineVar] : [UPDATE_VARIABLE_DIRECTIVE]
);
defaultMacroRegistry.onChange(() => {
  if (!defaultReplyDirectiveRegistry.get(BUILTIN_INLINE_VAR_DIRECTIVE_ID)) return;
  const refreshed = defaultMacroRegistry.buildInlineVarDirective();
  if (refreshed) defaultReplyDirectiveRegistry.register(refreshed);
  else defaultReplyDirectiveRegistry.unregister(BUILTIN_INLINE_VAR_DIRECTIVE_ID);
});
export const registerMacro = (def: MacroDef): (() => void) => defaultMacroRegistry.register(def);
export const registerReplyDirective = <T = unknown>(directive: ReplyDirective<T>): (() => void) =>
  defaultReplyDirectiveRegistry.register(directive);
