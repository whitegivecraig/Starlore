/**
 * ChaCha20-Poly1305（RFC 8439）纯 JS 实现。
 *
 * 为什么需要：`crypto.subtle` 只在安全上下文（https / localhost）里存在，
 * 而部分自托管个人站是用 `http://<host>/rp/` 访问的，此时 `crypto.subtle` 是
 * undefined，整条「加密同步码」链路会直接抛错。这里用纯 JS 兜底，
 * 让 http 下也能做端到端加密（`crypto.getRandomValues` 不受安全上下文限制）。
 *
 * Poly1305 用 BigInt 实现（性能足够，代码短、不易写错）；ChaCha20 用
 * Uint32 按位运算。已用 Node 的 `chacha20-poly1305` 做过交叉验证。
 */

const SIGMA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];

function rotl(v: number, c: number): number {
  return ((v << c) | (v >>> (32 - c))) >>> 0;
}

function quarterRound(x: Uint32Array, a: number, b: number, c: number, d: number): void {
  x[a] = (x[a] + x[b]) >>> 0;
  x[d] = rotl(x[d] ^ x[a], 16);
  x[c] = (x[c] + x[d]) >>> 0;
  x[b] = rotl(x[b] ^ x[c], 12);
  x[a] = (x[a] + x[b]) >>> 0;
  x[d] = rotl(x[d] ^ x[a], 8);
  x[c] = (x[c] + x[d]) >>> 0;
  x[b] = rotl(x[b] ^ x[c], 7);
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
  );
}

/** 生成 64 字节密钥流块，写入 out（调用方保证长度 >= 64） */
function chacha20Block(
  key: Uint32Array,
  counter: number,
  nonce: Uint32Array,
  out: Uint8Array,
  outOffset: number
): void {
  const state = new Uint32Array(16);
  state[0] = SIGMA[0];
  state[1] = SIGMA[1];
  state[2] = SIGMA[2];
  state[3] = SIGMA[3];
  state.set(key, 4);
  state[12] = counter >>> 0;
  state[13] = nonce[0];
  state[14] = nonce[1];
  state[15] = nonce[2];

  const x = new Uint32Array(state);
  for (let i = 0; i < 10; i++) {
    quarterRound(x, 0, 4, 8, 12);
    quarterRound(x, 1, 5, 9, 13);
    quarterRound(x, 2, 6, 10, 14);
    quarterRound(x, 3, 7, 11, 15);
    quarterRound(x, 0, 5, 10, 15);
    quarterRound(x, 1, 6, 11, 12);
    quarterRound(x, 2, 7, 8, 13);
    quarterRound(x, 3, 4, 9, 14);
  }

  for (let i = 0; i < 16; i++) {
    const v = (x[i] + state[i]) >>> 0;
    const o = outOffset + i * 4;
    out[o] = v & 0xff;
    out[o + 1] = (v >>> 8) & 0xff;
    out[o + 2] = (v >>> 16) & 0xff;
    out[o + 3] = (v >>> 24) & 0xff;
  }
}

/** 生成 32 字节 Poly1305 一次性密钥（counter = 0 的块前 32 字节） */
function polyKeyFrom(key: Uint32Array, nonce: Uint32Array): Uint8Array {
  const block = new Uint8Array(64);
  chacha20Block(key, 0, nonce, block, 0);
  return block.subarray(0, 32);
}

function chacha20Xor(
  key: Uint32Array,
  nonce: Uint32Array,
  data: Uint8Array,
  initialCounter: number
): Uint8Array {
  const out = new Uint8Array(data.length);
  const block = new Uint8Array(64);
  let counter = initialCounter;
  for (let offset = 0; offset < data.length; offset += 64) {
    chacha20Block(key, counter, nonce, block, 0);
    const end = Math.min(64, data.length - offset);
    for (let i = 0; i < end; i++) {
      out[offset + i] = data[offset + i] ^ block[i];
    }
    counter = (counter + 1) >>> 0;
  }
  return out;
}

const P1305 = (1n << 130n) - 5n;
const MASK128 = (1n << 128n) - 1n;
const CLAMP = 0x0ffffffc0ffffffc0ffffffc0fffffffn;

function leBytesToBigInt(bytes: Uint8Array): bigint {
  let acc = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) {
    acc = (acc << 8n) | BigInt(bytes[i]);
  }
  return acc;
}

function bigIntToLeBytes(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let v = value;
  for (let i = 0; i < length; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function poly1305(key: Uint8Array, msg: Uint8Array): Uint8Array {
  const r = leBytesToBigInt(key.subarray(0, 16)) & CLAMP;
  const s = leBytesToBigInt(key.subarray(16, 32));
  let acc = 0n;

  for (let offset = 0; offset < msg.length; offset += 16) {
    const chunk = msg.subarray(offset, Math.min(offset + 16, msg.length));
    const padded = new Uint8Array(17);
    padded.set(chunk, 0);
    padded[chunk.length] = 1;
    const n = leBytesToBigInt(padded);
    acc = ((acc + n) * r) % P1305;
  }

  return bigIntToLeBytes((acc + s) & MASK128, 16);
}

function padTo16(out: Uint8Array[], data: Uint8Array): void {
  out.push(data);
  const rem = data.length % 16;
  if (rem !== 0) out.push(new Uint8Array(16 - rem));
}

function concat(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function macData(aad: Uint8Array, cipherText: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  padTo16(chunks, aad);
  padTo16(chunks, cipherText);
  chunks.push(bigIntToLeBytes(BigInt(aad.length), 8));
  chunks.push(bigIntToLeBytes(BigInt(cipherText.length), 8));
  return concat(chunks);
}

function toWords(bytes: Uint8Array, count: number): Uint32Array {
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = readU32LE(bytes, i * 4);
  }
  return out;
}

/**
 * 加密：返回 ciphertext || tag（16 字节）。
 * key 必须 32 字节，nonce 必须 12 字节。
 */
export function aeadSeal(
  key: Uint8Array,
  nonce: Uint8Array,
  plainText: Uint8Array,
  aad: Uint8Array = new Uint8Array(0)
): Uint8Array {
  const keyWords = toWords(key, 8);
  const nonceWords = toWords(nonce, 3);
  const cipherText = chacha20Xor(keyWords, nonceWords, plainText, 1);
  const tag = poly1305(polyKeyFrom(keyWords, nonceWords), macData(aad, cipherText));
  return concat([cipherText, tag]);
}

/** 解密：入参为 ciphertext || tag，校验失败返回 null */
export function aeadOpen(
  key: Uint8Array,
  nonce: Uint8Array,
  sealed: Uint8Array,
  aad: Uint8Array = new Uint8Array(0)
): Uint8Array | null {
  if (sealed.length < 16) return null;
  const cipherText = sealed.subarray(0, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  const keyWords = toWords(key, 8);
  const nonceWords = toWords(nonce, 3);
  const expected = poly1305(polyKeyFrom(keyWords, nonceWords), macData(aad, cipherText));
  if (expected.length !== tag.length) return null;
  let diff = 0;
  for (let i = 0; i < tag.length; i++) diff |= expected[i] ^ tag[i];
  if (diff !== 0) return null;
  return chacha20Xor(keyWords, nonceWords, cipherText, 1);
}
