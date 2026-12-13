/**
 * 聊天记录检索的纯逻辑层：
 * - 大小写不敏感的整词/短语子串匹配（不用正则，避免查询串里的特殊字符引发注入或语法错误）；
 * - 命中区间、命中计数、按消息聚合的命中列表；
 * - 存档列表过滤：标题 / 角色名之外，也能按消息正文召回。
 *
 * 这里只读数据、不做任何 DOM / store 操作，方便单测与复用。
 */
import type { ChatMessage, ChatSession } from '../types/index.ts';

export interface ChatMessageHit {
  message: ChatMessage;
  /** 消息在 session.messages 里的下标，供定位使用 */
  index: number;
  /** 这条消息内的命中次数 */
  count: number;
}

export interface ChatSearchOutcome {
  /** 有命中的消息，按原文顺序 */
  hits: ChatMessageHit[];
  /** 所有命中处的总数（一条消息可能命中多次） */
  occurrences: number;
}

/** 查询归一化：去首尾空白 + 小写。空查询一律视为「不搜」。 */
export function normalizeQuery(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * 在文本里找出全部匹配区间（半开区间 [start, end)）。
 * 采用「不相邻重叠」策略：命中后从命中末尾继续找，避免 "aa" 在 "aaa" 里重复计数。
 */
export function findMatchRanges(text: string, query: string): Array<[number, number]> {
  const q = normalizeQuery(query);
  if (!q || !text) return [];
  const lower = text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  let from = 0;
  while (from <= lower.length - q.length) {
    const idx = lower.indexOf(q, from);
    if (idx === -1) break;
    ranges.push([idx, idx + q.length]);
    from = idx + q.length;
  }
  return ranges;
}

export function countMatches(text: string, query: string): number {
  return findMatchRanges(text, query).length;
}

/** 把一段文本切成「普通 / 命中」片段，供渲染层包 <mark>。无查询时原样返回一段。 */
export function splitHighlightParts(
  text: string,
  query: string
): Array<{ text: string; hit: boolean }> {
  const ranges = findMatchRanges(text, query);
  if (ranges.length === 0) return [{ text, hit: false }];
  const parts: Array<{ text: string; hit: boolean }> = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), hit: false });
    parts.push({ text: text.slice(start, end), hit: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), hit: false });
  return parts;
}

/**
 * 在一个存档的消息列表里检索。
 * getText 允许调用方传「展示态文本」（已过清洗规则 / 面具占位符），缺省用存档原文。
 */
export function searchChatMessages(
  messages: ChatMessage[],
  query: string,
  opts?: { getText?: (msg: ChatMessage) => string }
): ChatSearchOutcome {
  const getText = opts?.getText ?? ((m: ChatMessage) => m.content);
  const hits: ChatMessageHit[] = [];
  let occurrences = 0;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const count = countMatches(getText(msg), query);
    if (count > 0) {
      hits.push({ message: msg, index: i, count });
      occurrences += count;
    }
  }
  return { hits, occurrences };
}

/** 以命中处为中心截一小段预览文本，折成单行并加省略号。 */
export function snippetAround(text: string, start: number, radius = 28): string {
  if (!text) return '';
  const s = Math.max(0, start - radius);
  const e = Math.min(text.length, start + radius);
  const prefix = s > 0 ? '…' : '';
  const suffix = e < text.length ? '…' : '';
  return `${prefix}${text.slice(s, e).replace(/\s+/g, ' ')}${suffix}`;
}

export interface SessionFilterResult {
  filtered: ChatSession[];
  /** 消息正文命中数 > 0 的会话 -> 命中条数（标题/角色命中的会话不在此表内） */
  matchCounts: Map<string, number>;
}

/**
 * 存档列表过滤：标题、角色名之外也匹配消息正文。
 * characterNameOf 由调用方注入（组件里就是从 characters 里查名字），保持本函数纯净可测。
 */
export function filterSessionsByQuery(
  sessions: ChatSession[],
  characterNameOf: (characterId: string) => string | undefined,
  query: string
): SessionFilterResult {
  const q = normalizeQuery(query);
  if (!q) return { filtered: sessions, matchCounts: new Map() };

  // 先扫一遍消息正文，得到每个会话的命中条数
  const matchCounts = new Map<string, number>();
  for (const s of sessions) {
    let count = 0;
    for (const m of s.messages) count += countMatches(m.content, q);
    if (count > 0) matchCounts.set(s.id, count);
  }

  const filtered = sessions.filter((s) => {
    if (s.title.toLowerCase().includes(q)) return true;
    if ((characterNameOf(s.characterId) ?? '').toLowerCase().includes(q)) return true;
    return matchCounts.has(s.id);
  });
  return { filtered, matchCounts };
}
