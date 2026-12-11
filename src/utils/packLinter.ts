import type { Character, UserPersona, Worldbook } from '../types/index.ts';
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
export type LintTargetType = 'character' | 'worldbook' | 'regexRule' | 'persona';

export interface LintIssue {
  severity: LintSeverity;
  targetType: LintTargetType;
  targetId: string;
  message: string;
  suggestion: string;
}

export interface LintInput {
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
      });
      continue;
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
    if (!rule.isRegex) continue;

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

  return issues;
}

export interface PromptDryRunInput {
  /** 玩家这一轮输入的原文 */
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
