import type { Character, ChatMessage } from '../../types/index.ts';

/**
 * 这条消息是哪个角色在说 —— 决定朗读用哪张角色卡。
 *
 * 从 ChatView 下沉的纯逻辑：有 speakerId 时优先在存档演员表里查，
 * 查不到（例如面具发言没有角色卡）就返回 null，由调用方落回全局默认声音。
 */
export function resolveMessageSpeaker(
  msg: ChatMessage,
  cast: Character[],
  fallbackCharacter: Character | null
): Character | null {
  if (msg.speakerId) {
    return cast.find((c) => c.id === msg.speakerId) ?? null;
  }
  return fallbackCharacter;
}
