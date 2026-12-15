/**
 * 房间协议基元层（纯逻辑、零 UI 依赖）
 *
 * 为什么要单独一层：自动同步（`autoSyncChannel`）只需要「邀请码生成/解析 + 密文封装」
 * 这几个基元，却曾经静态拉进整份 `roomProtocol.ts`（含快照演化、事件规范化、战争迷雾
 * 派发等只在房间面板里用到的逻辑），让主包白扛几十 KB。
 *
 * 现在：
 * - 本文件只放「密文封装 + 通道键命名」，邀请码与 base64url 编解码在更薄的 `roomCode.ts`；
 * - `roomProtocol.ts` 从这里 re-export 同名符号，既有 `from './roomProtocol.ts'` 的
 *   调用点（含测试）全部无需改动；
 * - 两侧共用同一份实现，不存在「两处定义漂移」。
 */

import { aeadOpen, aeadSeal } from './chacha.ts';
import { KEY_BYTES, base64UrlToBytes, bytesToBase64Url } from './roomCode.ts';

// 邀请码 / id / base64url 编解码在零加密依赖的 roomCode 层，这里原样转出。
export {
  ROOM_INVITATION_PREFIX,
  ROOM_ID_ALPHABET,
  KEY_BYTES,
  randomFromAlphabet,
  bytesToBase64Url,
  base64UrlToBytes,
  createRoomInvitation,
  parseRoomInvitation,
} from './roomCode.ts';

/** AEAD nonce 字节数 */
export const NONCE_BYTES = 12;
/** 加密方案字节：3 = 房间（与 syncBundle 的同步包方案字节并行，绝不互相解析） */
export const SCHEME_ROOM = 3;

/** host 快照键：`R<roomId>`（房间键以 R 开头，与普通同步码隔离） */
export function roomChannelKey(roomId: string): string {
  return `R${roomId}`;
}

async function compressBytes(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') return raw;
  const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function decompressBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') return compressed;
  const stream = new Blob([compressed as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 封装：明文 JSON →（可选 gzip）→ AEAD → [方案字节][nonce][密文||tag] → base64url */
export async function sealRoomPayload(value: unknown, keyStr: string): Promise<string> {
  const rawKey = base64UrlToBytes(keyStr);
  if (rawKey.length !== KEY_BYTES) {
    throw new Error('邀请码里的密钥长度不对，可能复制时截断了');
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(value));
  const hasCompression = typeof CompressionStream !== 'undefined';
  const compressed = hasCompression ? await compressBytes(jsonBytes) : jsonBytes;
  const plainWithFlag = new Uint8Array(1 + compressed.length);
  plainWithFlag[0] = hasCompression ? 1 : 0;
  plainWithFlag.set(compressed, 1);

  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = aeadSeal(rawKey, nonce, plainWithFlag);

  const packed = new Uint8Array(1 + NONCE_BYTES + sealed.length);
  packed[0] = SCHEME_ROOM;
  packed.set(nonce, 1);
  packed.set(sealed, 1 + NONCE_BYTES);

  return bytesToBase64Url(packed);
}

/** 解密并返回原始 JSON 对象（不做结构校验，调用方各自 normalize） */
export async function unpackRoomPayload(payload: string, keyStr: string): Promise<unknown> {
  const packed = base64UrlToBytes(payload);
  if (packed.length < 1 + NONCE_BYTES + 16) {
    throw new Error('房间数据包损坏或格式不正确');
  }
  if (packed[0] !== SCHEME_ROOM) {
    throw new Error('房间数据包使用了不支持的加密方案，请升级到最新版本');
  }
  const nonce = packed.subarray(1, 1 + NONCE_BYTES);
  const sealed = packed.subarray(1 + NONCE_BYTES);
  const rawKey = base64UrlToBytes(keyStr);
  if (rawKey.length !== KEY_BYTES) {
    throw new Error('邀请码里的密钥长度不对，可能复制时截断了');
  }
  const plainWithFlag = aeadOpen(rawKey, nonce, sealed);
  if (!plainWithFlag) {
    throw new Error('解密失败：邀请码与房间数据不匹配（密钥被截断或内容被改动）');
  }
  const flag = plainWithFlag[0];
  const body = plainWithFlag.subarray(1);
  const jsonBytes = flag === 1 ? await decompressBytes(body) : body;
  return JSON.parse(new TextDecoder().decode(jsonBytes)) as unknown;
}