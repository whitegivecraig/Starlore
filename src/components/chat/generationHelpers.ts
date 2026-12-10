import type { Character, ChatMessage, UserPersona } from '../../types/index.ts';
import type { Responder } from '../../utils/promptBuilder.ts';

const AUTO_REPLY_ID = '__auto__';

export interface ResponderContext {
  activeCharacter: Character;
  personas: UserPersona[];
  cast: Character[];
}

function toCastResponder(c: Character): Responder {
  return {
    kind: 'cast',
    id: c.id,
    name: c.name,
    description: [c.tagline, c.personality, c.speakingStyle].filter(Boolean).join('；'),
  };
}

export function buildMainResponder(activeCharacter: Character): Responder {
  return {
    kind: 'main',
    id: activeCharacter.id,
    name: activeCharacter.name,
  };
}

export function buildAutoResponder(ctx: ResponderContext): Responder {
  return {
    kind: 'auto',
    id: AUTO_REPLY_ID,
    name: 'AI 判断',
    candidates: [
      ctx.activeCharacter.name,
      ...ctx.personas.map((p) => p.name),
      ...ctx.cast.map((c) => c.name),
    ],
  };
}

export function resolveResponderById(replyAsId: string, ctx: ResponderContext): Responder {
  const main = buildMainResponder(ctx.activeCharacter);
  if (replyAsId === AUTO_REPLY_ID) return buildAutoResponder(ctx);
  if (!replyAsId) return main;
  const p = ctx.personas.find((x) => x.id === replyAsId);
  if (p) return { kind: 'persona', id: p.id, name: p.name, description: p.description };
  const c = ctx.cast.find((x) => x.id === replyAsId);
  if (c) return toCastResponder(c);
  return main;
}

export function resolveResponderFromMessage(msg: ChatMessage, ctx: ResponderContext): Responder {
  const main = buildMainResponder(ctx.activeCharacter);
  if (!msg.speakerName) return main;
  const p = ctx.personas.find((x) => x.id === msg.speakerId);
  if (p) return { kind: 'persona', id: p.id, name: p.name, description: p.description };
  const c = ctx.cast.find((x) => x.id === msg.speakerId);
  if (c) return toCastResponder(c);
  return { kind: 'persona', id: msg.speakerId ?? msg.speakerName, name: msg.speakerName };
}

export function resolveResponderByName(name: string, ctx: ResponderContext): Responder | null {
  const clean = name.trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (lower === ctx.activeCharacter.name.toLowerCase()) {
    return buildMainResponder(ctx.activeCharacter);
  }
  const p = ctx.personas.find((x) => x.name.toLowerCase() === lower);
  if (p) return { kind: 'persona', id: p.id, name: p.name, description: p.description };
  const c = ctx.cast.find((x) => x.name.toLowerCase() === lower);
  if (c) return toCastResponder(c);
  return null;
}

export function resolveTheaterTurnPlan(opts: {
  lastSpeakerName: string;
  directorGoal?: string;
  preferredSpeakerId?: string;
  isMultiScene: boolean;
  ctx: ResponderContext;
}): { targetResponder: Responder; theaterPrompt: string } {
  const { lastSpeakerName, directorGoal, preferredSpeakerId, isMultiScene, ctx } = opts;
  const main = buildMainResponder(ctx.activeCharacter);
  const auto = buildAutoResponder(ctx);

  let targetResponder: Responder;
  if (preferredSpeakerId && preferredSpeakerId !== 'auto') {
    if (preferredSpeakerId === ctx.activeCharacter.id) {
      targetResponder = main;
    } else {
      const castMatch = ctx.cast.find((c) => c.id === preferredSpeakerId);
      targetResponder = castMatch ? toCastResponder(castMatch) : main;
    }
  } else {
    targetResponder = ctx.cast.length > 0 || isMultiScene ? auto : main;
  }

  const goalHint = directorGoal?.trim()
    ? `\n【导演本场目标/冲突提示】${directorGoal.trim()}`
    : '';

  const speakerInstruction =
    targetResponder.kind !== 'auto'
      ? `请由「${targetResponder.name}」接续下一轮戏份，顺着当前情境自然回应或推动冲突，不要重复上一轮的话。`
      : `请顺着当前情境自然接续下一轮戏份；若有其他在场角色在场，优先让另一位角色接话或推动冲突与互动，不要重复上一轮的话。`;

  const theaterPrompt = `（剧场自主演戏轮次：上一轮发言或行动的是「${lastSpeakerName}」。${speakerInstruction}）${goalHint}`;
  return { targetResponder, theaterPrompt };
}
