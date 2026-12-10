/**
 * 同步链接中的密钥只能放在 URL fragment 中：fragment 不会随首次页面请求发送到服务器，
 * 也不会进入常规服务端访问日志。query 读取仅用于兼容升级前已经生成的链接。
 */
export function extractSyncCodeFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    const fragmentParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    const fragment = fragmentParams.get('sync')?.trim();
    if (fragment) return fragment;
    return url.searchParams.get('sync')?.trim() || null;
  } catch {
    return null;
  }
}

export function buildSyncShareUrl(origin: string, pathname: string, code: string): string {
  return `${origin}${pathname}#sync=${encodeURIComponent(code)}`;
}
