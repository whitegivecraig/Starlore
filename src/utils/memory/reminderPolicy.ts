/**
 * 记忆引擎提醒弹窗的纯判定策略（v0.6.0 P6）
 *
 * 只回答「此刻该不该弹」，不碰任何状态；localStorage 的读写由调用方负责，
 * 便于单测覆盖全部边界。触发条件：非演示模式、两个记忆开关都没开、
 * 用户没点过「不再提醒」，且消息数达到上下文窗口留出 2 条余量的阈值
 * （至少 16 条）。
 */

/** 「暂不需要，不再提醒」的本地忽略标记 */
export const MEMORY_REMINDER_STORAGE_KEY = 'starlore.memoryReminderDismissed';

export interface MemoryReminderInput {
  /** 新手演示存档：不打扰 */
  demoMode: boolean;
  /** 完整记忆引擎（幕志 + 事实），开了就不需要再劝 */
  autoSummary?: boolean;
  /** 零费事实捕捉，开了同样说明用户已做过选择 */
  autoFactGuard?: boolean;
  /** 当前会话消息条数 */
  messageCount: number;
  /** 模型上下文窗口；缺省按 20 计 */
  contextWindow?: number;
  /** 已被忽略（本会话或历史 localStorage） */
  dismissed: boolean;
}

/** 该不该弹出「开启记忆引擎」提醒；全部为否定条件短路 */
export function shouldShowMemoryReminder(input: MemoryReminderInput): boolean {
  if (input.demoMode) return false;
  if (input.autoSummary === true || input.autoFactGuard === true) return false;
  if (input.dismissed) return false;
  const window = input.contextWindow || 20;
  const threshold = Math.max(16, window - 2);
  return Number.isFinite(input.messageCount) && input.messageCount >= threshold;
}
