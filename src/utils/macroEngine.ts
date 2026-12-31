/**
 * 宏解析与 MVU 轻量变量引擎
 *
 * 底层规则全部来自 macroRegistry.ts（单一数据源）：
 * 1. 提示词宏（Prompt Macros）：
 *    - {{char}} / {{user}} / {{time}} / {{date}} / {{weekday}}
 *    - {{random:a,b,c}} / {{random::a::b::c}} / {{pick:...}}
 *    - {{roll:1d20}} / {{roll:2d6+3}}
 *    - {{lastMessage}} / {{lastUserMessage}} / {{lastCharMessage}}
 *    - {{getvar::key}} / {{setvar::key::val}} / {{addvar::key::num}} / {{incvar::key}} / {{decvar::key}}
 *    - {{// 注释}}（自动剥离）
 *
 * 2. 回复侧变量更新（MVU / UpdateVariable）：
 *    - 识别正文中的 {{setvar::...}} / {{addvar::...}} / {{incvar::...}} / {{decvar::...}}
 *      以及 <UpdateVariable>...</UpdateVariable>（支持 _.set('k', v) / _.add('k', d) / k = v）
 *    - 自动剥离更新标签并产出新的变量快照，随 ChatMessage 存档以支持重生成/删消息/分支回滚。
 */

import {
  BUILTIN_INLINE_VAR_DIRECTIVE_ID,
  BUILTIN_VARIABLE_DIRECTIVE_ID,
  VARIABLE_DIRECTIVE_IDS,
  defaultMacroRegistry,
  defaultReplyDirectiveRegistry,
  parseUpdateVariableBlock,
  type MacroRegistry,
  type ReplyDirectiveRegistry,
  type VariableDirectiveOp,
  type VariableMap,
} from './macroRegistry.ts';
import { guardVariableUpdates } from './varDiff.ts';

export type { VariableMap };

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

export function replaceMacros(
  text: string,
  ctx: MacroContext,
  registry: MacroRegistry = defaultMacroRegistry
): string {
  if (!text || !text.includes('{{')) return text;
  const variables: VariableMap = ctx.mutableVars ?? { ...(ctx.variables ?? {}) };
  return registry.replace(text, {
    charName: ctx.charName,
    userName: ctx.userName,
    variables,
    lastMessage: ctx.lastMessage,
    lastUserMessage: ctx.lastUserMessage,
    lastCharMessage: ctx.lastCharMessage,
    now: new Date(),
  });
}

/** 流式输出阶段隐藏完整及尚未闭合的 <UpdateVariable> / {{setvar}} 及已注册回复指令，避免闪烁 */
export function stripStreamingVariableTags(
  text: string,
  directiveRegistry: ReplyDirectiveRegistry = defaultReplyDirectiveRegistry
): string {
  if (!text) return '';
  let out = directiveRegistry.stripStreaming(text);
  if (directiveRegistry === defaultReplyDirectiveRegistry) {
    out = defaultMacroRegistry.stripStreamingMacros(out);
  }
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
  baseVars?: VariableMap,
  directiveRegistry: ReplyDirectiveRegistry = defaultReplyDirectiveRegistry
): { cleanedText: string; variables: VariableMap; changed: boolean } {
  const nextVars: VariableMap = { ...(baseVars ?? {}) };
  let changed = false;

  const extracted = directiveRegistry.extract(rawText, { ids: VARIABLE_DIRECTIVE_IDS });
  const blockLists = (extracted.results[BUILTIN_VARIABLE_DIRECTIVE_ID] ?? []) as VariableDirectiveOp[][];
  for (const ops of blockLists) {
    for (const op of ops) {
      if (op.apply(nextVars)) changed = true;
    }
  }
  const inlineOps = (extracted.results[BUILTIN_INLINE_VAR_DIRECTIVE_ID] ?? []) as VariableDirectiveOp[];
  for (const op of inlineOps) {
    if (op.apply(nextVars)) changed = true;
  }

  let cleaned = extracted.cleanedText;
  // 被 max_tokens 截断在未闭合 <UpdateVariable> 中途时：抢救已写完整的行，并彻底剥离残留尾巴防标签泄漏
  const unclosedRe = /<UpdateVariable(?:\s[^>]*)?>([\s\S]*)$/i;
  const unclosedMatch = unclosedRe.exec(cleaned);
  if (unclosedMatch) {
    const safeLines = unclosedMatch[1]
      .split(/\r?\n/)
      .filter((line) => (line.match(/'/g)?.length ?? 0) % 2 === 0 && (line.match(/"/g)?.length ?? 0) % 2 === 0)
      .join('\n');
    for (const op of parseUpdateVariableBlock(safeLines)) {
      if (op.apply(nextVars)) changed = true;
    }
    cleaned = cleaned.slice(0, unclosedMatch.index);
  }
  // 截断在开标签本身（如 `<UpdateVar`）时同样剥离，避免半截标签泄漏到正文
  cleaned = cleaned.replace(/<UpdateV[a-zA-Z]*$/i, '');

  const guarded = changed ? guardVariableUpdates(baseVars, nextVars).variables : nextVars;
  return {
    cleanedText: cleaned.replace(/\n{3,}/g, '\n\n').trimEnd(),
    variables: guarded,
    changed,
  };
}
