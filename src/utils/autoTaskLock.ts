/**
 * 自动任务串行锁：角色卡优化和剧情总结都要占用模型，
 * 用同一个全局互斥锁保证同一时刻只跑一个自动任务，避免排队撞请求。
 */
let activeOwner: string | null = null;
let summaryDue = false;

/** 尝试占锁：已被占用就返回 false，调用方直接跳过本轮自动任务 */
export function tryAcquireAutoTask(key: string): boolean {
  if (activeOwner !== null) return false;
  activeOwner = key;
  return true;
}

export function releaseAutoTask(key: string): void {
  if (activeOwner === key) {
    activeOwner = null;
  }
}

/**
 * 剧情总结优先：总结到期时让角色卡优化让路。
 * 否则十来个角色轮流优化，会长期占着锁，总结一直抢不到。
 */
export function setSummaryDue(due: boolean): void {
  summaryDue = due;
}

export function isSummaryDue(): boolean {
  return summaryDue;
}
