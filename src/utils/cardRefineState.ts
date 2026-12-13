import type { CardRefineMeta, ChatMessage, Character, ChatSession } from '../types/index.ts';

/**
 * 角色卡「自动优化」的水位线计算。
 *
 * 纯函数，不碰网络也不碰 localStorage：hook 用它判断该不该优化，
 * 优化器用它截取「上次优化之后的新剧情」。
 */

/** 占位气泡和空消息不算剧情 */
export function isRealDialogue(msg: ChatMessage): boolean {
  const text = msg.content.trim();
  return text.length > 0 && text !== '...';
}

/** 生成一条消息时记下的水位线 */
export function cardBaseline(session?: ChatSession): Pick<
  CardRefineMeta,
  'sessionId' | 'messageCount' | 'lastMessageId'
> {
  const messages = session?.messages ?? [];
  return {
    sessionId: session?.id,
    messageCount: messages.length,
    lastMessageId: messages[messages.length - 1]?.id,
  };
}

/** 手动保存角色卡也重置水位线：别在用户刚改完之后又立刻自动改写 */
export function manualBaseOf(character: Character): NonNullable<CardRefineMeta['manualBase']> {
  const base: NonNullable<CardRefineMeta['manualBase']> = {};
  for (const key of ['tagline', 'personality', 'speakingStyle', 'scenario', 'appearance', 'relationships'] as const) {
    const v = (character[key] || '').trim();
    if (v) base[key] = v;
  }
  return base;
}

/**
 * 手动保存：把当前字段记为「用户原设」快照。
 * keepExistingBase=true 用于「手动点优化」——结果是模型写的，不能升格成用户原设。
 */
export function markManualEdit(
  session?: ChatSession,
  character?: Character,
  keepExistingBase = false
): CardRefineMeta {
  const manualBase = character
    ? keepExistingBase
      ? (character.cardRefine?.manualBase ?? manualBaseOf(character))
      : manualBaseOf(character)
    : undefined;
  return {
    ...cardBaseline(session),
    lastRefinedAt: Date.now(),
    manualEditAt: Date.now(),
    source: 'manual',
    ...(manualBase ? { manualBase } : {}),
  };
}

export interface RefineStats {
  /** 上次优化之后的新消息（已滤掉占位气泡） */
  newMessages: ChatMessage[];
  /** 新消息总字数 */
  newChars: number;
  /** 新剧情里有没有真正的对话（至少一条用户发言或角色回复） */
  hasDialogue: boolean;
}

/**
 * 取某张角色卡相对当前存档的「未消化剧情」。
 *
 * 优先用消息 id 定位水位（分支/删消息后比条数可靠）；跨存档则按时间筛，
 * 没有优化记录的旧存档把开场白当作已知内容，不把开场白重复喂给模型。
 */
export function pendingMetaStats(
  meta: CardRefineMeta | undefined,
  session: ChatSession | undefined
): RefineStats {
  const messages = session?.messages ?? [];
  let fresh: ChatMessage[];

  if (!session) {
    fresh = [];
  } else if (meta?.sessionId === session.id) {
    const idx = meta.lastMessageId
      ? messages.findIndex((m) => m.id === meta.lastMessageId)
      : -1;
    if (idx >= 0) {
      fresh = messages.slice(idx + 1);
    } else {
      // 水位消息被删/分支持掉了，退回条数估算
      fresh = messages.slice(Math.min(Math.max(meta.messageCount ?? 0, 0), messages.length));
    }
  } else {
    const since = meta?.lastRefinedAt ?? 0;
    fresh = since > 0 ? messages.filter((m) => m.timestamp > since) : messages.slice(1);
  }

  const newMessages = fresh.filter(isRealDialogue);
  const newChars = newMessages.reduce((sum, m) => sum + m.content.length, 0);
  const hasDialogue = newMessages.some((m) => m.role === 'user' || m.role === 'assistant');
  return { newMessages, newChars, hasDialogue };
}

export function pendingRefineStats(
  character: Character,
  session: ChatSession | undefined
): RefineStats {
  return pendingMetaStats(character.cardRefine, session);
}

/** 配角只有真的在场/被提到时才跟着优化，避免为一句路人台词白跑一次模型 */
export function isRelevantToCharacter(
  msg: ChatMessage,
  character: Character,
  mainCharacterId: string
): boolean {
  if (character.id === mainCharacterId) return true;
  if (msg.speakerId === character.id) return true;
  return !!msg.speakerName && msg.speakerName.trim() === character.name.trim();
}
