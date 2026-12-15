/**
 * 全库统一的文件导出工具（纯函数，不依赖 React，可在 Node 测试环境运行）。
 *
 * 铁律：绝不能在 `a.click()` 之后**同步**调用 `URL.revokeObjectURL`。
 * Safari / iOS Safari / Android WebView 会在点击后异步读取 Blob，同步回收会让下载
 * 拿到已释放的引用，表现为「下载失败」或「0 字节文件」。这里统一改为延迟释放，
 * 并且所有异常都被吞掉——导出常常是崩溃急救路径的最后一环，不能反过来阻断它。
 */

/** 文件名最大长度（含扩展名），避免超出文件系统与 WebView 的限制 */
const MAX_FILENAME_LENGTH = 120;
/** 默认延迟释放时间：足够慢设备、Safari 与 WebView 把 Blob 真正读进下载器 */
const DEFAULT_REVOKE_DELAY_MS = 10_000;
/** 跨平台非法路径字符（Windows 预留字符） */
const ILLEGAL_NAME_CHARS = '\\/:*?"<>|';

/** 判断单个字符是否属于非法文件名成分：路径保留字符或控制字符 */
function isIllegalNameChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code < 0x20 || code === 0x7f || ILLEGAL_NAME_CHARS.includes(ch);
}

/** 把非法字符统一替换成下划线，保留其余字符 */
function replaceIllegalChars(name: string, replacement = '_'): string {
  let out = '';
  for (const ch of name) out += isIllegalNameChar(ch) ? replacement : ch;
  return out;
}

export interface DownloadOptions {
  /** 释放 Blob URL 前等待的毫秒数，默认 10000 */
  revokeDelayMs?: number;
}

/** 清洗文件名：过滤非法字符与控制字符，去掉结尾点/空格，防空文件名 */
export function sanitizeDownloadFilename(name: string, fallback = 'download'): string {
  const raw = String(name ?? '');
  const cleaned = replaceIllegalChars(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.\s]+$/, '')
    .slice(0, MAX_FILENAME_LENGTH);
  const hasContent = replaceIllegalChars(raw, '').trim().length > 0;
  if (cleaned && hasContent) return cleaned;
  const safeFallback = replaceIllegalChars(String(fallback ?? ''))
    .trim()
    .slice(0, MAX_FILENAME_LENGTH);
  return safeFallback || 'download';
}

/** 延迟回收 Blob URL，给浏览器/WebView 留出读取 Blob 的时间 */
function scheduleRevoke(objectUrl: string, delayMs: number): void {
  try {
    setTimeout(() => {
      try {
        globalThis.URL?.revokeObjectURL?.(objectUrl);
      } catch {
        /* 回收失败只影响内存占用，不再抛给调用方 */
      }
    }, delayMs);
  } catch {
    /* 定时器不可用的极端环境：宁可泄漏一个 URL，也不能打断导出 */
  }
}

/** 把 Blob 交给浏览器下载：挂载 <a> → click → 立即摘除节点 → 延迟回收 URL */
export function downloadBlob(blob: Blob, filename: string, opts?: DownloadOptions): void {
  const delayMs = Math.max(0, opts?.revokeDelayMs ?? DEFAULT_REVOKE_DELAY_MS);
  let objectUrl = '';
  try {
    const doc = globalThis.document;
    if (!doc?.body || typeof globalThis.URL?.createObjectURL !== 'function') return;
    objectUrl = globalThis.URL.createObjectURL(blob);
    const anchor = doc.createElement('a');
    anchor.href = objectUrl;
    anchor.download = sanitizeDownloadFilename(filename);
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    doc.body.appendChild(anchor);
    anchor.click();
    if (typeof anchor.remove === 'function') anchor.remove();
    else doc.body.removeChild(anchor);
  } catch {
    /* 导出失败也不能抛出：调用方多为崩溃急救 / 离线备份路径 */
  } finally {
    if (objectUrl) scheduleRevoke(objectUrl, delayMs);
  }
}

/** 文本导出（Markdown / HTML / 纯文本 / 任意 mime） */
export function downloadTextFile(
  content: string,
  filename: string,
  mimeType = 'text/plain;charset=utf-8'
): void {
  try {
    downloadBlob(new Blob([content], { type: mimeType }), filename);
  } catch {
    /* Blob 构造异常（极端环境）同样静默降级 */
  }
}

/** JSON 导出：按需美化缩进，序列化失败时降级为空对象而不是抛错 */
export function downloadJsonFile(value: unknown, filename: string, space = 2): void {
  let json = '';
  try {
    json = JSON.stringify(value, null, space) ?? '';
  } catch {
    json = '';
  }
  downloadTextFile(json || '{}', filename, 'application/json;charset=utf-8');
}