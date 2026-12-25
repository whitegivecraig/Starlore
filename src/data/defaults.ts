import type { ApiConfig, Character, MediaConfig, UserPersona } from '../types/index.ts';

export const DEFAULT_SYSTEM_DIRECTIVE = `你正在进行一场沉浸式的文字角色扮演（Roleplay）。
请严格遵守以下准则：
1. 始终保持在 {{char}} 的角色视角内，使用符合其性格、背景与说话风格的语气进行回应。
2. 描写时注重环境氛围、神态动作与对话节奏，动作与心理描写可用星号或括号自然穿插，对话用引号标出。
3. 尊重 {{user}} 的行动与选择，不要替 {{user}} 做决定或强行描述 {{user}} 的台词。
4. 保持内容健康合规，聚焦于剧情推进、情感共鸣、悬疑探索或日常互动。
5. 全程使用中文叙述与对话。不要把英文单词、字母碎片或未翻译的外文混进中文句子（例如不要写「Tell 出来」这类中英夹杂）；确需使用外来词或专有名词时，让它自然融入中文表达。`;

export const DEFAULT_API_CONFIG: ApiConfig = {
  baseUrl: 'http://127.0.0.1:1234/v1',
  apiKey: '',
  model: '',
  temperature: 0.75,
  topP: 0.9,
  minP: 0.05,
  repetitionPenalty: 1.05,
  antiRepeat: 'mild',
  samplerBackend: 'auto',
  maxTokens: 1536,
  contextWindow: 20,
  firstTokenTimeoutSec: 120,
  idleTimeoutSec: 45,
  disableThinking: true,
  autoCast: true,
  autoRefineCards: false,
  autoRefineIdleMinutes: 2,
  autoRefineMessageThreshold: 16,
  autoSummary: false,
  autoSummaryMessages: 30,
  summaryCharLimit: 3000,
  systemDirective: DEFAULT_SYSTEM_DIRECTIVE,
  syncRelayUrl: import.meta.env?.VITE_SYNC_RELAY || '',
  proxyToken: '',
};

export const DEFAULT_MEDIA_CONFIG: MediaConfig = {
  image: {
    baseUrl: '',
    apiKey: '',
    model: '',
    size: '1024x1024',
    stylePrompt:
      '日系动画电影质感，柔和体积光，细腻的赛璐璐上色，画面干净通透，构图有故事感，不出现任何文字与水印',
    maxEdge: 768,
    autoPrompt: true,
  },
  voice: {
    ttsProvider: 'browser',
    ttsBaseUrl: '',
    ttsApiKey: '',
    ttsModel: 'tts-1',
    ttsVoice: '',
    ttsSpeed: 1,
    autoRead: false,
    autoFromCard: true,
    sttBaseUrl: '',
    sttApiKey: '',
    sttModel: 'whisper-1',
  },
};

/** 轻量首屏占位角色（仅在异步加载《潮汐之下》演示包完成前或全空存档兜底使用） */
export const FALLBACK_CHARACTER: Character = {
  id: 'char-tide-director',
  name: '星语向导',
  avatar: '✦',
  tagline: '正在准备开场剧情…',
  personality: '温和、克制',
  scenario: '',
  speakingStyle: '自然简洁',
  firstMessage: '*灯火亮起，星语剧场正在为你展开序幕。*',
  exampleDialogue: '',
  createdAt: 0,
};

/** 轻量首屏占位面具 */
export const FALLBACK_PERSONA: UserPersona = {
  id: 'persona-tide-awakened',
  name: '旅人',
  avatar: '旅',
  description: '',
};
