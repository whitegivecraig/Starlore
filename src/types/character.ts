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
