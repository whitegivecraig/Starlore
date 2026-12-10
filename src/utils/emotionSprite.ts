import type { Character } from '../types/index.ts';

export type EmotionTag = 'neutral' | 'happy' | 'sad' | 'angry' | 'shy' | 'surprised';

const EMOTION_PATTERNS: Array<{ emotion: EmotionTag; re: RegExp }> = [
  { emotion: 'angry', re: /怒|生气|冷笑|咬牙|瞪|烦躁|愤怒|呵斥|拍桌|杀气|冷哼/ },
  { emotion: 'sad', re: /哭|泪|难过|悲伤|低落|叹气|委屈|哽咽|失落|心痛|眼眶/ },
  { emotion: 'shy', re: /脸红|害羞|羞涩|耳根|支吾|躲闪|别过脸|心跳|不好意思/ },
  { emotion: 'surprised', re: /惊讶|震惊|瞪大|不敢相信|愣住|吃惊|居然|竟然|什、什么/ },
  { emotion: 'happy', re: /笑|开心|高兴|愉悦|温柔|轻快|欢喜|弯起眼|嘴角上扬|欣喜/ },
];

export function detectEmotion(text: string): EmotionTag {
  if (!text) return 'neutral';
  for (const item of EMOTION_PATTERNS) {
    if (item.re.test(text)) return item.emotion;
  }
  return 'neutral';
}

export function resolveEmotionAvatar(character: Character, lastAssistantText?: string): string {
  if (!character.emotionAvatars || !lastAssistantText) return character.avatar;
  const emotion = detectEmotion(lastAssistantText);
  return character.emotionAvatars[emotion]?.trim() || character.avatar;
}
