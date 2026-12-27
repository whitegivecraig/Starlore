import type { Character, StarloreExtension, UserPersona, Worldbook } from '../types/index.ts';
export { EXTENSION_HTML_WARN_BYTES, lintExtension, lintExtensions } from './extensionLinter.ts';
import { lintExtensions } from './extensionLinter.ts';
import { estimateTokens } from './contextBudget.ts';
import type { VariableMap } from './macroEngine.ts';
import { replaceMacros } from './macroEngine.ts';
import type { TextRule } from './regexRules.ts';
import { MAX_RULE_FIND_CHARS, applyTextRules, hasNestedQuantifier } from './regexRules.ts';
import { matchWorldbook } from './worldbookMatch.ts';

/**
 * 模组创作与体检工作台：静态体检 + 模拟试跑（不调用 LLM）。
 *
 * 静态体检只读，不改动任何模组数据；模拟试跑复用世界书触发引擎与正则清洗，
 * 把「作者按下去之后会发生什么」提前摊开：命中哪些条目、规则改掉了哪些字、
 * 这次请求大概吃多少字符 / Token。
 */

export type LintSeverity = 'error' | 'warn' | 'info';

/** 问题归属的模组部件；targetId 对应各部件自己的 id */
export type LintTargetType = 'character' | 'worldbook' | 'regexRule' | 'persona' | 'extension';

/** 体检问题的归属与可自动修复的动作 */
export type LintFix =
  | { kind: 'enableAlwaysActive' }
  | { kind: 'enableRegex' }
  | { kind: 'initVariable'; key: string; value: string; label: string };

export interface LintIssue {
  severity: LintSeverity;
  targetType: LintTargetType;
  targetId: string;
  message: string;
  suggestion: string;
  /** 仅「可安全自动修复」的问题带此字段，面板据此显示一键修复按钮 */
  fix?: LintFix;
}

export interface LintInput {
  extensions?: StarloreExtension[];
  character?: Character;
  worldbook?: Worldbook;
  regexRules?: TextRule[];
  persona?: UserPersona;
  /** 当前变量表快照：已经存在的变量视为已初始化 */
  variables?: VariableMap;
}

interface TextSource {
  targetType: LintTargetType;
  targetId: string;
  /** 给作者看的部位名，例如「开场白」「条目「星港」」 */
  label: string;
  text: string;
}

/** 抽取文本里的 setvar / getvar 宏；key 允许包含冒号，与 macroEngine 的解析保持一致 */
function scanVarMacros(text: string): { set: string[]; get: string[] } {
  const set: string[] = [];
  const get: string[] = [];
  for (const match of text.matchAll(/\{\{(setvar|getvar)::([\s\S]*?)\}\}/gi)) {
    const op = match[1].toLowerCase();
    const body = match[2];
    const sep = body.indexOf('::');
    const key = (sep >= 0 ? body.slice(0, sep) : body).trim();
    if (!key) continue;
    if (op === 'setvar') set.push(key);
    else get.push(key);
  }
  return { set, get };
}

function collectTextSources(
  character: Character | undefined,
  persona: UserPersona | undefined,
  worldbook: Worldbook | undefined
): TextSource[] {
  const sources: TextSource[] = [];

  if (character) {
    const fields: Array<[string, string | undefined]> = [
      ['开场白', character.firstMessage],
      ['示例对白', character.exampleDialogue],
      ['人设', character.personality],
      ['场景', character.scenario],
      ['说话风格', character.speakingStyle],
      ['人际关系', character.relationships],
      ['系统提示', character.systemPrompt],
      ['作者注释', character.authorNote],
      ['作者备注', character.creatorNotes],
    ];
    for (const [label, text] of fields) {
      if (typeof text === 'string' && text.trim()) {
        sources.push({ targetType: 'character', targetId: character.id, label, text });
      }
    }
    (character.alternateGreetings ?? []).forEach((text, i) => {
      if (typeof text === 'string' && text.trim()) {
        sources.push({
          targetType: 'character',
          targetId: character.id,
          label: `备用开场白 ${i + 1}`,
          text,
        });
      }
    });
  }

  if (persona) {
    const fields: Array<[string, string | undefined]> = [
      ['身份设定', persona.description],
      ['AI 补充档案', persona.aiNotes],
    ];
    for (const [label, text] of fields) {
      if (typeof text === 'string' && text.trim()) {
        sources.push({ targetType: 'persona', targetId: persona.id, label, text });
      }
    }
  }

  if (worldbook) {
    if (worldbook.globalLore?.trim()) {
      sources.push({
        targetType: 'worldbook',
        targetId: worldbook.id,
        label: '世界观总纲',
        text: worldbook.globalLore,
      });
    }
    if (worldbook.chronicle?.trim()) {
      sources.push({
        targetType: 'worldbook',
        targetId: worldbook.id,
        label: '共享记忆',
        text: worldbook.chronicle,
      });
    }
    for (const entry of worldbook.entries) {
      if (!entry.enabled || !entry.content?.trim()) continue;
      sources.push({
        targetType: 'worldbook',
        targetId: entry.id,
        label: `条目「${entry.title}」`,
        text: entry.content,
      });
    }
  }

  return sources;
}

/** 把 /pattern/flags 拆成源码与 flags；裸模式按世界书默认的 i 处理 */
function unwrapRegex(pattern: string): { source: string; flags: string } {
  const wrapped = /^\/([\s\S]+)\/([dgimsuvy]*)$/.exec(pattern);
  if (wrapped) return { source: wrapped[1], flags: wrapped[2] };
  return { source: pattern, flags: 'i' };
}

/** 语法检查：g/y 会串 lastIndex，校验时去掉，与运行时编译保持一致 */
function regexSyntaxError(source: string, flags: string): string | null {
  try {
    new RegExp(source, flags.replace(/[gy]/g, ''));
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : '正则语法错误';
  }
}

function lintWorldbook(entries: Worldbook['entries']): LintIssue[] {
  const issues: LintIssue[] = [];

  for (const entry of entries) {
    if (!entry.enabled) continue;

    const keywords = (entry.keywords ?? []).map((k) => k.trim()).filter(Boolean);
    const secondary = (entry.secondaryKeywords ?? []).map((k) => k.trim()).filter(Boolean);

    if (!entry.content?.trim()) {
      issues.push({
        severity: 'info',
        targetType: 'worldbook',
        targetId: entry.id,
        message: `条目「${entry.title}」没有任何内容，命中后不会注入任何文字`,
        suggestion: '补写设定内容，或直接关闭该条目，避免世界书里留下空壳',
      });
    }

    // 死词条：非常驻 + 主关键词全空 → 触发引擎永远扫不到它
    if (!entry.alwaysActive && keywords.length === 0) {
      issues.push({
        severity: 'warn',
        targetType: 'worldbook',
        targetId: entry.id,
        message: `条目「${entry.title}」是非常驻条目，但没有任何主关键词，永远不会被触发`,
        suggestion: '补充触发关键词，或把条目改为常驻（alwaysActive）',
        fix: { kind: 'enableAlwaysActive' },
      });
      continue;
    }

    // 写成 /pattern/flags 却没打开「按正则解释」：运行时只会按字面量匹配，等于白写
    if (!entry.useRegex) {
      const wrapped = keywords.filter((kw) => /^\/[\s\S]+\/[dgimsuvy]*$/.test(kw));
      if (wrapped.length > 0) {
        issues.push({
          severity: 'warn',
          targetType: 'worldbook',
          targetId: entry.id,
          message: `条目「${entry.title}」的关键词 ${wrapped[0]} 写成了 /…/ 形式，但「关键词按正则解释」没打开，运行时只会按字面量匹配`,
          suggestion: '打开该条目的「关键词按正则解释」，或把两边的斜杠去掉改成纯文本',
          fix: { kind: 'enableRegex' },
        });
      }
    }

    // 逻辑门配了却没有次要关键词：条件被静默忽略，条目会比作者预期更容易命中
    if (entry.logicMode && secondary.length === 0) {
      issues.push({
        severity: 'warn',
        targetType: 'worldbook',
        targetId: entry.id,
        message: `条目「${entry.title}」设置了逻辑门 ${entry.logicMode}，但次要关键词为空，条件判定不会生效`,
        suggestion: '补上次要关键词，或清空逻辑门设置，避免误以为条目受条件约束',
      });
    }

    // 关键词按正则解释时，坏模式会静默退化成字面量匹配
    if (entry.useRegex) {
      for (const kw of keywords) {
        const { source, flags } = unwrapRegex(kw);
        const err = regexSyntaxError(source, flags);
        if (err) {
          issues.push({
            severity: 'error',
            targetType: 'worldbook',
            targetId: entry.id,
            message: `条目「${entry.title}」的关键词 ${kw} 不是合法正则（${err}），运行时只会按字面量匹配`,
            suggestion: '修正正则语法；若只想匹配字面量，关掉该条目的「关键词按正则解释」',
          });
          continue;
        }
        if (hasNestedQuantifier(source)) {
          issues.push({
            severity: 'warn',
            targetType: 'worldbook',
            targetId: entry.id,
            message: `条目「${entry.title}」的关键词 ${kw} 含嵌套量词，长文本下可能指数级回溯`,
            suggestion: '改写为等价的无嵌套模式，例如把 (a+)+ 换成 a+',
          });
        }
      }
    }
  }

  return issues;
}

function lintRegexRules(rules: TextRule[]): LintIssue[] {
  const issues: LintIssue[] = [];

  for (const rule of rules) {
    if (!rule.enabled || !rule.find.trim()) continue;
    if (!rule.isRegex) {
      // 写了 /…/flags 却没开正则：运行时会当字面量整串去替换，几乎必然匹配不到
      if (/^\/[\s\S]+\/[dgimsuvy]*$/.test(rule.find.trim())) {
        issues.push({
          severity: 'warn',
          targetType: 'regexRule',
          targetId: rule.id,
          message: `规则「${rule.name}」写成了 /…/ 形式，但「按正则解释」没打开，运行时只会做字面量替换`,
          suggestion: '打开该规则的「按正则解释」，或去掉两边的斜杠与 flags 改用纯文本',
          fix: { kind: 'enableRegex' },
        });
      }
      continue;
    }

    if (rule.find.length > MAX_RULE_FIND_CHARS) {
      issues.push({
        severity: 'warn',
        targetType: 'regexRule',
        targetId: rule.id,
        message: `规则「${rule.name}」的查找内容过长（${rule.find.length} 字，上限 ${MAX_RULE_FIND_CHARS} 字）`,
        suggestion: '缩短模式范围，或拆成多条更精确的规则',
      });
    }

    const err = regexSyntaxError(rule.find, (rule.flags || 'g').replace(/[^dgimsuvy]/g, '') || 'g');
    if (err) {
      issues.push({
        severity: 'error',
        targetType: 'regexRule',
        targetId: rule.id,
        message: `规则「${rule.name}」正则语法错误：${err}`,
        suggestion: '修正后保存；有语法错误的规则在渲染时会被整条跳过',
      });
      continue;
    }

    if (hasNestedQuantifier(rule.find)) {
      issues.push({
        severity: 'warn',
        targetType: 'regexRule',
        targetId: rule.id,
        message: `规则「${rule.name}」含嵌套量词（如 (a+)+），匹配失败时会指数级回溯卡住界面`,
        suggestion: '改写为无嵌套的等价模式，或用更窄的字符类限制匹配范围',
      });
    }
  }

  return issues;
}

function lintVariables(input: LintInput, sources: TextSource[]): LintIssue[] {
  const initialized = new Set(Object.keys(input.variables ?? {}));
  const refs: Array<{ source: TextSource; key: string }> = [];
  const seen = new Set<string>();

  for (const source of sources) {
    const { set, get } = scanVarMacros(source.text);
    for (const key of set) initialized.add(key);
    for (const key of get) {
      const signature = `${source.targetType}|${source.targetId}|${key}`;
      if (seen.has(signature)) continue;
      seen.add(signature);
      refs.push({ source, key });
    }
  }

  const issues: LintIssue[] = [];
  for (const ref of refs) {
    if (initialized.has(ref.key)) continue;
    issues.push({
      severity: 'warn',
      targetType: ref.source.targetType,
      targetId: ref.source.targetId,
      message: `${ref.source.label}引用了 {{getvar::${ref.key}}}，但全文与变量表里都没有对应的 {{setvar::${ref.key}}}，运行时会被替换成空串`,
      suggestion: `补一条 {{setvar::${ref.key}::初始值}}，或改用已经初始化过的变量名`,
      fix: { kind: 'initVariable', key: ref.key, value: '0', label: ref.source.label },
    });
  }

  return issues;
}

/** 静态体检：返回按「世界书 → 正则规则 → 变量引用」顺序排列的问题清单，空数组表示没发现问题 */
export function lintModPack(input: LintInput): LintIssue[] {
  const sources = collectTextSources(input.character, input.persona, input.worldbook);
  const issues: LintIssue[] = [];

  if (input.worldbook) issues.push(...lintWorldbook(input.worldbook.entries));
  if (input.regexRules && input.regexRules.length > 0) {
    issues.push(...lintRegexRules(input.regexRules));
  }
  issues.push(...lintVariables(input, sources));
  if (input.extensions?.length) issues.push(...lintExtensions(input.extensions));

  return issues;
}

/** 自动修复的结果：只带被改动过的部件，调用方按字段写回 store */
export interface LintFixResult {
  patch: {
    character?: Character;
    persona?: UserPersona;
    worldbook?: Worldbook;
    regexRules?: TextRule[];
  };
  /** 给作者看的人话变更清单，用于修复前的预览确认 */
  changes: string[];
}

/** 角色卡字段标签 → 字段名（与 collectTextSources 的 label 保持一致） */
const CHARACTER_FIELD_BY_LABEL: Record<string, keyof Character> = {
  开场白: 'firstMessage',
  示例对白: 'exampleDialogue',
  人设: 'personality',
  场景: 'scenario',
  说话风格: 'speakingStyle',
  人际关系: 'relationships',
  系统提示: 'systemPrompt',
  作者注释: 'authorNote',
  作者备注: 'creatorNotes',
};

const PERSONA_FIELD_BY_LABEL: Record<string, keyof UserPersona> = {
  身份设定: 'description',
  'AI 补充档案': 'aiNotes',
};

/** 在文本开头补一条 setvar；已经有同名初始化时返回 null 表示无需改动 */
function injectInitVar(text: string, key: string, value: string): string | null {
  if (typeof text !== 'string') return null;
  if (text.includes(`{{setvar::${key}::`)) return null;
  return `{{setvar::${key}::${value}}}${text}`;
}

function fixCharacterVar(
  character: Character,
  label: string,
  key: string,
  value: string
): Character | null {
  const greeting = /^备用开场白\s*(\d+)$/.exec(label);
  if (greeting) {
    const index = Number(greeting[1]) - 1;
    const list = character.alternateGreetings ?? [];
    if (index < 0 || index >= list.length) return null;
    const next = injectInitVar(list[index], key, value);
    if (!next) return null;
    const greetings = list.slice();
    greetings[index] = next;
    return { ...character, alternateGreetings: greetings };
  }
  const field = CHARACTER_FIELD_BY_LABEL[label];
  if (!field) return null;
  const current = character[field];
  if (typeof current !== 'string') return null;
  const next = injectInitVar(current, key, value);
  return next ? ({ ...character, [field]: next } as Character) : null;
}

function fixPersonaVar(
  persona: UserPersona,
  label: string,
  key: string,
  value: string
): UserPersona | null {
  const field = PERSONA_FIELD_BY_LABEL[label];
  if (!field) return null;
  const current = persona[field];
  if (typeof current !== 'string') return null;
  const next = injectInitVar(current, key, value);
  return next ? ({ ...persona, [field]: next } as UserPersona) : null;
}

/** 世界书：按 label 定位总纲 / 共享记忆 / 具体条目 */
function fixWorldbookVar(
  worldbook: Worldbook,
  label: string,
  targetId: string,
  key: string,
  value: string
): Worldbook | null {
  if (label === '世界观总纲') {
    const next = injectInitVar(worldbook.globalLore, key, value);
    return next ? { ...worldbook, globalLore: next } : null;
  }
  if (label === '共享记忆') {
    const next = injectInitVar(worldbook.chronicle ?? '', key, value);
    return next ? { ...worldbook, chronicle: next } : null;
  }
  let changed = false;
  const entries = worldbook.entries.map((entry) => {
    if (changed || entry.id !== targetId) return entry;
    const next = injectInitVar(entry.content, key, value);
    if (!next) return entry;
    changed = true;
    return { ...entry, content: next };
  });
  return changed ? { ...worldbook, entries } : null;
}

/**
 * 一键自动修复：只处理「能安全自动改」的三类问题，
 * 返回改动过的部件与变更清单；不修改入参，脏输入一律返回空补丁。
 */
export function applyLintFix(input: LintInput, issue: LintIssue): LintFixResult {
  const patch: LintFixResult['patch'] = {};
  const changes: string[] = [];
  const fix = issue.fix;
  if (!fix) return { patch, changes };

  if (fix.kind === 'enableAlwaysActive') {
    if (!input.worldbook) return { patch, changes };
    let hit = '';
    const entries = input.worldbook.entries.map((entry) => {
      if (entry.id !== issue.targetId || entry.alwaysActive) return entry;
      hit = entry.title;
      return { ...entry, alwaysActive: true };
    });
    if (hit) {
      patch.worldbook = { ...input.worldbook, entries };
      changes.push(`条目「${hit}」改为常驻：不再依赖关键词，必定注入`);
    }
    return { patch, changes };
  }

  if (fix.kind === 'enableRegex') {
    if (issue.targetType === 'worldbook' && input.worldbook) {
      let hit = '';
      const entries = input.worldbook.entries.map((entry) => {
        if (entry.id !== issue.targetId || entry.useRegex) return entry;
        hit = entry.title;
        return { ...entry, useRegex: true };
      });
      if (hit) {
        patch.worldbook = { ...input.worldbook, entries };
        changes.push(`条目「${hit}」打开「关键词按正则解释」，/…/ 写法开始生效`);
      }
    }
    if (issue.targetType === 'regexRule' && input.regexRules) {
      let hit = '';
      const rules = input.regexRules.map((rule) => {
        if (rule.id !== issue.targetId || rule.isRegex) return rule;
        hit = rule.name;
        return { ...rule, isRegex: true };
      });
      if (hit) {
        patch.regexRules = rules;
        changes.push(`规则「${hit}」改为按正则解释，/…/ 写法开始生效`);
      }
    }
    return { patch, changes };
  }

  const { key, value, label } = fix;
  if (issue.targetType === 'character' && input.character) {
    const next = fixCharacterVar(input.character, label, key, value);
    if (next) {
      patch.character = next;
      changes.push(`在角色卡「${label}」开头补 {{setvar::${key}::${value}}}，读取不再得到空串`);
    }
    return { patch, changes };
  }
  if (issue.targetType === 'persona' && input.persona) {
    const next = fixPersonaVar(input.persona, label, key, value);
    if (next) {
      patch.persona = next;
      changes.push(`在面具「${label}」开头补 {{setvar::${key}::${value}}}，读取不再得到空串`);
    }
    return { patch, changes };
  }
  if (issue.targetType === 'worldbook' && input.worldbook) {
    const next = fixWorldbookVar(input.worldbook, label, issue.targetId, key, value);
    if (next) {
      patch.worldbook = next;
      changes.push(`在「${label}」开头补 {{setvar::${key}::${value}}}，读取不再得到空串`);
    }
  }
  return { patch, changes };
}

export interface PromptDryRunInput {  /** 玩家这一轮输入的原文 */
  input: string;
  character?: Character;
  worldbook?: Worldbook;
  regexRules?: TextRule[];
  /** 当前变量表快照，用于展开 {{getvar::x}} */
  worldState?: VariableMap;
  /** 稳定随机种子；同一种子下概率条目的命中结果可复现 */
  seed?: string;
}

export interface DryRunTextStats {
  /** 该阶段的文本快照，便于工作台对比展示 */
  text: string;
  chars: number;
  tokens: number;
}

export interface PromptDryRunResult {
  /** 命中的世界书条目标题，按注入顺序排列 */
  matchedTitles: string[];
  matchedEntryIds: string[];
  /** 正则清洗前（宏已展开） */
  beforeRegex: DryRunTextStats;
  /** 正则清洗后（玩家真正看到的文本） */
  afterRegex: DryRunTextStats;
  regexChanged: boolean;
  /** 清洗节省的字符数；负数表示规则让文本变长 */
  charsSaved: number;
  /** 清洗节省的 Token 估算；负数表示规则让文本变长 */
  tokensSaved: number;
}

function toStats(text: string): DryRunTextStats {
  return { text, chars: text.length, tokens: estimateTokens(text) };
}

/** 粗略拼出这次请求会带上的「角色卡 + 世界书 + 输入」文本，只用于估算体量 */
function composeDryRunText(
  input: string,
  character: Character | undefined,
  entries: { title: string; content: string }[],
  worldbook: Worldbook | undefined
): string {
  const parts: string[] = [];

  if (character) {
    const card = [
      character.name,
      character.personality,
      character.scenario,
      character.speakingStyle,
      character.systemPrompt,
      character.authorNote,
    ]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .join('\n');
    if (card) parts.push(card);
  }

  if (worldbook?.globalLore?.trim()) parts.push(worldbook.globalLore.trim());
  for (const entry of entries) parts.push(`${entry.title}\n${entry.content}`);
  if (input.trim()) parts.push(input.trim());

  return parts.join('\n\n');
}

/**
 * 模拟试跑：不调用 LLM，只跑世界书触发、宏展开与正则清洗，
 * 让作者在保存模组前看到命中结果、清洗差异与体量估算。
 */
export function simulatePromptDryRun(options: PromptDryRunInput): PromptDryRunResult {
  const input = options.input ?? '';
  const recent = input.trim() ? [input] : [];
  const matched = matchWorldbook(options.worldbook, {
    fullText: input,
    recent,
    seed: options.seed ?? '',
  });

  const composed = composeDryRunText(input, options.character, matched.entries, options.worldbook);
  const expanded = replaceMacros(composed, {
    charName: options.character?.name ?? '角色',
    userName: '你',
    variables: options.worldState ?? {},
  });
  const cleaned = applyTextRules(expanded, options.regexRules);

  const beforeRegex = toStats(expanded);
  const afterRegex = toStats(cleaned);

  return {
    matchedTitles: matched.entries.map((e) => e.title),
    matchedEntryIds: matched.entries.map((e) => e.id),
    beforeRegex,
    afterRegex,
    regexChanged: cleaned !== expanded,
    charsSaved: beforeRegex.chars - afterRegex.chars,
    tokensSaved: beforeRegex.tokens - afterRegex.tokens,
  };
}
