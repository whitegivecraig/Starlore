import type { Character, ChatMessage, TrpgRulePreset, UserPersona } from '../../types/index.ts';
import type { Responder } from '../../utils/promptBuilder.ts';
import { computeCastSilentTurns, SPOTLIGHT_SILENT_THRESHOLD, type SpotlightCastMember } from '../../utils/directorEngine.ts';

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

/**
 * 把当前存档里的「在场 NPC」整理成聚光灯候选：带上沉默轮次与世界账本里的一行式立场。
 * - 主角角色卡默认视为在场；在场列表非空时，其余配角按列表过滤（离场的人不再抢戏）；
 * - 沉默轮次按真实消息回算，不依赖存档额外字段。
 */
export function buildSpotlightCastMembers(params: {
  lead: Character;
  cast: Character[];
  messages: ChatMessage[];
  presentCharacterIds?: string[];
  stances?: Record<string, string>;
}): SpotlightCastMember[] {
  const present = (Array.isArray(params.presentCharacterIds) ? params.presentCharacterIds : [])
    .map((id) => id.trim())
    .filter(Boolean);
  const presentSet = new Set(present);
  const pool: Character[] = [];
  const seen = new Set<string>();
  const push = (character: Character | undefined | null) => {
    if (!character || seen.has(character.id)) return;
    seen.add(character.id);
    pool.push(character);
  };
  push(params.lead);
  for (const member of params.cast) {
    // 在场列表非空时只保留真正在场的人；主角角色卡始终保留，避免场景里没人能接话
    if (presentSet.size > 0 && !presentSet.has(member.id)) continue;
    push(member);
  }

  const names: Record<string, string> = {};
  for (const member of pool) names[member.id] = member.name;
  const silentTurns = computeCastSilentTurns(params.messages, pool.map((c) => c.id), {
    castNames: names,
  });

  return pool.map((member) => ({
    id: member.id,
    name: member.name,
    silentTurns: silentTurns[member.id] ?? 0,
    ...(params.stances?.[member.id] ? { stance: params.stances[member.id] } : {}),
  }));
}

/** 分角接力时单条气泡的约束（由生成层拼进 system 消息） */
export interface RelaySpeechInstructionInput {
  speakerName: string;
  /** 连续多少轮没开口：达到聚光灯阈值时额外提醒 */
  silentTurns?: number;
  /** 世界账本里该角色此刻的立场 / 意图 */
  stance?: string;
  /** 开启 TRPG 规则：触发检定时停在待掷骰时刻 */
  trpgPreset?: TrpgRulePreset;
  /** 本轮后面还有几位角色要接话，用于避免把整场戏讲完 */
  remainingSpeakers?: number;
}

/**
 * 组装「分角接力」单角色指令：只扮演该角色一人，2~4 句短气泡，
 * 禁止替玩家或其他 NPC 代言；沉默过久 / 有立场 / 触发检定时追加对应提醒。
 */
export function buildRelaySpeechInstruction(input: RelaySpeechInstructionInput): string {
  const name = input.speakerName.trim() || '本角角色';
  const silentTurns = Number.isFinite(input.silentTurns) ? Math.floor(input.silentTurns ?? 0) : 0;
  const lines: string[] = [
    `【分角接力 · 本条回复只扮演「${name}」一人】`,
    `1. 只写「${name}」自己的台词、动作与视角内的观察，控制在 2~4 句，保持该角色的人设与说话风格。`,
    '2. 严禁替玩家做决定、代写玩家的台词、行动或内心活动。',
    '3. 严禁替其他在场 NPC 发言，也不要代写他们的反应、表情或心理；没轮到的角色只保持沉默。',
    `4. 不要用「${name}：」这类姓名前缀开头，不要写旁白总结，也不要复述上一轮已经说过的内容。`,
  ];
  if (silentTurns >= SPOTLIGHT_SILENT_THRESHOLD) {
    lines.push(
      `5. 【聚光灯】「${name}」已连续 ${silentTurns} 轮没有真正参与，这次先给一个能推动关系或局势的真实回应，不要再把话头让给别人。`
    );
  }
  const stance = input.stance?.trim();
  if (stance) {
    lines.push(`【此刻的立场/意图】${stance}（自然的顺着它演，不要把这句话直接念出来）`);
  }
  const remaining = Math.floor(Number(input.remainingSpeakers));
  if (Number.isFinite(remaining) && remaining > 0) {
    lines.push(`【接力提示】本轮后面还有 ${remaining} 位角色要接话，不要一次把整场戏讲完。`);
  }
  if (input.trpgPreset && input.trpgPreset !== 'none') {
    lines.push(
      '【规则驱动】若本轮触发检定，停在需要掷骰的时刻：按规则输出【检定：技能或属性|DC数字】或【检定：技能|技能数字】，等待玩家投骰，不要替玩家结算结果。'
    );
  }
  return lines.join('\n');
}
