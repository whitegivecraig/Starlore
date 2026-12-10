import type { Character } from '../types/index.ts';

export type EmotionTag = 'neutral' | 'happy' | 'sad' | 'angry' | 'shy' | 'surprised';

const EMOTION_PATTERNS: Array<{ emotion: EmotionTag; re: RegExp }> = [
  { emotion: 'angry', re: /怒|生气|冷笑|咬牙|瞪|烦躁|愤怒|呵斥|拍桌|杀气|冷哼/ },
  { emotion: 'sad', re: /哭|泪|难过|悲伤|低落|叹气|委屈|哽咽|失落|心痛|眼眶/ },
  { emotion: 'shy', re: /脸红|害羞|羞涩|耳根|支吾|躲闪|别过脸|心跳|不好意思/ },
  { emotion: 'surprised', re: /惊讶|震惊|瞪大|不敢相信|愣住|吃惊|居然|竟然|什、什么/ },
  { emotion: 'happy', re: /笑|开心|高兴|愉悦|温柔|轻快|欢喜|弯起眼|嘴角上扬|欣喜/ },
];

const MOOD_PATTERNS: Array<{ emotion: EmotionTag; re: RegExp }> = [
  { emotion: 'angry', re: /怒|厌恶|讨厌|敌意|冷漠|烦躁|戒备|排斥|怨|恨/ },
  { emotion: 'sad', re: /哭|泪|难过|悲|哀|低落|委屈|失落|心痛|绝望/ },
  { emotion: 'shy', re: /羞|害羞|脸红|腼腆|局促|心动/ },
  { emotion: 'surprised', re: /惊|诧|愣|愕然/ },
  { emotion: 'happy', re: /笑|开心|高兴|愉悦|温柔|喜欢|欣喜|欢喜|心动|爱/ },
];

export function detectEmotion(text: string, moodHint?: string): EmotionTag {
  if (moodHint) {
    for (const item of MOOD_PATTERNS) {
      if (item.re.test(moodHint)) return item.emotion;
    }
  }
  if (!text) return 'neutral';
  for (const item of EMOTION_PATTERNS) {
    if (item.re.test(text)) return item.emotion;
  }
  return 'neutral';
}

export function resolveEmotionAvatar(
  character: Character,
  lastAssistantText?: string,
  moodHint?: string
): string {
  if (!character.emotionAvatars || (!lastAssistantText && !moodHint)) return character.avatar;
  const emotion = detectEmotion(lastAssistantText || '', moodHint);
  return character.emotionAvatars[emotion]?.trim() || character.avatar;
}
