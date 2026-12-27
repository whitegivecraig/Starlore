import type { ChatMessage } from '../types/index.ts';
import type { StoryDraft } from './importAssets.ts';
import { mapRegexScriptFind } from './importNormalize.ts';
import { makeRule, ruleError, type TextRule } from './regexRules.ts';

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asStr(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function parseTimestamp(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const t = Date.parse(raw);
    if (Number.isFinite(t)) return t;
  }
  return fallback;
}

/**
 * 检测文本是否为 SillyTavern / TavernAI / AgnAI 的 JSONL 聊天记录：
 * 至少两行合法 JSON 对象，且首行含聊天头或包含带 mes/is_user 的消息行。
 */
export function isJsonlChatText(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return false;
  let parsedCount = 0;
  let hasChatShape = false;
  for (let i = 0; i < Math.min(lines.length, 6); i += 1) {
    if (!lines[i].startsWith('{')) return false;
    try {
      const rec = asRecord(JSON.parse(lines[i]));
      if (!rec) return false;
      parsedCount += 1;
      if (
        typeof rec.mes === 'string' ||
        typeof rec.is_user === 'boolean' ||
        typeof rec.character_name === 'string' ||
        typeof rec.user_name === 'string'
      ) {
        hasChatShape = true;
      }
    } catch {
      return false;
    }
  }
  return parsedCount >= 2 && hasChatShape;
}

/** 解析 SillyTavern .jsonl 聊天记录为 StoryDraft（保留 swipes 与 swipe_id） */
export function parseJsonlChat(
  text: string,
  fallbackTitle: string,
  warnings: string[]
): StoryDraft | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let characterName = '';
  let userName = '';
  const messages: ChatMessage[] = [];
  const baseTs = Date.now() - lines.length * 1000;
  let skippedLines = 0;

  for (let i = 0; i < lines.length; i += 1) {
    let rec: Record<string, unknown> | null = null;
    try {
      rec = asRecord(JSON.parse(lines[i]));
    } catch {
      skippedLines += 1;
      continue;
    }
    if (!rec) continue;

    // 首行常见元数据头：{ user_name, character_name, create_date, chat_metadata }
    if (i === 0 && typeof rec.mes !== 'string' && (typeof rec.character_name === 'string' || typeof rec.user_name === 'string')) {
      characterName = asStr(rec.character_name).trim();
      userName = asStr(rec.user_name).trim();
      continue;
    }

    if (rec.is_system === true && !asStr(rec.mes).trim()) continue;
    const content = asStr(rec.mes);
    if (!content.trim()) continue;

    const isUser = rec.is_user === true;
    const rawSwipes = Array.isArray(rec.swipes)
      ? rec.swipes.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];
    const swipeId =
      typeof rec.swipe_id === 'number' && Number.isFinite(rec.swipe_id)
        ? Math.max(0, Math.min(Math.max(0, rawSwipes.length - 1), Math.floor(rec.swipe_id)))
        : 0;
    const speaker = asStr(rec.name).trim();
    if (!isUser && !characterName && speaker) characterName = speaker;
    if (isUser && !userName && speaker) userName = speaker;

    messages.push({
      id: `jsonl-msg-${i}`,
      role: isUser ? 'user' : 'assistant',
      content,
      timestamp: parseTimestamp(rec.send_date ?? rec.timestamp, baseTs + i * 1000),
      ...(isUser && speaker ? { personaName: speaker } : {}),
      ...(!isUser && speaker ? { speakerName: speaker } : {}),
      ...(rawSwipes.length > 1 ? { swipes: rawSwipes, swipeIndex: swipeId } : {}),
    });
  }

  if (skippedLines > 0) {
    warnings.push(`JSONL 中跳过 ${skippedLines} 行无法解析的记录`);
  }
  if (messages.length === 0) return null;

  const title = (fallbackTitle || (characterName ? `${characterName} 的导入记录` : '导入的酒馆对话')).trim();
  return {
    title,
    messages,
    ...(characterName ? { sourceCharacterName: characterName } : {}),
    ...(userName ? { sourcePersonaName: userName } : {}),
  };
}

/** 从酒馆 regex_scripts 条目映射出保留完整作用域字段的 TextRule */
export function mapStRegexScriptToRule(
  raw: unknown,
  fallbackName: string,
  warnings?: string[]
): TextRule | null {
  const script = asRecord(raw);
  if (!script) return null;
  const findRaw = asStr(script.findRegex);
  if (!findRaw) return null;
  const mapped = mapRegexScriptFind(findRaw);
  const placement = Array.isArray(script.placement)
    ? script.placement.filter((n): n is number => typeof n === 'number' && Number.isInteger(n))
    : undefined;
  const trimStrings = Array.isArray(script.trimStrings)
    ? script.trimStrings.filter((s): s is string => typeof s === 'string' && s.length > 0)
    : undefined;
  const minDepth =
    typeof script.minDepth === 'number' && Number.isFinite(script.minDepth) && script.minDepth >= 0
      ? Math.floor(script.minDepth)
      : undefined;
  const maxDepth =
    typeof script.maxDepth === 'number' && Number.isFinite(script.maxDepth) && script.maxDepth >= 0
      ? Math.floor(script.maxDepth)
      : undefined;
  const sub = script.substituteRegex;
  const substituteRegex = sub === 0 || sub === 1 || sub === 2 ? sub : undefined;
  const rule = makeRule({
    name: asStr(script.scriptName).trim() || fallbackName,
    find: mapped.find,
    replace: asStr(script.replaceString),
    isRegex: mapped.isRegex,
    flags: mapped.flags,
    enabled: false,
    ...(placement && placement.length > 0 ? { placement } : {}),
    ...(typeof script.markdownOnly === 'boolean' ? { markdownOnly: script.markdownOnly } : {}),
    ...(typeof script.promptOnly === 'boolean' ? { promptOnly: script.promptOnly } : {}),
    ...(minDepth !== undefined ? { minDepth } : {}),
    ...(maxDepth !== undefined ? { maxDepth } : {}),
    ...(trimStrings && trimStrings.length > 0 ? { trimStrings } : {}),
    ...(substituteRegex !== undefined ? { substituteRegex } : {}),
  });
  const err = ruleError(rule);
  if (err && warnings) {
    warnings.push(`${fallbackName}：正则「${rule.name}」存在风险或语法问题（${err}），已默认关闭`);
  }
  return rule;
}

/** 识别 SillyTavern 独立导出的 Regex JSON（单条或数组） */
export function parseStandaloneRegexScripts(
  parsed: unknown,
  fallbackName = '导入正则',
  warnings?: string[]
): TextRule[] {
  const list = Array.isArray(parsed)
    ? parsed
    : asRecord(parsed)?.findRegex !== undefined
      ? [parsed]
      : [];
  const rules: TextRule[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec || typeof rec.findRegex !== 'string') continue;
    const rule = mapStRegexScriptToRule(rec, fallbackName, warnings);
    if (rule) rules.push(rule);
  }
  return rules;
}
