/**
 * 房间邀请码 / id 的纯编解码（零加密依赖）
 *
 * 单独一层的理由：`syncUrl.ts` 要校验「用户粘进来的是不是一个合法房间码」，
 * 但它绝不该因此把 chacha 加密实现拉进主包。这里只做字母表取字与 base64url 编解码，
 * 邀请码的格式规则也只在这里定义一次：
 * - `roomShared.ts`（加密封装）从这里取基元；
 * - `roomProtocol.ts` 继续 re-export 邀请码函数，既有调用点不变。
 */

/** 邀请码前缀：RM-<roomId>.<keyStr>（与同步码 SL- 平行，互不混用） */
export const ROOM_INVITATION_PREFIX = 'RM-';
export const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** 主密钥字节数：32 字节（Chacha20-Poly1305 的对称密钥长度） */
export const KEY_BYTES = 32;

/** 从固定字母表随机取字符（去掉易混的 0/O/1/I），用于房间 id */
export function randomFromAlphabet(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ROOM_ID_ALPHABET[bytes[i] % ROOM_ID_ALPHABET.length];
  }
  return out;
}

/** base64url（无填充），用于密钥与密文的文本表示 */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function createRoomInvitation(): { roomId: string; keyStr: string; code: string } {
  const roomId = randomFromAlphabet(8);
  const keyBytes = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const keyStr = bytesToBase64Url(keyBytes);
  return { roomId, keyStr, code: `${ROOM_INVITATION_PREFIX}${roomId}.${keyStr}` };
}

/** 解析邀请码：RM-<roomId>.<keyStr>；非法输入一律返回 null */
export function parseRoomInvitation(raw: string): { roomId: string; keyStr: string } | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(ROOM_INVITATION_PREFIX)) return null;
  const body = trimmed.slice(ROOM_INVITATION_PREFIX.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= body.length - 1) return null;
  const roomId = body.slice(0, dotIdx);
  const keyStr = body.slice(dotIdx + 1);
  if (!/^[A-Z0-9]{4,32}$/.test(roomId)) return null;
  try {
    if (base64UrlToBytes(keyStr).length !== KEY_BYTES) return null;
  } catch {
    return null;
  }
  return { roomId, keyStr };
}