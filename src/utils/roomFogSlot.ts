/**
 * 联机房间 · 私密投递槽位写入器
 *
 * 负责把各成员的 `#f/<peerId>` 加密块封版 PUT 到中转：
 * - 批次在串行链内执行时才读取，避免 tick 捕获的旧空批次覆盖 pushTurnEnd 刚写入的事件；
 * - 清空（踢人 / 超时）排到链尾，确保晚于在途旧批次落地。
 */

import {
  deriveMemberKeyStr,
  roomFogKey,
  sealRoomPayload,
  type RoomFogPayload,
  type RoomTurnEndEvent,
} from './roomProtocol.ts';
import type { RoomTransport } from './roomTransport.ts';

export class RoomFogSlotWriter {
  private chain: Promise<void> = Promise.resolve();
  private readonly roomId: string;
  private readonly hostKeyStr: string;
  private readonly transport: RoomTransport;
  private readonly onError?: (e: Error) => void;

  constructor(
    roomId: string,
    hostKeyStr: string,
    transport: RoomTransport,
    onError?: (e: Error) => void
  ) {
    this.roomId = roomId;
    this.hostKeyStr = hostKeyStr;
    this.transport = transport;
    this.onError = onError;
  }

  /**
   * 排队一轮批次写入：执行时才读取最新 batches / secrets。
   * 没有批次的成员写空块，避免残留上一段剧情。
   */
  async flush(
    batches: Map<string, RoomTurnEndEvent[]>,
    secrets: Map<string, string>
  ): Promise<void> {
    this.chain = this.chain
      .then(async () => {
        const writes: Promise<void>[] = [];
        for (const [peerId, events] of batches) {
          const secret = secrets.get(peerId);
          if (secret) writes.push(this.write(peerId, secret, events));
        }
        for (const [peerId, secret] of secrets) {
          if (!batches.has(peerId)) writes.push(this.write(peerId, secret, []));
        }
        await Promise.all(writes);
      })
      .catch((e: unknown) => {
        // 单轮失败不毒化串行链，房间保持存活等下一轮重试
        this.onError?.(e instanceof Error ? e : new Error(String(e)));
      });
    return this.chain;
  }

  /** 清空某成员的槽位（排到链尾，晚于在途旧批次落地） */
  async clear(peerId: string, memberSecret: string): Promise<void> {
    this.chain = this.chain.then(() => this.write(peerId, memberSecret, []));
    return this.chain;
  }

  private async write(
    peerId: string,
    memberSecret: string,
    events: RoomTurnEndEvent[]
  ): Promise<void> {
    try {
      const keyStr = await deriveMemberKeyStr(this.hostKeyStr, memberSecret);
      const payload: RoomFogPayload = {
        format: 'starlore-room-fog',
        roomId: this.roomId,
        events,
      };
      await this.transport.put(roomFogKey(this.roomId, peerId), await sealRoomPayload(payload, keyStr));
    } catch (e) {
      this.onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  }
}
