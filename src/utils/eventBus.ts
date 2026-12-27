/**
 * 轻量强类型事件总线（零 DOM 依赖，可直接 node --test）。
 *
 * - on / once 返回 unsubscribe()；emit 遍历快照，监听器里增删订阅不影响本次派发；
 * - 单个监听器抛错被隔离并交给 onError，不影响其他监听器，也不会冒泡给 emit 调用方；
 * - 与旧的 window CustomEvent 的兼容桥接见 workbenchEvents.ts。
 */

import type { RoomDirectiveDetail, TurnEndDetail } from './workbenchEvents.ts';

/** 星述内部跨模块事件表：键为事件名，值为载荷类型 */
export type StarloreEvents = {
  'turn:end': TurnEndDetail;
  'session:changed': { sessionId: string };
  'message:appended': { sessionId: string; messageId: string };
  'vars:updated': { sessionId: string; variables?: Record<string, unknown> };
  'world:updated': { sessionId: string };
  'room:directive': RoomDirectiveDetail;
  'view:toggle': string;
  'find:request': string;
};

export type Unsubscribe = () => void;

export interface EventBus<E extends object> {
  on<K extends keyof E>(event: K, handler: (payload: E[K]) => void): Unsubscribe;
  once<K extends keyof E>(event: K, handler: (payload: E[K]) => void): Unsubscribe;
  emit<K extends keyof E>(event: K, payload: E[K]): void;
  /** 清空某个事件的全部监听器；不传则清空整个总线 */
  clear(event?: keyof E): void;
  listenerCount(event: keyof E): number;
}

export function createEventBus<E extends object>(
  onError: (error: unknown, event: keyof E) => void = (error, event) =>
    console.error(`[eventBus] listener for "${String(event)}" threw`, error)
): EventBus<E> {
  const listeners = new Map<keyof E, Set<(payload: never) => void>>();

  const on = <K extends keyof E>(event: K, handler: (payload: E[K]) => void): Unsubscribe => {
    let set = listeners.get(event);
    if (!set) listeners.set(event, (set = new Set()));
    // 包一层保证同一函数重复订阅也各自独立退订
    const entry = (payload: never) => handler(payload as E[K]);
    set.add(entry);
    return () => {
      set.delete(entry);
      if (set.size === 0 && listeners.get(event) === set) listeners.delete(event);
    };
  };
  return {
    on,
    once: (event, handler) => {
      const off = on(event, (payload) => { off(); handler(payload); });
      return off;
    },
    emit(event, payload) {
      for (const fn of [...(listeners.get(event) ?? [])]) {
        try { fn(payload as never); } catch (error) {
          try { onError(error, event); } catch { /* 隔离错误处理器异常 */ }
        }
      }
    },
    clear(event) { if (event === undefined) listeners.clear(); else listeners.delete(event); },
    listenerCount: (event) => listeners.get(event)?.size ?? 0,
  };
}

/** 应用级单例总线 */
export const eventBus: EventBus<StarloreEvents> = createEventBus<StarloreEvents>();
