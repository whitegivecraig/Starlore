import type { ChatMessage } from '../types/index.ts';

/** 一次给几条候选：太多反而选不出来 */
export const REPLY_SUGGEST_COUNT = 3;
/** 单条候选最多保留的字数（超出截断，避免胶囊被撑爆） */
export const REPLY_SUGGEST_MAX_CHARS = 60;
/** 组装提示词时回看最近几条消息 */
const REPLY_SUGGEST_RECENT_MESSAGES = 8;
/** 单条消息在提示词里的最大字符数 */
const REPLY_SUGGEST_MESSAGE_CHARS = 200;

export interface ReplySuggestPromptParams {
  personaName: string;
  characterName: string;
  messages: ChatMessage[];
  count?: number;
}

function compact(value: string, limit: number): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : flat;
}

function describe(message: ChatMessage, params: ReplySuggestPromptParams): string {
  const content = compact(message.content, REPLY_SUGGEST_MESSAGE_CHARS);
  if (!content) return '';
  if (message.kind === 'directive') return `【旁白】${content}`;
  const speaker =
    message.role === 'user'
      ? message.personaName || params.personaName
      : message.speakerName || params.characterName;
  return `${speaker}：${content}`;
}

/**
 * 「接话选项」提示词：只要玩家这一侧可以说的话 / 可以做的动作，
 * 不进入旁白，也不让模型替 AI 角色继续推进剧情。
 */
export function buildReplySuggestPrompt(params: ReplySuggestPromptParams): string {
  const count = params.count ?? REPLY_SUGGEST_COUNT;
  const recent = params.messages
    .slice(-REPLY_SUGGEST_RECENT_MESSAGES)
    .map((m) => describe(m, params))
    .filter(Boolean)
    .join('\n');

  return [
    `玩家正在扮演「${params.personaName}」，对手角色是「${params.characterName}」。`,
    '下面是最近的剧情：',
    recent || '（刚开场，还没有对话）',
    '',
    `请站在玩家「${params.personaName}」这一边，给出 ${count} 条接下来可以接的话或可以做的动作。`,
    `要求：每条一行、不超过 ${REPLY_SUGGEST_MAX_CHARS} 字；不要编号说明，直接给内容；`,
    '台词用「」或“”包住，动作和神态用 *斜体*；三条要有明显不同的方向（试探 / 主动 / 回避）。',
    '不要替玩家直接决定重大行动，不要替 AI 角色回话，不要叙事，不要替玩家推进后续剧情。',
  ].join('\n');
}

const LINE_LEADER = /^\s*(?:[-*•·]|\d+\s*[.、)）]|[（(]\s*\d+\s*[)）])\s*/;
const OPTION_PREFIX = /^选项\s*\d+\s*[：:]\s*/;

/**
 * 解析模型返回的候选：容忍编号、列表符号、代码围栏、包裹引号，
 * 去重后按上限截断；解析不出内容时返回空数组，由界面给降级提示。
 */
export function parseReplySuggestions(raw: string, limit = REPLY_SUGGEST_COUNT): string[] {
  if (!raw) return [];
  const text = raw.replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '');
  const items: string[] = [];

  for (const line of text.split(/\r?\n/)) {
    let value = line.replace(LINE_LEADER, '').replace(OPTION_PREFIX, '').trim();
    if (!value) continue;
    value = value.replace(/^["“「『](.*)["”」』]$/, '$1').trim();
    if (!value) continue;
    const chars = Array.from(value);
    if (chars.length > REPLY_SUGGEST_MAX_CHARS) {
      value = `${chars.slice(0, REPLY_SUGGEST_MAX_CHARS).join('')}…`;
    }
    if (items.includes(value)) continue;
    items.push(value);
    if (items.length >= limit) break;
  }

  return items;
}

/** 离线演示 / 还没配模型时的兜底候选：至少让新玩家知道接话长什么样 */
export function fallbackReplySuggestions(characterName: string): string[] {
  return [
    `*先不说话，观察${characterName}的表情和动作*`,
    `“${characterName}，你刚才那句话是什么意思？”`,
    '*后退半步，把手放在随时能抽身的位置*',
  ];
}
