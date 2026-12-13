import type { ApiConfig, Character, MediaConfig, UserPersona, Worldbook } from '../types/index.ts';
import {
  TIDE_CHARACTERS,
  TIDE_PLAYER_PERSONA,
  TIDE_WORLDBOOK,
} from './tideBelow/index.ts';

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
  // 抗复读默认「温和」：老版本只发 repetition_penalty 这个字段名，llama.cpp 系一律忽略，
  // 等于从来没生效过。现在按后端分派，默认值才真正起作用。
  antiRepeat: 'mild',
  samplerBackend: 'auto',
  maxTokens: 1536,
  contextWindow: 20,
  // 本地模型（尤其集显）预填充可能远超 45 秒，首字默认放宽到 2 分钟；卡死由用户自己收紧或不限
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
  // 部署时用 VITE_SYNC_RELAY 注入中转地址；本地开发留空，弹窗里手填即可
  syncRelayUrl: import.meta.env?.VITE_SYNC_RELAY || '',
  proxyToken: '',
};

/**
 * 生图与语音的默认配置：
 * - 生图接口留空 → 直接复用文本模型的 Base URL / Key（多数中转站同一个 Key 都能出图）
 * - 朗读默认走浏览器内置语音，不填任何 Key 也能听；换成 OpenAI 兼容接口只是为了更好听
 */
export const DEFAULT_MEDIA_CONFIG: MediaConfig = {
  image: {
    baseUrl: '',
    apiKey: '',
    model: '',
    size: '1024x1024',
    stylePrompt:
      '日系动画电影质感，柔和体积光，细腻的赛璐璐上色，画面干净通透，构图有故事感，不出现任何文字与水印',
    maxEdge: 768,
    // 默认让文本模型先读角色卡与剧情做分镜，比拼接字段更像「懂这个故事的人拍的」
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

/**
 * 内置预设只保留《潮汐之下》一套完整跑团世界观：
 * 一本世界书 + 导演卡与 7 位关键 NPC + 玩家「新觉醒引潮者」面具。
 * 新装设备打开应用即拥有完整开团环境；老存档已有的旧内置内容不受影响，
 * 仍由 stateNormalizer 按 id 去重合并。
 */
export const PRESET_WORLDBOOKS: Worldbook[] = [TIDE_WORLDBOOK];

export const PRESET_PERSONAS: UserPersona[] = [TIDE_PLAYER_PERSONA];

/** 默认开局角色为「潮汐之下 · 导演」，随后是七位关键 NPC */
export const PRESET_CHARACTERS: Character[] = [...TIDE_CHARACTERS];
