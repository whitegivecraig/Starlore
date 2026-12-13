/**
 * 工作台相关的跨层事件名。
 *
 * 单独成文件是为了让 ChatView 只为了一个事件名就拽进整个 agentWorkbench 模块——
 * 那 900 多行会直接进首屏主包，与分包瘦身的目标相悖。
 */

/** 回车键行为变更：写 localStorage 的一方广播，读的一方同步 */
export const ENTER_KEY_SYNC_EVENT = 'starlore:enter-key-mode';

/**
 * 视图开关（故事图 / 剧场）由 ChatView 持有，工作台在 App 层，
 * 两者之间用一个事件通信，避免把视图状态一路往上抬。
 */
export const TOGGLE_VIEW_EVENT = 'starlore:toggle-view';

/** 一轮 AI 回复完成（流式结束并落库后）的广播载荷 */
export interface TurnEndDetail {
  sessionId: string;
  messageId: string;
  speakerName?: string;
  /** 角色发言时为角色 id：房间动态流据此给同角色稳定着色 */
  speakerId?: string;
  content: string;
}

/**
 * 一轮回复完成：生成逻辑广播，沙盒卡片桥接层据此触发 window.Starlore.onTurnEnd。
 * 用事件而不是从 store 推断消息变化，是因为「流式中的半截正文」与「已结束的一轮」很难可靠区分。
 */
export const TURN_END_EVENT = 'starlore:turn-end';

/** 联机房间：host 收到 guest 指令后广播，聊天页据此把指令填进输入框（不自动发送） */
export const ROOM_DIRECTIVE_EVENT = 'starlore:room-directive';

/**
 * 聊天记录检索请求：存档面板里点击「消息正文命中」的会话时广播查询词，
 * ChatView 接住后打开当前存档的查找栏并预填该词（存档面板本身不持有查找状态）。
 */
export const CHAT_FIND_REQUEST_EVENT = 'starlore:chat-find-request';

export interface RoomDirectiveDetail {
  text: string;
  authorName?: string;
  /** 角色名：merge 汇总时按 [角色名] 行动内容 格式化 */
  characterName?: string;
}
