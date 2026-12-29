/**
 * 中转响应安全解析
 *
 * 三处「密文中转」（Cloudflare Worker / Python 自托管 / Vite dev lan sync）
 * 的正常响应都是 JSON。一旦拿到 HTML（站点首页、SPA 回退页、反代错误页），
 * 基本可以断定「同步中转地址」指错了地方——典型场景是把地址填成了剧场页面
 * 本身，或在桌面 / 静态部署里使用了只在 vite dev / preview 存在的局域网中转。
 *
 * 直接把 `JSON.parse` 的 SyntaxError（`Unexpected token '<', "<!doctype "...`）
 * 抛给用户没有意义，这里统一翻译成可操作的中文提示。
 */

/** 取正文前若干字符作为预览，帮助定位对方到底返回了什么 */
function previewOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat ? `响应开头：${flat.slice(0, 100)}` : '';
}

/**
 * 读取中转响应并解析 JSON。
 * 仅应在「已确认 HTTP 状态可用」之后调用；404 等语义由调用方自行处理。
 */
export async function readRelayJson<T = unknown>(
  res: Response,
  action: string
): Promise<T> {
  const raw = await res.text();
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  try {
    return JSON.parse(raw) as T;
  } catch {
    const looksHtml = /^\s*</.test(raw);
    const detail = previewOf(raw);
    if (looksHtml || !contentType.includes('application/json')) {
      throw new Error(
        `${action}失败：中转地址返回了网页（HTTP ${res.status}）而不是数据。` +
          '请检查「设置 → 外观与系统 → 同步与关于 → 多端同步 → 同步中转服务」：它应指向同步 Worker / Python 中转服务，' +
          `而不是剧场页面本身。${detail}`
      );
    }
    throw new Error(
      `${action}失败：中转返回的内容不是有效 JSON（HTTP ${res.status}）。${detail || '请检查中转服务是否正常。'}`
    );
  }
}
