/**
 * 自动任务串行锁：角色卡优化和剧情总结都要占用模型，
 * 用同一个全局互斥锁保证同一时刻只跑一个自动任务，避免排队撞请求。
 */
let activeOwner: string | null = null;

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

export function getActiveAutoTask(): string | null {
  return activeOwner;
}
