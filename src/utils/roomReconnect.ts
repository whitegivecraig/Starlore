/**
 * 联机房间断线重连退避与离线指令幂等队列（v0.7.0 M3）。
 * 纯逻辑、零网络/React 依赖，供 roomTransport / roomPeerClient 共用。
 */

export interface ReconnectPolicy {
  /** 首次重连延迟（ms） */
  baseDelayMs: number;
  /** 最大重连延迟（ms） */
  maxDelayMs: number;
  /** 指数底数 */
  factor: number;
  /** 最大重试次数（0 = 不限） */
  maxAttempts: number;
}

export const DEFAULT_RECONNECT_POLICY: ReconnectPolicy = {
  baseDelayMs: 800,
  maxDelayMs: 15_000,
  factor: 1.8,
  maxAttempts: 12,
};

/** 计算第 attempt 次（从 0 开始）断线重连延迟；超最大次数返回 null */
export function nextReconnectDelayMs(
  attempt: number,
  policy: Partial<ReconnectPolicy> = {},
  jitterRatio = 0
): number | null {
  const p = { ...DEFAULT_RECONNECT_POLICY, ...policy };
  const idx = Math.max(0, Math.floor(attempt));
  if (p.maxAttempts > 0 && idx >= p.maxAttempts) return null;
  const raw = Math.min(p.maxDelayMs, p.baseDelayMs * Math.pow(p.factor, idx));
  const clampedJitter = Math.max(-0.25, Math.min(0.25, jitterRatio));
  return Math.max(0, Math.round(raw * (1 + clampedJitter)));
}

export interface QueuedOutboundCommand<T = unknown> {
  id: string;
  seq: number;
  payload: T;
  queuedAt: number;
}

/** 轻量幂等离线指令队列：断线期间按 id 去重排队，重连后按 seq 顺序补发 */
export class OutboundCommandQueue<T = unknown> {
  private items: QueuedOutboundCommand<T>[] = [];
  private seen = new Set<string>();
  private nextSeq = 1;
  private maxItems: number;

  constructor(maxItems = 100) {
    this.maxItems = Math.max(1, maxItems);
  }

  get size(): number {
    return this.items.length;
  }

  enqueue(id: string, payload: T, now = Date.now()): boolean {
    if (!id || this.seen.has(id)) return false;
    if (this.items.length >= this.maxItems) {
      const dropped = this.items.shift();
      if (dropped) this.seen.delete(dropped.id);
    }
    this.seen.add(id);
    this.items.push({ id, seq: this.nextSeq++, payload, queuedAt: now });
    return true;
  }

  /** 按入队顺序一次性取出待补发指令（保留 seen 用于后续幂等防重） */
  drain(): QueuedOutboundCommand<T>[] {
    const out = this.items;
    this.items = [];
    return out;
  }

  /** 确认某个 id 已成功送达后释放防重记录 */
  ack(id: string): void {
    this.seen.delete(id);
  }

  clear(): void {
    this.items = [];
    this.seen.clear();
  }
}
