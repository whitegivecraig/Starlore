import { uid } from './id.ts';

/**
 * 正文替换规则：模型的口癖、格式错误、多余标记，都可以在展示层就地改掉。
 *
 * 只改「显示出来的文本」，不改存档里的原文——导出、同步、重新生成都还是原始内容，
 * 规则写坏了删掉即可，不会污染剧情。
 */

export interface TextRule {
  id: string;
  name: string;
  find: string;
  replace: string;
  /** 查找内容按正则解释；关闭则按字面量替换 */
  isRegex: boolean;
  /** 正则 flags，默认 g */
  flags: string;
  enabled: boolean;
}

const regexCache = new Map<string, RegExp | null>();

function compile(find: string, flags: string): RegExp | null {
  const key = `${flags}/${find}`;
  if (regexCache.has(key)) return regexCache.get(key) ?? null;
  let compiled: RegExp | null = null;
  try {
    const safeFlags = flags.replace(/[^dgimsuvy]/g, '') || 'g';
    compiled = new RegExp(find, safeFlags.includes('g') ? safeFlags : `${safeFlags}g`);
  } catch {
    compiled = null;
  }
  // 缓存别无限长：规则通常只有几条，超过 200 条就重置
  if (regexCache.size > 200) regexCache.clear();
  regexCache.set(key, compiled);
  return compiled;
}

/** 依次应用启用的规则；任何一条写错都跳过它，不影响其他规则 */
export function applyTextRules(text: string, rules: TextRule[] | undefined): string {
  if (!rules || rules.length === 0 || !text) return text;
  let out = text;
  for (const rule of rules) {
    if (!rule.enabled || !rule.find) continue;
    if (rule.isRegex) {
      const re = compile(rule.find, rule.flags || 'g');
      if (!re) continue;
      re.lastIndex = 0;
      out = out.replace(re, rule.replace);
    } else {
      out = out.split(rule.find).join(rule.replace);
    }
  }
  return out;
}

export function makeRule(patch: Partial<TextRule> = {}): TextRule {
  return {
    id: uid('rule'),
    name: patch.name ?? '新规则',
    find: patch.find ?? '',
    replace: patch.replace ?? '',
    isRegex: patch.isRegex ?? true,
    flags: patch.flags ?? 'g',
    enabled: patch.enabled ?? true,
  };
}

/** 设置面板里的「添加示例」，覆盖最常见的三类脏文本 */
export const RULE_TEMPLATES: { name: string; find: string; replace: string; isRegex: boolean }[] = [
  {
    name: '去掉元叙述括号',
    find: '（(?:注|旁白|系统|提示)[^）]{0,80}）',
    replace: '',
    isRegex: true,
  },
  {
    name: '统一省略号',
    find: '\\.{3,}',
    replace: '……',
    isRegex: true,
  },
  {
    name: '压缩多余空行',
    find: '\n{3,}',
    replace: '\n\n',
    isRegex: true,
  },
];

/** 规则是否可用（给 UI 的即时校验用） */
export function ruleError(rule: TextRule): string | null {
  if (!rule.find.trim()) return null;
  if (!rule.isRegex) return null;
  try {
    new RegExp(rule.find, (rule.flags || 'g').replace(/[^dgimsuvy]/g, '') || 'g');
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : '正则语法错误';
  }
}
