import { uid } from './id';

export type BuiltinPromptKey =
  | 'system_directive'
  | 'char_system_prompt'
  | 'language_guard'
  | 'memory'
  | 'plot'
  | 'char_profile'
  | 'world_lore'
  | 'world_entries'
  | 'cast'
  | 'persona'
  | 'scene_rules'
  | 'chat_history';

export interface PromptBlock {
  id: string;
  name: string;
  kind: 'builtin' | 'custom';
  builtinKey?: BuiltinPromptKey;
  role: 'system' | 'user' | 'assistant';
  enabled: boolean;
  /** 自定义块正文（支持 {{char}} / {{user}} / {{getvar::...}} 等全部宏） */
  content?: string;
}

export const DEFAULT_PROMPT_BLOCKS: PromptBlock[] = [
  { id: 'blk-sys', name: '全局系统指令', kind: 'builtin', builtinKey: 'system_directive', role: 'system', enabled: true },
  { id: 'blk-csys', name: '角色卡附加指令', kind: 'builtin', builtinKey: 'char_system_prompt', role: 'system', enabled: true },
  { id: 'blk-lang', name: '中文输出约束', kind: 'builtin', builtinKey: 'language_guard', role: 'system', enabled: true },
  { id: 'blk-mem', name: '长期记忆与 RAG 检索', kind: 'builtin', builtinKey: 'memory', role: 'system', enabled: true },
  { id: 'blk-plot', name: '玩家剧情框架', kind: 'builtin', builtinKey: 'plot', role: 'system', enabled: true },
  { id: 'blk-char', name: '主角角色档案', kind: 'builtin', builtinKey: 'char_profile', role: 'system', enabled: true },
  { id: 'blk-wlore', name: '世界观总纲', kind: 'builtin', builtinKey: 'world_lore', role: 'system', enabled: true },
  { id: 'blk-wentry', name: '世界书命中条目', kind: 'builtin', builtinKey: 'world_entries', role: 'system', enabled: true },
  { id: 'blk-cast', name: '人物调度与配角', kind: 'builtin', builtinKey: 'cast', role: 'system', enabled: true },
  { id: 'blk-persona', name: '当前对话者面具', kind: 'builtin', builtinKey: 'persona', role: 'system', enabled: true },
  { id: 'blk-scene', name: '在场人物与发言规则', kind: 'builtin', builtinKey: 'scene_rules', role: 'system', enabled: true },
  { id: 'blk-hist', name: '对话历史（含 @D 插入）', kind: 'builtin', builtinKey: 'chat_history', role: 'system', enabled: true },
];

export function normalizePromptBlocks(raw?: PromptBlock[] | null): PromptBlock[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_PROMPT_BLOCKS.map((b) => ({ ...b }));
  }
  const seenBuiltin = new Set<BuiltinPromptKey>();
  const valid: PromptBlock[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    if (item.kind === 'builtin' && item.builtinKey) {
      if (seenBuiltin.has(item.builtinKey)) continue;
      seenBuiltin.add(item.builtinKey);
      valid.push({ ...item });
    } else if (item.kind === 'custom') {
      valid.push({
        id: item.id || uid('blk'),
        name: item.name || '自定义提示词',
        kind: 'custom',
        role: item.role === 'user' || item.role === 'assistant' ? item.role : 'system',
        enabled: item.enabled !== false,
        content: item.content ?? '',
      });
    }
  }
  // 补齐缺失的内置块，确保升级后不丢核心能力
  for (const def of DEFAULT_PROMPT_BLOCKS) {
    if (def.builtinKey && !seenBuiltin.has(def.builtinKey)) {
      const chatIdx = valid.findIndex((b) => b.builtinKey === 'chat_history');
      if (chatIdx >= 0 && def.builtinKey !== 'chat_history') {
        valid.splice(chatIdx, 0, { ...def });
      } else {
        valid.push({ ...def });
      }
    }
  }
  return valid;
}

const ST_IDENTIFIER_MAP: Record<string, BuiltinPromptKey> = {
  main: 'system_directive',
  charDescription: 'char_profile',
  worldInfoBefore: 'world_lore',
  worldInfoAfter: 'world_entries',
  personaDescription: 'persona',
  chatHistory: 'chat_history',
};

/**
 * 解析 SillyTavern Chat Completion 预设 JSON（或本应用导出的预设 JSON）
 */
export function parsePromptPresetJson(
  raw: unknown
): { blocks: PromptBlock[]; customCount: number } | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  // 1. 本应用格式
  if (Array.isArray(obj.blocks)) {
    const blocks = normalizePromptBlocks(obj.blocks as PromptBlock[]);
    return {
      blocks,
      customCount: blocks.filter((b) => b.kind === 'custom').length,
    };
  }

  // 2. SillyTavern Chat Completion Preset ({ prompts: [...], prompt_order: [...] })
  if (!Array.isArray(obj.prompts)) return null;

  const promptById = new Map<string, Record<string, unknown>>();
  for (const p of obj.prompts) {
    if (p && typeof p === 'object') {
      const rec = p as Record<string, unknown>;
      if (typeof rec.identifier === 'string') {
        promptById.set(rec.identifier, rec);
      }
    }
  }

  // 解析 prompt_order（取 character_id = 100001 或第一个有效 order）
  const orderEntries: Array<{ identifier: string; enabled: boolean }> = [];
  if (Array.isArray(obj.prompt_order)) {
    const preferred =
      obj.prompt_order.find(
        (o) => o && typeof o === 'object' && (o as Record<string, unknown>).character_id === 100001
      ) ?? obj.prompt_order[0];
    const orderArr =
      preferred && typeof preferred === 'object'
        ? (preferred as Record<string, unknown>).order
        : undefined;
    if (Array.isArray(orderArr)) {
      for (const item of orderArr) {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          if (typeof rec.identifier === 'string') {
            orderEntries.push({
              identifier: rec.identifier,
              enabled: rec.enabled !== false,
            });
          }
        }
      }
    }
  }

  const orderedIds =
    orderEntries.length > 0
      ? orderEntries
      : Array.from(promptById.keys()).map((identifier) => ({
          identifier,
          enabled: promptById.get(identifier)?.enabled !== false,
        }));

  const blocks: PromptBlock[] = [];
  const usedBuiltin = new Set<BuiltinPromptKey>();
  let customCount = 0;

  for (const item of orderedIds) {
    const def = promptById.get(item.identifier);
    const mappedKey = ST_IDENTIFIER_MAP[item.identifier];
    if (mappedKey && !usedBuiltin.has(mappedKey)) {
      usedBuiltin.add(mappedKey);
      const base = DEFAULT_PROMPT_BLOCKS.find((b) => b.builtinKey === mappedKey)!;
      blocks.push({ ...base, enabled: item.enabled });
      // 如果是 main 且本身有自定义内容，也作为一条紧随其后的自定义块保留破限/主提示
      const content = typeof def?.content === 'string' ? def.content.trim() : '';
      if (item.identifier === 'main' && content) {
        customCount += 1;
        blocks.push({
          id: uid('blk'),
          name: typeof def?.name === 'string' && def.name ? `${def.name}（预设正文）` : 'ST 主提示词',
          kind: 'custom',
          role: def?.role === 'user' || def?.role === 'assistant' ? def.role : 'system',
          enabled: item.enabled,
          content,
        });
      }
      continue;
    }

    if (!def) continue;
    // 跳过 ST 空占位符（如 charPersonality / scenario / dialogueExamples 已合并进 char_profile）
    if (
      item.identifier === 'charPersonality' ||
      item.identifier === 'scenario' ||
      item.identifier === 'dialogueExamples'
    ) {
      continue;
    }

    const content = typeof def.content === 'string' ? def.content.trim() : '';
    if (!content) continue;
    customCount += 1;
    blocks.push({
      id: uid('blk'),
      name: typeof def.name === 'string' && def.name ? def.name : item.identifier,
      kind: 'custom',
      role: def.role === 'user' || def.role === 'assistant' ? def.role : 'system',
      enabled: item.enabled,
      content,
    });
  }

  const normalized = normalizePromptBlocks(blocks);
  return { blocks: normalized, customCount };
}

export function exportPromptPresetJson(blocks: PromptBlock[]): string {
  return JSON.stringify(
    {
      format: 'starlore-prompt-preset-v1',
      blocks,
    },
    null,
    2
  );
}
