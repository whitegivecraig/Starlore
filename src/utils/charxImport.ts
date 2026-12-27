import { parseTavernCardJson, shrinkAvatar, type CardParseResult } from './cardImport.ts';

/**
 * 懒加载的 RisuAI .charx（ZIP 容器）薄解析器 —— 零第三方依赖。
 *
 * - 解析 Central Directory / Local File Header；
 * - 支持 stored (0) 与 deflate (8，基于原生 DecompressionStream('deflate-raw'))；
 * - 安全硬限：单文件解压 ≤ 8 MB，总解压 ≤ 32 MB（防 ZIP 炸弹，含流式实时截断）；
 * - 拒绝路径穿越（..、绝对路径、盘符、空字节）；
 * - 提取 card.json 与内嵌 assets/ 图片/音频为 data: URL，外链 URL 继续由 cardImport 拦截并警告。
 */

export const CHARX_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const CHARX_MAX_TOTAL_BYTES = 32 * 1024 * 1024;

const SIG_LFH = 0x04034b50;
const SIG_CDH = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const EOCD_MIN_BYTES = 22;
const EOCD_MAX_COMMENT = 65535;

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  opus: 'audio/opus',
  flac: 'audio/flac',
  webm: 'audio/webm',
};

export interface CharxParseResult extends CardParseResult {
  /** 从内嵌 assets/ 提取的图片与音频（相对路径 → data: URL） */
  mediaAssets: Record<string, string>;
  /** 原始 card.json（解析成功时返回） */
  rawCard?: Record<string, unknown>;
}

export function isZipBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  );
}

/** 规范化并校验 ZIP 条目路径：拒绝 ..、绝对路径、盘符与空字节 */
export function sanitizeZipEntryPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0')) return null;
  const slashNorm = rawPath.replace(/\\/g, '/');
  if (slashNorm.startsWith('/') || /^[a-zA-Z]:/.test(slashNorm)) return null;
  const parts: string[] = [];
  for (const seg of slashNorm.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return null;
    parts.push(seg);
  }
  return parts.length > 0 ? parts.join('/') : null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function mimeForPath(filePath: string): string | null {
  const dot = filePath.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = filePath.slice(dot + 1).toLowerCase();
  return MIME_BY_EXT[ext] ?? null;
}

function asUint8(input: ArrayBuffer | Uint8Array): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

function toView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  if (bytes.length < EOCD_MIN_BYTES) {
    throw new Error('压缩包损坏：文件过短，缺少 ZIP 目录结束记录');
  }
  const minOffset = Math.max(0, bytes.length - EOCD_MIN_BYTES - EOCD_MAX_COMMENT);
  for (let i = bytes.length - EOCD_MIN_BYTES; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === SIG_EOCD) return i;
  }
  throw new Error('压缩包损坏：找不到 ZIP Central Directory 结束标记');
}

async function inflateRawWithLimit(
  compressed: Uint8Array,
  maxFileBytes: number,
  maxRemainingTotal: number
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前运行环境不支持 DecompressionStream(deflate-raw)，无法解压 .charx');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  let writeError: Error | null = null;
  const writeTask = writer
    .write(compressed.slice())
    .then(() => writer.close())
    .catch((err) => {
      writeError = err instanceof Error ? err : new Error(String(err));
    });

  const chunks: Uint8Array[] = [];
  let fileBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      fileBytes += value.byteLength;
      if (fileBytes > maxFileBytes) {
        await reader.cancel().catch(() => {});
        await writer.abort().catch(() => {});
        await writeTask;
        throw new Error(`单文件解压超过上限（${Math.round(maxFileBytes / 1024 / 1024)} MB），已拒载`);
      }
      if (fileBytes > maxRemainingTotal) {
        await reader.cancel().catch(() => {});
        await writer.abort().catch(() => {});
        await writeTask;
        throw new Error('压缩包总解压体积超过 32 MB 上限，已拒载');
      }
      chunks.push(value);
    }
    await writeTask;
    if (writeError) throw writeError;
  } catch (err) {
    await reader.cancel().catch(() => {});
    await writer.abort().catch(() => {});
    await writeTask;
    throw err instanceof Error ? err : new Error('deflate 数据解压失败');
  }

  const out = new Uint8Array(fileBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** 读取并解压 .charx (ZIP) 中的所有普通文件，严格执行路径穿越与解压炸弹硬上限 */
export async function extractCharxFiles(input: ArrayBuffer | Uint8Array): Promise<Map<string, Uint8Array>> {
  const bytes = asUint8(input);
  const view = toView(bytes);
  const eocdOffset = findEocdOffset(bytes, view);

  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  if (diskNum !== 0 || cdDisk !== 0) {
    throw new Error('不支持分卷 ZIP 文件');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('不支持 ZIP64 格式');
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('压缩包损坏：Central Directory 越界');
  }

  const decoder = new TextDecoder('utf-8');
  const files = new Map<string, Uint8Array>();
  let cursor = cdOffset;
  let declaredTotal = 0;
  let actualTotal = 0;

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > eocdOffset) {
      throw new Error('压缩包损坏：Central Directory 条目不完整');
    }
    if (view.getUint32(cursor, true) !== SIG_CDH) {
      throw new Error('压缩包损坏：Central Directory 签名无效');
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const nextCursor = nameStart + nameLen + extraLen + commentLen;
    if (nextCursor > eocdOffset) {
      throw new Error('压缩包损坏：条目元数据越界');
    }

    const rawName = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    cursor = nextCursor;

    const safePath = sanitizeZipEntryPath(rawName);
    if (!safePath) {
      throw new Error(`拒绝包含非法或越界路径的条目：${rawName}`);
    }
    if (rawName.endsWith('/') || rawName.endsWith('\\')) continue;

    if ((flags & 1) !== 0) {
      throw new Error(`不支持加密条目：${safePath}`);
    }
    if (uncompressedSize > CHARX_MAX_FILE_BYTES) {
      throw new Error(`单文件声明解压体积超过 8 MB 上限：${safePath}`);
    }
    declaredTotal += uncompressedSize;
    if (declaredTotal > CHARX_MAX_TOTAL_BYTES) {
      throw new Error('压缩包声明总解压体积超过 32 MB 上限，已拒载');
    }
    if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== SIG_LFH) {
      throw new Error(`压缩包损坏：找不到 Local File Header（${safePath}）`);
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) {
      throw new Error(`压缩包损坏：条目数据越界（${safePath}）`);
    }

    const payload = bytes.subarray(dataStart, dataEnd);
    let content: Uint8Array;
    if (method === 0) {
      if (payload.byteLength > CHARX_MAX_FILE_BYTES) {
        throw new Error(`单文件超过 8 MB 上限：${safePath}`);
      }
      if (actualTotal + payload.byteLength > CHARX_MAX_TOTAL_BYTES) {
        throw new Error('压缩包总解压体积超过 32 MB 上限，已拒载');
      }
      content = payload.slice();
    } else if (method === 8) {
      content = await inflateRawWithLimit(
        payload,
        CHARX_MAX_FILE_BYTES,
        CHARX_MAX_TOTAL_BYTES - actualTotal
      );
    } else {
      throw new Error(`不支持的 ZIP 压缩方式（method=${method}）：${safePath}`);
    }

    actualTotal += content.byteLength;
    files.set(safePath, content);
  }

  return files;
}

function resolveEmbeddedUri(uri: string, mediaAssets: Record<string, string>): string | null {
  const trimmed = uri.trim();
  if (!trimmed || trimmed.startsWith('data:') || /^https?:\/\//i.test(trimmed)) return null;
  const stripped = trimmed
    .replace(/^embed+ed:\/\//i, '')
    .replace(/^\/+/, '');
  const safe = sanitizeZipEntryPath(stripped);
  if (!safe) return null;
  return mediaAssets[safe] ?? mediaAssets[safe.toLowerCase()] ?? null;
}

/** 解析 .charx 字节流为角色卡结果，提取内嵌 assets/ 图片/音频并继续拦截外链 URL */
export async function parseCharxBuffer(input: ArrayBuffer | Uint8Array): Promise<CharxParseResult> {
  let files: Map<string, Uint8Array>;
  try {
    files = await extractCharxFiles(input);
  } catch (err) {
    return {
      characters: [],
      warnings: [err instanceof Error ? err.message : '解析 .charx 压缩包失败'],
      mediaAssets: {},
    };
  }

  let cardBytes: Uint8Array | undefined;
  const mediaAssets: Record<string, string> = {};
  const mediaLookup: Record<string, string> = {};

  for (const [entryPath, content] of files.entries()) {
    const lower = entryPath.toLowerCase();
    if (lower === 'card.json') {
      cardBytes = content;
      continue;
    }
    if (lower.startsWith('assets/')) {
      const mime = mimeForPath(entryPath);
      if (!mime) continue;
      const dataUrl = `data:${mime};base64,${bytesToBase64(content)}`;
      mediaAssets[entryPath] = dataUrl;
      mediaLookup[entryPath] = dataUrl;
      mediaLookup[lower] = dataUrl;
    }
  }

  if (!cardBytes) {
    return {
      characters: [],
      warnings: ['该 .charx 文件缺少 card.json'],
      mediaAssets,
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(new TextDecoder('utf-8').decode(cardBytes).replace(/^\uFEFF/, ''));
  } catch {
    return {
      characters: [],
      warnings: ['.charx 内的 card.json 不是合法 JSON'],
      mediaAssets,
    };
  }

  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return {
      characters: [],
      warnings: ['.charx 内的 card.json 结构无效'],
      mediaAssets,
    };
  }

  const cardRecord = structuredClone(parsedJson) as Record<string, unknown>;
  const target =
    cardRecord.data && typeof cardRecord.data === 'object' && !Array.isArray(cardRecord.data)
      ? (cardRecord.data as Record<string, unknown>)
      : cardRecord;

  let mainIconAvatar = '';
  let mainBgmUrl = '';
  if (Array.isArray(target.assets)) {
    target.assets = target.assets.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      const rec = item as Record<string, unknown>;
      const uri = typeof rec.uri === 'string' ? rec.uri : '';
      const resolved = resolveEmbeddedUri(uri, mediaLookup);
      if (!resolved) return item;
      if (rec.type === 'icon' && resolved.startsWith('data:image/') && !mainIconAvatar) {
        mainIconAvatar = resolved;
      }
      if ((rec.type === 'bgm' || rec.type === 'audio') && resolved.startsWith('data:audio/') && !mainBgmUrl) {
        mainBgmUrl = resolved;
      }
      return { ...rec, uri: resolved };
    });
  }

  if (!mainIconAvatar) {
    const fallbackIcon = Object.entries(mediaAssets).find(
      ([p, url]) => url.startsWith('data:image/') && /(?:^|\/)icon(?:\/|\.)/i.test(p)
    );
    if (fallbackIcon) mainIconAvatar = fallbackIcon[1];
  }
  if (!mainBgmUrl) {
    const fallbackAudio = Object.entries(mediaAssets).find(([, url]) => url.startsWith('data:audio/'));
    if (fallbackAudio) mainBgmUrl = fallbackAudio[1];
  }

  const mapped = parseTavernCardJson(cardRecord);
  if (!mapped) {
    return {
      characters: [],
      warnings: ['.charx 内的 card.json 不是可识别的酒馆角色卡格式'],
      mediaAssets,
      rawCard: cardRecord,
    };
  }

  const compactAvatar = mainIconAvatar ? await shrinkAvatar(mainIconAvatar) : '';
  if (compactAvatar || mainBgmUrl) {
    mapped.characters = mapped.characters.map((ch) => ({
      ...ch,
      ...(compactAvatar ? { avatar: compactAvatar } : {}),
      ...(mainBgmUrl && !ch.bgmUrl ? { bgmUrl: mainBgmUrl } : {}),
    }));
  }

  return {
    ...mapped,
    mediaAssets,
    rawCard: cardRecord,
  };
}

/** 浏览器/Node Blob 入口 */
export async function parseCharxFile(file: Blob): Promise<CharxParseResult> {
  return parseCharxBuffer(await file.arrayBuffer());
}
