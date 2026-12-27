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
