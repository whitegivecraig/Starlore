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

/** 查找内容长度上限：正则引擎的回溯代价随模式长度增长，Agent 生成的规则不该无界 */
export const MAX_RULE_FIND_CHARS = 400;

/**
 * 若 i 位置起是一个「无界量词」，返回它结束后的下标；否则返回 -1。
 *
 * 只有 `+` / `*` / `{n,}` 会导致指数级回溯；`{n}` 与 `{n,m}` 都有上界，回溯次数可预期。
 */
function unboundedQuantEnd(pattern: string, i: number): number {
  const ch = pattern[i];
  if (ch === '+' || ch === '*') {
    const next = i + 1;
    // 懒惰量词 `+?` 与占有量词 `++` 同样无界
    return pattern[next] === '?' || pattern[next] === '+' ? next + 1 : next;
  }
  if (ch === '{') {
    const close = pattern.indexOf('}', i);
    if (close < 0) return -1;
    // `{n,}` 才是无界；`{n}` / `{n,m}` 都有上界
    if (!/^\d+,$/.test(pattern.slice(i + 1, close))) return -1;
    const next = close + 1;
    return pattern[next] === '?' ? next + 1 : next;
  }
  return -1;
}

/**
 * 检测「嵌套无界量词」——ReDoS 的典型来源。
 *
 * 判定：一个分组内部出现过无界量词，且这个分组本身又被无界量词修饰。
 * 例如 `(a+)+`、`(x+x+)+y`、`(\w+\s?)+$`。这类模式遇到不匹配的后缀时会指数级回溯，
 * 30 个字符就能阻塞主线程数秒，而 `applyTextRules` 在消息渲染路径上执行。
 *
 * 启发式而非完备判定：`{n,m}` 有界交替（如 `(a|aa)+`）这类歧义分支检测不到，
 * 所以同时用 `MAX_RULE_FIND_CHARS` 限制模式长度作为第二道闸。
 */
export function hasNestedQuantifier(pattern: string): boolean {
  /** groups[i]：第 i 个分组内部是否出现过无界量词 */
  const groups: boolean[] = [];
  const stack: number[] = [];
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];

    if (ch === '(') {
      stack.push(groups.length);
      groups.push(false);
      i += 1;
      continue;
    }

    if (ch === ')') {
      const idx = stack.pop();
      i += 1;
      const after = unboundedQuantEnd(pattern, i);
      if (after >= 0) {
        // 内层已有无界量词 + 外层又是无界量词 → 指数级回溯
        if (idx !== undefined && groups[idx]) return true;
        if (stack.length > 0) groups[stack[stack.length - 1]] = true;
        i = after;
      }
      continue;
    }

    // 消费一个原子：转义序列 / 字符类 / 普通字符
    let atomEnd: number;
    if (ch === '\\') {
      atomEnd = i + 2;
    } else if (ch === '[') {
      let j = i + 1;
      if (pattern[j] === '^') j += 1;
      if (pattern[j] === ']') j += 1; // `[]...]` 里第一个 ] 是字面量
      while (j < pattern.length && pattern[j] !== ']') {
        if (pattern[j] === '\\') j += 1;
        j += 1;
      }
      atomEnd = Math.min(j + 1, pattern.length);
    } else {
      atomEnd = i + 1;
    }

    const after = unboundedQuantEnd(pattern, atomEnd);
    if (after >= 0) {
      if (stack.length > 0) groups[stack[stack.length - 1]] = true;
      i = after;
    } else {
      i = atomEnd;
    }
  }

  return false;
}

/** 规则是否可用（给 UI 的即时校验用） */
export function ruleError(rule: TextRule): string | null {
  if (!rule.find.trim()) return null;
  if (rule.find.length > MAX_RULE_FIND_CHARS) {
    return `查找内容过长（上限 ${MAX_RULE_FIND_CHARS} 字，当前 ${rule.find.length} 字）`;
  }
  if (!rule.isRegex) return null;
  if (hasNestedQuantifier(rule.find)) {
    return '正则含嵌套量词（如 (a+)+），匹配失败时会指数级回溯导致界面卡死，请改写';
  }
  try {
    new RegExp(rule.find, (rule.flags || 'g').replace(/[^dgimsuvy]/g, '') || 'g');
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : '正则语法错误';
  }
}
