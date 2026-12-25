/**
 * OpenAI 兼容接口的 CORS 代理（Cloudflare Workers）
 *
 * 纯前端直连第三方接口时，如果对方没开 CORS，浏览器会直接拦掉请求。
 * 这个 Worker 把请求原样转发到上游，并补上跨域头；SSE 流式响应也直接透传。
 *
 * 两种用法：
 * 1. 动态上游（推荐，一个 Worker 代理文本/生图/语音/余额多个厂商）：
 *    在前端「设置 → 模型与引擎 → 接口与模型 → CORS 跨域代理」填入本 Worker 地址，
 *    前端会自动通过 `X-Target-Base` 头指定真实上游地址。
 * 2. 固定上游（兼容旧版）：
 *    配置环境变量 UPSTREAM_BASE = https://api.openai.com/v1，
 *    前端 Base URL 直接填 https://starlore-llm-proxy.<子域>.workers.dev/v1
 *
 * 无论采用哪种用法，都必须配置 PROXY_AUTH_TOKEN，并在前端填写相同的代理访问令牌。
 * 未配置令牌时代理默认返回 503，避免成为公开开放代理。
 *
 * 只做转发，不缓存、不落盘，消息内容不经过任何存储。
 */

function getCorsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': (env && env.ALLOWED_ORIGIN) || '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Target-Base,X-Proxy-Token,x-api-key,anthropic-version,x-goog-api-key',
    'Access-Control-Max-Age': '86400',
  };
}

function isAllowedUpstream(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env) {
    const CORS = getCorsHeaders(env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    const requiredToken = String((env && env.PROXY_AUTH_TOKEN) || '').trim();
    if (!requiredToken) {
      return new Response('代理已禁用：请配置 PROXY_AUTH_TOKEN', {
        status: 503,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    const providedToken = String(request.headers.get('x-proxy-token') || '').trim();
    if (providedToken !== requiredToken) {
      return new Response('未授权的代理请求（缺少或无效的 X-Proxy-Token）', {
        status: 401,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    const headerTarget = (request.headers.get('x-target-base') || '').trim().replace(/\/+$/, '');
    const envTarget = String(env.UPSTREAM_BASE || '').trim().replace(/\/+$/, '');
    const upstream = headerTarget || envTarget;

    if (!upstream) {
      return new Response('缺少上游地址：请配置 UPSTREAM_BASE 或通过 X-Target-Base 请求头指定', {
        status: 400,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    if (headerTarget && !isAllowedUpstream(headerTarget)) {
      return new Response('不允许转发到该目标地址', {
        status: 403,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    const incoming = new URL(request.url);
    // 兼容 /v1/chat/completions 与 /proxy/v1/chat/completions
    const path = incoming.pathname.replace(/^\/(proxy|llm-proxy)/, '');
    const target = `${upstream}${path}${incoming.search}`;

    const headers = new Headers(request.headers);
    headers.delete('host');
    headers.delete('origin');
    headers.delete('referer');
    headers.delete('x-target-base');
    headers.delete('x-proxy-token');
    // 仅当配置了 PROXY_AUTH_TOKEN 且鉴权通过，或固定上游模式下才注入服务端密钥，防止开放代理泄露额度
    if (!headers.get('authorization') && env.UPSTREAM_KEY && (requiredToken || !headerTarget)) {
      headers.set('authorization', `Bearer ${env.UPSTREAM_KEY}`);
    }

    const isBodyless = request.method === 'GET' || request.method === 'HEAD';
    let upstreamResponse;
    try {
      upstreamResponse = await fetch(target, {
        method: request.method,
        headers,
        body: isBodyless ? undefined : request.body,
        redirect: 'manual',
      });
    } catch (err) {
      return new Response(`上游请求失败：${err && err.message ? err.message : err}`, {
        status: 502,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    const outHeaders = new Headers(upstreamResponse.headers);
    for (const [key, value] of Object.entries(CORS)) outHeaders.set(key, value);
    // 流式响应必须是 identity，否则部分网关会整段缓冲
    if ((outHeaders.get('content-type') || '').includes('text/event-stream')) {
      outHeaders.delete('content-length');
    }

    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers: outHeaders,
    });
  },
};
