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
