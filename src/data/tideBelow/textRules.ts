import type { TextRule } from '../../utils/regexRules.ts';

/**
 * 《潮汐之下》默认正文清洗正则（独立轻量模块，供 AgentWorkbench 等按需动态加载，
 * 避免仅为了 3 条正则规则静态引入整包角色卡与世界书数据）。
 */
export const TIDE_TEXT_RULES: TextRule[] = [
  {
    id: 'tide-rule-quotes',
    name: '统一中文引号',
    find: '「([^」]*)」',
    replace: '“$1”',
    isRegex: true,
    flags: 'g',
    enabled: true,
  },
  {
    id: 'tide-rule-tilde',
    name: '统一波浪号',
    find: '~{2,}',
    replace: '——',
    isRegex: true,
    flags: 'g',
    enabled: true,
  },
  {
    id: 'tide-rule-debug',
    name: '清除调试标记',
    find: '[DEBUG]',
    replace: '',
    isRegex: false,
    flags: 'g',
    enabled: true,
  },
];
