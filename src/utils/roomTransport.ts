/**
 * 联机房间 · HTTP 传输层
 *
 * 三处「密文中转」（Cloudflare Worker / Python 自托管 / Vite dev lan sync）都已支持同一组语义：
 * - `PUT /sync/<key>`        覆盖写固定键（host 快照、成员上行槽位），并顺带续期；
 * - `GET /sync/<key>`        读取固定键，不存在返回 404；
 * - `GET /index?prefix=<p>`  列举以 p 开头的所有键（host 用它发现成员槽位）。
 *
 * 本层只搬运「已封装的密文字符串」，加解密由 relayHost / roomPeerClient 负责，
 * 传输层可注入 fetch 便于单测。
 */

import { readRelayJson } from './relayJson.ts';

export interface RoomTransportOptions {
  /** 中转根地址：Worker / Python 填域名；局域网 dev 填 `http://<host>:<port>/__lan_sync` */
  baseUrl: string;
  /** 注入自定义 fetch（测试用），默认全局 fetch */
  fetchImpl?: typeof fetch;
}

export interface RoomTransport {
  /** 覆盖写任意房间通道键（host 快照 / guest 上行槽位共用） */
  put(key: string, payload: string): Promise<void>;
  /** 读取通道键；不存在（或已过期）返回 null */
  get(key: string): Promise<string | null>;
  /** 列举以 prefix 开头的通道键（仅返回字符串键） */
  listKeys(prefix: string): Promise<string[]>;
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}

/** 按 HTTP 状态码翻译常见故障，避免用户只看到光秃秃的状态码 */
export function roomChannelErrorDetail(action: string, status: number): string {
  const reason =
    status === 405 || status === 501
      ? '该地址的服务器不支持写入（PUT）——通常是把剧场网页 / 静态托管误填成了同步中转。'
      : status === 404
        ? '该路径不存在——地址指向的服务没有实现房间通道接口。'
        : status === 502 || status === 503 || status === 504
          ? '中转服务上游异常，请确认服务端已启动且工作正常。'
          : '';
  return `${action}失败（HTTP ${status}）${reason}`;
}

export function createRoomTransport(options: RoomTransportOptions): RoomTransport {
  const base = options.baseUrl.trim();
  if (!base) {
    throw new Error('房间中转地址为空，请先在设置里填写同步中转地址');
  }
  const doFetch: typeof fetch = options.fetchImpl || fetch;

  const request = async (
    path: string,
    init?: RequestInit
  ): Promise<Response> => {
    const res = await doFetch(joinUrl(base, path), init);
    return res;
  };

  return {
    async put(key, payload) {
      const res = await request(`/sync/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload }),
      });
      if (!res.ok) {
        throw new Error(roomChannelErrorDetail('房间通道写入', res.status));
      }
      // 成功响应也必须是 JSON：SPA 回退页会以 200 + HTML 假装写成功
      await readRelayJson(res, '房间通道写入');
    },

    async get(key) {
      const res = await request(`/sync/${encodeURIComponent(key)}`);
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(roomChannelErrorDetail('房间通道读取', res.status));
      }
      const data = await readRelayJson<{ payload?: unknown }>(res, '房间通道读取');
      return typeof data.payload === 'string' ? data.payload : null;
    },

    async listKeys(prefix) {
      const res = await request(`/index?prefix=${encodeURIComponent(prefix)}`);
      if (!res.ok) {
        throw new Error(roomChannelErrorDetail('房间成员列举', res.status));
      }
      const data = await readRelayJson<{ ids?: unknown }>(res, '房间成员列举');
      return Array.isArray(data.ids)
        ? data.ids.filter((id): id is string => typeof id === 'string')
        : [];
    },
  };
}
