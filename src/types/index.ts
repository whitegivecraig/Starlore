import type { PromptBlock } from '../utils/promptPreset.ts';
import type { SessionFact, SummaryKind } from './memory.ts';
export type { SessionFact, SessionFactKind, SessionFactOrigin, SessionFactStatus, SummaryKind } from './memory.ts';

/** 由角色卡推断出的声音画像：决定「用什么音色、多快、什么情绪」 */
export interface VoiceProfile {
  /** 演绎提示：给配音演员（或支持 instructions 的 TTS）的指导，人也能看懂 */
  direction: string;
  /** 接口音色名（alloy / nova / onyx…） */
  voice: string;
  /** 基线语速，0.7 ~ 1.5 */
  speed: number;
  gender: 'male' | 'female' | 'neutral';
  age: 'child' | 'teen' | 'young' | 'middle' | 'old';
  /** llm：文本模型读过角色卡后判断；rule：模型不可用时的关键词兜底 */
  source: 'llm' | 'rule';
  /** 生成时角色卡的指纹，卡片改了自动失效重算 */
  key: string;
  createdAt: number;
}

export interface Character {
  id: string;
  name: string;
  avatar: string;
  tagline: string;
  personality: string;
  scenario: string;
  speakingStyle: string;
  /** 人际关系与态度印象（可由角色卡自动优化随剧情演进，也可手动编辑） */
  relationships?: string;
  /** 开局初始好感度（0–100，不填则根据人际关系/人设自动推断） */
  initialAffection?: number;
  /** 开局初始心情（不填则根据初始好感度/关系自动推断） */
  initialMood?: string;
  firstMessage: string;
  exampleDialogue: string;
  /** 外貌 / 服装 / 气质，供「生图」组装提示词；不填时退回 tagline + personality */
  appearance?: string;
  /** 朗读音色：OpenAI 兼容接口的 voice 名（alloy/nova…）或系统语音名称；留空用全局音色 */
  voice?: string;
  /** 由角色卡推断出的声音画像：音色、语速、演绎提示。角色卡改动后自动失效重算 */
  voiceProfile?: VoiceProfile;
  worldbookId?: string;
  createdAt: number;
  /** manual：用户手动创建；story：剧情里自动登场后被登记进来 */
  origin?: 'manual' | 'story';
  /** 首次登场的存档（origin 为 story 时有值） */
  sessionId?: string;
  /** 最近一次在剧情里露面的时间 */
  lastSeenAt?: number;
  /** 角色卡优化记录：用于判断「上次优化后又发生了多少新剧情」 */
  cardRefine?: CardRefineMeta;
  /** 角色卡自带的系统提示（SillyTavern 的 system_prompt），注入到系统消息里 */
  systemPrompt?: string;
  /** 作者注释：按指定深度插进对话历史，用来压文风 / 防出戏 */
  authorNote?: string;
  /** 备用开场白（来自 SillyTavern alternate_greetings） */
  alternateGreetings?: string[];
  /** 标签（来自 SillyTavern tags） */
  tags?: string[];
  /** 作者备注（来自 SillyTavern creator_notes） */
  creatorNotes?: string;
  /** 无损保留 SillyTavern 扩展字段，导出时原样写回 */
  tavernExtensions?: Record<string, unknown>;
  /** 情绪差分头像：根据回复情绪自动切换角色头像 */
  emotionAvatars?: Partial<Record<'neutral' | 'happy' | 'sad' | 'angry' | 'shy' | 'surprised', string>>;
  /** 角色专属背景音乐 URL（可选） */
  bgmUrl?: string;
  /** 舞台形象联动配置（情绪差分 / VRM 3D / Live2D，按需加载） */
  stageModel?: StageModelConfig;
  /** 异构多模型导演：为该角色绑定独立的接口配置档 id（缺省走全局当前档位） */
  apiProfileId?: string;
  /**
   * 导演 2.0：该角色发言前是否先生成私密内心独白。
   * 缺省跟随全局「内心独白」开关；true/false 为该角色强制开/关（长剧情里可只让关键角色动脑）。
   */
  innerThought?: boolean;
}

/** 本地导入的舞台模型资产（由 Rust 端按角色隔离落盘，经 Tauri asset 协议读取） */
export interface StageModelLocalRef {
  /** 模型种类，由导入时的格式探测决定 */
  kind: 'live2d' | 'vrm' | 'rig';
  /** 入口文件的绝对路径（*.model3.json / *.vrm / *.glb / *.gltf / *rig*.json） */
  entryPath: string;
  /** 用户导入时选择的原始文件名 / 目录名 */
  displayName: string;
  sizeBytes?: number;
  importedAt: number;
}

export interface StageModelConfig {
  type: 'none' | 'sprite' | 'vrm' | 'live2d' | 'rig';
  /** 远端模型地址（http/https/data），与 local 二选一 */
  modelUrl?: string;
  /** 本地导入的模型资产；存在时优先于 modelUrl */
  local?: StageModelLocalRef;
}

/** 一次角色卡优化（手动或自动）留下的水位线 */
export interface CardRefineMeta {
  /** 优化完成时间 */
  lastRefinedAt: number;
  /** 这次优化基于哪个存档 */
  sessionId?: string;
  /** 优化时该存档的消息总数 */
  messageCount: number;
  /** 优化时最后一条消息 id；分支/删消息后用它找水位更准 */
  lastMessageId?: string;
  /** 最近一次用户手动保存角色卡的时间（只用于界面说明） */
  manualEditAt?: number;
  /** 上次是谁发起的优化 */
  source?: 'manual' | 'auto-idle' | 'auto-story';
  /** 用户手写/手动保存时的字段快照：自动优化只受它保护，模型自己追加的内容不受保护 */
  manualBase?: Partial<Record<'tagline' | 'personality' | 'speakingStyle' | 'scenario' | 'appearance' | 'relationships', string>>;
}

export interface WorldbookEntry {
  id: string;
  title: string;
  keywords: string[];
  alwaysActive: boolean;
  content: string;
  enabled: boolean;
  /** 关键词按正则解释（SillyTavern 里写成 /pattern/flags 的条目） */
  useRegex?: boolean;
  /** 注入顺序：数字小的先注入（默认 100） */
  order?: number;
  /** 只看最近 N 条消息里有没有关键词；不填或 0 表示扫全部历史 */
  scanDepth?: number;
  /** 命中概率 0~100，默认 100；用来给随机事件留口子 */
  probability?: number;
  /** 命中后是否允许它的内容再去触发其他条目（最多递归两层） */
  recursive?: boolean;
  /** 次要关键词：配合 logicMode 做 AND / OR / NOT 组合判定 */
  secondaryKeywords?: string[];
  /** 主次关键词组合逻辑（有次要关键词时生效，默认 and_any） */
  logicMode?: 'and_any' | 'and_all' | 'not_any' | 'not_all';
  /** 粘滞回合：触发后持续生效的轮数（含触发当轮） */
  sticky?: number;
  /** 冷却回合：触发（或粘滞期）结束后，多少轮内不再触发 */
  cooldown?: number;
  /** 延迟回合：对话消息数达到多少条后才允许触发 */
  delay?: number;
  /** 注入位置：default 放进系统提示；at_depth 按 depth 插到对话历史中（@D） */
  position?: 'default' | 'at_depth';
  /** @D 插入深度：0 表示最新一条之后，4 表示倒数第 4 条前（默认 4） */
  depth?: number;
  /** @D 插入时的消息角色（默认 system） */
  role?: 'system' | 'user' | 'assistant';
  /** 结构化世界状态触发条件：全部满足时才允许触发（缺省走原逻辑） */
  worldConditions?: Array<{ key: string; op: 'eq' | 'neq' | 'includes'; value: string }>;
}

export interface Worldbook {
  id: string;
  name: string;
  description: string;
  globalLore: string;
  entries: WorldbookEntry[];
  /** 把本世界观下各存档的摘要互相注入提示词（默认关闭，需手动打开） */
  shareMemory?: boolean;
  /** 玩家手写的共享记忆：世界观级长期事实，所有绑定本书的存档都能看到 */
  chronicle?: string;
  /** 世界观专属背景音乐 URL（可选） */
  bgmUrl?: string;
}

/**
 * 一条「角色暂时离队、稍后会回来」的待办。
 * characterId 尽量填（能反查 cast 时由演化解析补上），characterName 永远保留，
 * 便于旧存档 / 未登记角色也能在提示词里显示人名。
 */
export interface PendingWorldTask {
  id: string;
  characterId?: string;
  characterName: string;
  task: string;
  dueHint?: string;
}

/**
 * 结构化世界状态：由模型随剧情增量维护，供上下文组装与「战争迷雾」信息隔离使用。
 * 全部字段可选，旧存档没有该结构时按空账本处理。
 */
export interface WorldLedger {
  /** 剧情内时间标签，如「黄昏」「第2天 14:30」 */
  timeLabel?: string;
  /** 天气 / 环境氛围 */
  weather?: string;
  /** 当前所在地点 */
  location?: string;
  /** 当前在场角色 id（含剧情自动登场的配角） */
  presentCharacterIds?: string[];
  /** 按角色 id 或 "player" 记录持有关键物品 */
  inventory?: Record<string, string[]>;
  /** 结构化世界标记：开关、计数、状态等 */
  flags?: Record<string, string | number | boolean>;
  /**
   * 各 NPC 的一行式当前立场 / 意图（角色 id → 15~30 字）。
   * 由世界账本演化顺带产出，零额外请求；多角色同场时用它提醒「这个人此刻想要什么」。
   */
  stances?: Record<string, string>;
  /** 用户拖拽排序后的标记展示顺序（缺失键排后，旧键丢弃） */
  flagOrder?: string[];
  /** 用户拖拽排序后的物品持有者分组顺序 */
  inventoryOrder?: string[];
  /** 离队待办：角色暂时离场、约定稍后带着进展归来（最多 6 条） */
  pendingTasks?: PendingWorldTask[];
}

/** 一段剧情的长期摘要：防止长对话丢设定、人设漂移 */
export interface SessionSummary {
  id: string;
  sessionId: string;
  /** 覆盖的消息下标区间（左闭右开），新消息从这里往后算 */
  fromIndex: number;
  toIndex: number;
  /** 生成时的消息总数，兼容旧数据 */
  messageCount: number;
  /** 摘要正文（模型输出，已清洗） */
  content: string;
  createdAt: number;
  source: 'auto' | 'manual';
  /** 关闭后不再注入其他存档，本存档自己仍可用 */
  shareable: boolean;
  kind?: SummaryKind; visibleToCharacterIds?: string[]; keywords?: string[];
}

export interface UserPersona {
  id: string;
  name: string;
  avatar: string;
  /** 用户自己输入的身份设定（AI 优化绝不改动此字段） */
  description: string;
  /** AI 随剧情/手动优化补充的额外档案（独立于用户输入） */
  aiNotes?: string;
  /** 最近一次 AI 优化状态记录 */
  refineMeta?: CardRefineMeta;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  /** directive：用户以旁白/导演口吻给出的剧情推进指令，不是任何角色的台词 */
  kind?: 'directive';
  content: string;
  /** 保留 {{user}} 等占位符的原始文本（开场白用），切换面具时据此重新渲染 */
  rawContent?: string;
  timestamp: number;
  personaId?: string;
  personaName?: string;
  swipes?: string[];
  swipeIndex?: number;
  /** 本条回复里首次登场的新人物名字（用于气泡下方显示「新登场」标记） */
  castNames?: string[];
  /** assistant 消息的发言人：不填则为主角角色，填了表示 AI 在扮演面具/剧情配角 */
  speakerId?: string;
  speakerName?: string;
  /** 这条消息的场景配图（压缩后的 data URL，或远端图片地址） */
  image?: MessageImage;
  /** MVU 变量快照：记录本条消息生成/处理后的存档变量状态，用于重生成/删消息/分支回滚 */
  variables?: Record<string, string | number>;
  /**
   * 战争迷雾：本条消息的知情角色 id 列表。
   * 缺省或空数组表示全场公开；非空表示只有列表中的角色知道这件事。
   */
  visibleToCharacterIds?: string[];
  /** 导演 2.0：角色发言前的私密内心独白（不注入其他角色上下文） */
  innerThought?: string;
  /** 离线演示模式下生成的占位回复 */
  isDemo?: boolean;
}

export interface MessageImage {
  /** data URL（默认，压缩后）或 http 图片地址 */
  url: string;
  /** 生成时用的提示词，便于复现或微调重绘 */
  prompt: string;
  size?: string;
  model?: string;
  createdAt: number;
}

/** 玩家给当前存档规定的阶段目标（按顺序推进，可手动勾选或由模型标记完成） */
export interface PlotGoal {
  id: string;
  text: string;
  done: boolean;
}

export type TrpgRulePreset = 'none' | 'dnd5e' | 'coc7' | 'custom';

/** 玩家规定的大致剧情走向与玩法：每个存档独立，随备份一起导出 */
export interface PlotPlan {
  /** 关闭后完全不注入提示词 */
  enabled: boolean;
  /** 大致剧情/故事前提：只定方向，不代替角色说具体台词 */
  premise: string;
  /** 玩法规则，一行一条（例如「每轮末尾给两个可选行动」） */
  rules: string;
  /** 阶段目标；按序号推进 */
  goals: PlotGoal[];
  /** 模型对大纲的遵循强度：loose 只作参考；balanced 顺势引导；strict 严格照大纲走 */
  strictness?: 'loose' | 'balanced' | 'strict';
  /** 内置 TRPG 规则驱动模式 */
  trpgPreset?: TrpgRulePreset;
}

export interface ChatSession {
  id: string;
  title: string;
  characterId: string;
  personaId: string;
  /** multi：多人同场（所有面具发言都进上下文）；solo：单线隔离（只有当前面具进上下文） */
  sceneMode?: 'multi' | 'solo';
  /**
   * 分角接力发言：multi 多人同场下按聚光灯调度逐角生成独立短气泡。
   * 缺省 / false = 旧习惯（一条长回复里所有 NPC 一起说话）。
   */
  relayMode?: boolean;
  worldbookId?: string;
  /** 剧情中自动登场的配角角色 id（按登场顺序），会一起进入上下文与「在场人物」 */
  castIds?: string[];
  /** 玩家规定的大致剧情与玩法（随存档保存、导入导出） */
  plot?: PlotPlan;
  /** 结构化世界状态（时间 / 天气 / 地点 / 在场角色 / 物品 / 标记） */
  worldState?: WorldLedger;
  /** 舞台视图模式：chat 气泡流（默认） / vn 视觉小说双模舞台 */
  stageMode?: 'chat' | 'vn';
  messages: ChatMessage[];
  /** 当前存档的 MVU 变量表（由最近一条带变量快照的消息同步） */
  variables?: Record<string, string | number>;
  /**
   * 跨存档时间线锚点：本存档在故事里的先后序号（仅为展示 / 防剧透隔离用）。
   * 早年的前传填负数或小数皆可，如 -20；主线可填年份序数如 2140。
   * 缺省表示「时间未定」，与任何其他存档都按平行线处理。
   */
  timelineOrder?: number;
  /** 时期标签：展示用，如「二十年前·旧港」；最多 30 字 */
  timelineEra?: string;
  /** 是否启用角色好感度与情绪追踪（默认开启） */
  trackAffection?: boolean;
  /** 分支血缘：父存档 ID */
  parentSessionId?: string;
  /** 分支血缘：分叉时的原始消息 ID */
  branchPointMessageId?: string;
  /** 分支血缘：分叉处消息的内容预览 */
  branchPointPreview?: string;
  /** 分支血缘：分叉时间戳 */
  branchCreatedAt?: number;
  memoryFacts?: SessionFact[];
  memoryWatermark?: number; // 幕志封存水位（仅封存推进）
  factScanCursor?: number; // 零费事实捕捉游标（仅 guard 去重）
  updatedAt: number;
}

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

export type ExtensionPermission =
  | 'vars:read'
  | 'vars:write'
  | 'session:read'
  | 'directive:send'
  /** 读取公开房间状态（成员数 / 在线 / 当前节拍），不含任何私密剧情 */
  | 'room:read';

export interface StarloreExtension {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  mount: 'side-panel';
  enabled: boolean;
  permissions: ExtensionPermission[];
  html: string;
  updatedAt: number;
}
