/**
 * 会话事实账本（v0.6 记忆层）的纯类型定义。
 *
 * 只放字面量联合与接口，不依赖任何实现层模块，便于 types / utils / store / UI 复用。
 */

export type SessionFactKind = 'item' | 'place' | 'entity' | 'promise' | 'clue';
export type SessionFactStatus = 'active' | 'resolved' | 'superseded';
export type SessionFactOrigin = 'llm' | 'guard' | 'manual';

export interface SessionFact {
  id: string;
  kind: SessionFactKind;
  /** 主锚点词，如「灰鲸号」「青雀」；2~24 字 */
  subject: string;
  /** 触发别名/同义关键词，最多 6 个，如 ['搁浅的船', '货舱'] */
  aliases: string[];
  /** 一句话事实陈述，≤ 120 字 */
  statement: string;
  status: SessionFactStatus;
  pinned?: boolean;
  /** 首次确立与最近更新的消息下标（用于分支精准切割） */
  firstMsgIndex: number;
  lastMsgIndex: number;
  /** 战争迷雾继承：空或 undefined 表示全场公开 */
  visibleToCharacterIds?: string[];
  origin: SessionFactOrigin;
  /** 已一键晋升至世界书时的条目 id，用于防重复晋升 */
  promotedEntryId?: string;
  updatedAt: number;
}

/** 摘要种类：legacy 旧版滚动摘要；episode 不可变幕志 */
export type SummaryKind = 'legacy' | 'episode';
