import type { PromptBlock } from '../utils/promptPreset.ts';

export type LlmProtocol = 'openai' | 'anthropic' | 'gemini';

export type SidecarTaskType =
  | 'innerThought'
  | 'summary'
  | 'cardRefine'
  | 'characterGen'
  | 'mediaDirector'
  | 'extensionGen'
  | 'worldEvolve'
  | 'spotlight'
  | 'replySuggest';

export interface SidecarConfig {
  enabled: boolean;
  /** 留空则沿用主接口协议 */
  protocol?: LlmProtocol;
  /** 留空则沿用主接口 Base URL */
  baseUrl?: string;
  /** 留空则沿用主接口 API Key */
  apiKey?: string;
  /** 旁路模型名（如 qwen2.5:7b / gpt-4o-mini / gemini-2.5-flash） */
  model?: string;
  /** 旁路调用失败时是否自动回退到主模型（默认 true） */
  fallbackToPrimary?: boolean;
  /** 按任务开关分流（默认全部开启） */
  tasks?: Partial<Record<SidecarTaskType, boolean>>;
}

export interface ApiConfig {
  /** 接口协议：默认 openai（兼容本地与绝大多数中转站），可选 anthropic / gemini 原生协议 */
  protocol?: LlmProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  /** top_p 核采样：截断低概率长尾，防止蹦出孤立的英文脏 token */
  topP?: number;
  /** min_p：相对最高概率的阈值，比 top_p 更适合压制量化模型的长尾（仅本地服务发送） */
  minP?: number;
  /** top_k：只从概率最高的 K 个 token 里采样（llama.cpp / LM Studio / vLLM 支持，Ollama 的 /v1 不认） */
  topK?: number;
  /** 重复惩罚：略大于 1 可减少退化循环，过高会伤害文风（仅本地服务发送；未填时按「抗复读」档位推导） */
  repetitionPenalty?: number;
  /** 抗复读强度：按后端映射成各自支持的字段（repeat_penalty / presence_penalty / dry_multiplier 等） */
  antiRepeat?: 'off' | 'mild' | 'strong';
  /** 重复惩罚的回看窗口（token 数）：太小只能压住词级重复，压不住整句复读 */
  repeatWindow?: number;
  /** 采样后端：auto 按 Base URL 猜；猜错（比如自建在非常规端口）可手动指定 */
  samplerBackend?: 'auto' | 'llamacpp' | 'lmstudio' | 'ollama' | 'vllm' | 'generic';
  maxTokens: number;
  /** 目标每次回复字数（0 或缺省表示不限；60~3000 时注入篇幅引导） */
  replyLengthChars?: number;
  contextWindow: number;
  /** 单次请求总提示词字符预算（默认 24000，防止长对话/多世界书撑爆余额与注意力；0 表示不限制） */
  maxPromptChars?: number;
  /** 首字等待上限（秒，默认 120，可设 0 表示不限）：集显跑本地模型时预填充常常超过一分钟 */
  firstTokenTimeoutSec?: number;
  /** 字间空闲上限（秒，默认 45，可设 0 表示不限）：已开始产出后，两次分片之间允许的最长间隔 */
  idleTimeoutSec?: number;
  /** 世界书总字数预算（含世界观总纲、普通命中条目与 @D 深度条目；默认 3600，0 表示不限制） */
  worldbookBudget?: number;
  /** 禁用思考型模型的 reasoning：按模型族/网关自动选方言（thinking.type=disabled / chat_template_kwargs / reasoning.effort / think=false / reasoning_effort=none / Gemini thinkingBudget=0），强制思考型号自动跳过 */
  disableThinking?: boolean;
  /** 重新生成时最多保留的候选回复数（默认 1 表示直接覆盖原回复；0 表示不限制） */
  maxSwipes?: number;
  /** 允许剧情随情节自动引入新人物，并自动登记成角色卡 */
  autoCast?: boolean;
  /** 导演 2.0：回复前先让当前角色思考 1–2 句私密内心独白，作为本次发言的隐藏动机 */
  innerThought?: boolean;
  /**
   * 世界账本自动演化（默认开启）：每轮回复后让模型/旁路小模型输出增量补丁，
   * 自动更新地点、时间、天气、在场人物与关键物品；设为 false 可关闭。
   */
  autoWorldState?: boolean;
  /** 空闲一段时间后 / 剧情累积足够长时，自动根据新对话微调角色卡 */
  autoRefineCards?: boolean;
  /** 多久没有操作就算「空闲」，单位分钟（默认 2） */
  autoRefineIdleMinutes?: number;
  /** 距上次优化累积多少条新消息就主动优化，单位条（默认 16） */
  autoRefineMessageThreshold?: number;
  /** 剧情攒够一定对话后自动生成长期摘要（默认开启） */
  autoSummary?: boolean;
  /** 距上次总结累积多少条新消息就自动总结（默认 30） */
  autoSummaryMessages?: number;
  autoFactGuard?: boolean;
  /** 单份长期摘要的字数上限（默认 3000，可调 1200~6000）：调大记得更细，但每次生成都会多带 Token */
  summaryCharLimit?: number;
  /** 自定义余额查询接口（留空则按厂商自动识别） */
  balanceUrl?: string;
  /** 多端同步中转服务地址（Cloudflare Worker 等，留空使用离线压缩码或提示配置） */
  syncRelayUrl?: string;
  /** 可选 CORS 跨域代理地址（如 /__llm_proxy 或 Cloudflare Worker / sync-relay 的 /llm-proxy），仅对非本地接口生效 */
  proxyUrl?: string;
  /** 自托管 CORS 代理访问令牌，仅通过 X-Proxy-Token 请求头发送，不进入 URL */
  proxyToken?: string;
  /** 提示词预设编排器：自定义各提示词块的顺序、开关与额外注入块 */
  promptPreset?: PromptBlock[];
  /** 是否启用纯前端 RAG 历史记忆检索（从超出上下文窗口的旧消息中捞回相关片段） */
  enableRag?: boolean;
  /** RAG 检索条数（默认 3） */
  ragTopK?: number;
  /** 可选向量 Embedding 接口地址（留空则沿用主接口地址，例如 http://127.0.0.1:11434/v1） */
  embeddingBaseUrl?: string;
  /** 可选 Embedding API Key（留空则复用主接口 apiKey） */
  embeddingApiKey?: string;
  /** 可选 Embedding 模型名（如 bge-m3 / nomic-embed-text；留空仅用本地 FTS5/BM25） */
  embeddingModel?: string;
  /** 旁路小模型（Sidecar Model）分流配置：把摘要/精修/建卡/导演等辅助任务交给低成本或本地小模型 */
  sidecar?: SidecarConfig;
  /** [实验性] 启用精确 Token 预算与世界书优先级竞价截断（替代默认字符数预算） */
  experimentalTokenBudget?: boolean;
  /** [实验性] 单次请求输入 Token 上限（仅开启 experimentalTokenBudget 时生效，默认 8192，0 表示不限） */
  maxPromptTokens?: number;
  /** [实验性] 世界书 Token 预算（仅开启 experimentalTokenBudget 时生效，默认 1800，0 表示不限制） */
  worldbookTokenBudget?: number;
  systemDirective: string;
  /**
   * 已保存的接口配置档：可同时保留多个 DeepSeek / OpenAI 兼容接口（不同 Key、不同中转），
   * 顶层字段始终是当前生效档位的镜像，运行时代码无需改动。
   */
  profiles?: ApiProfile[];
  /** 当前生效的配置档 ID；为空时按第一档处理 */
  activeProfileId?: string;
}

/** 单个接口配置档的字段（不含 profiles / activeProfileId，避免自嵌套） */
export type ApiConnection = Omit<ApiConfig, 'profiles' | 'activeProfileId'>;

/** 一个可命名的接口配置档，密钥同样只保存在本机 */
export interface ApiProfile {
  id: string;
  name: string;
  config: ApiConnection;
  createdAt?: number;
  updatedAt?: number;
}

/** 生图接口配置（OpenAI 兼容的 /images/generations） */
export interface ImageGenConfig {
  /** 留空则复用文本模型的 Base URL */
  baseUrl: string;
  /** 留空则复用文本模型的 API Key */
  apiKey: string;
  model: string;
  /** 默认出图尺寸，如 1024x1024；部分模型会忽略 */
  size: string;
  /** 统一画风前缀，会拼在每次生图提示词最前面 */
  stylePrompt: string;
  /** 入库前把图片压到最长边不超过这个像素，控制本地存储占用 */
  maxEdge?: number;
  /** 配图时让文本模型先读角色卡与剧情做分镜，而不是简单拼接字段 */
  autoPrompt: boolean;
}

/** 语音配置：朗读（TTS）+ 语音输入（STT） */
export interface VoiceConfig {
  /** browser：浏览器内置语音，零配置可用；openai：OpenAI 兼容的 /audio/speech */
  ttsProvider: 'browser' | 'openai';
  ttsBaseUrl: string;
  ttsApiKey: string;
  ttsModel: string;
  /** 默认音色：接口音色名，或系统语音名称；留空自动挑中文音色 */
  ttsVoice: string;
  /** 语速，0.5 ~ 2 */
  ttsSpeed: number;
  /** 新回复生成完自动朗读 */
  autoRead: boolean;
  /** 朗读前按角色卡推断音色、语速与演绎提示（角色卡里手填的音色优先） */
  autoFromCard: boolean;
  sttBaseUrl: string;
  sttApiKey: string;
  sttModel: string;
}

export interface MediaConfig {
  image: ImageGenConfig;
  voice: VoiceConfig;
}

export interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}
