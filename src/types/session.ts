import type { SessionFact, SummaryKind } from './memory.ts';
import type { WorldLedger } from './world.ts';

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
  kind?: SummaryKind;
  visibleToCharacterIds?: string[];
  keywords?: string[];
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
