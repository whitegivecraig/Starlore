/** 拉取模型列表失败时的统一诊断（纯逻辑，无 React 依赖）：CORS / 断网 / HTML 兜底页在浏览器里都只是一句 "Failed to fetch"。 */

export interface ModelFetchErrorContext {
  /** 当前填写的接口地址（可能没带 /v1，也可能误填了完整路径） */
  baseUrl: string;
  /** 已配置的 CORS 代理地址：用来区分「直连被拦」与「代理本身挂了」 */
  proxyUrl?: string;
  /** 是否桌面端（Windows .exe / Android APK）：内置 /__llm_proxy 不可用 */
  isTauri?: boolean;
}

export interface ModelFetchErrorResult {
  title: string;
  hint: string;
  /** 需要补 /v1 时给出建议地址，调用方据此提供一键修正 */
  suggestV1Url?: string;
}

const NETWORK_RE = /failed to fetch|networkerror|err_network|load failed|network request failed/i;
const HTML_RE =
  /unexpected\s+(?:token|identifier)\s*['"]?<|is not valid json|json\.parse\s*:|<html[\s>]|<!doctype\s+html/i;
const STATUS_RE = /\((\d{3})\)/;
const BUILTIN_PROXY_RE = /^\/{0,2}__llm_proxy\/?$/i;

function rawText(err: unknown): string {
  if (err instanceof Error) return err.message.trim();
  if (typeof err === 'string') return err.trim();
  try {
    return String(err ?? '').trim();
  } catch {
    return '';
  }
}

/** 本机 / 局域网推理服务（LM Studio、Ollama、vLLM…），跨域行为与公网中转站不同 */
function isLocalTarget(baseUrl: string): boolean {
  const url = (baseUrl || '').trim().toLowerCase();
  return Boolean(url) && (
    /(^|\/\/)(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)(:|\/|$)/.test(url) ||
    /\/\/(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(url)
  );
}

/** 服务端常把关键报错写在「状态码: detail」里，保留而不是吞掉 */
function appendDetail(hint: string, raw: string): string {
  const detail = /[:：]\s*(.+)$/.exec(raw)?.[1]?.trim();
  return detail ? `${hint}；服务端原始报错：${detail}` : hint;
}

function result(title: string, hint: string, suggestV1Url?: string): ModelFetchErrorResult {
  return suggestV1Url ? { title, hint, suggestV1Url } : { title, hint };
}

/**
 * 计算「补上 /v1」的建议地址：已带 /v1、/v1beta 这类版本段则不建议；
 * 误填了 /chat/completions 等完整路径会先回到站点根再补。
 */
export function suggestV1Url(baseUrl: string): string | undefined {
  const clean = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(clean) || /\/v\d+[a-z0-9._-]*$/i.test(clean)) return undefined;
  const root = clean.replace(/\/(chat\/completions|completions|models|messages|embeddings)$/i, '');
  if (/\/v\d+[a-z0-9._-]*$/i.test(root)) return undefined;
  return `${root.replace(/\/+$/, '')}/v1`;
}

/**
 * 是否展示「用本地代理（/__llm_proxy）」入口：只有 Vite 开发服务器才有这个中间件，
 * 桌面端 tauri:// / tauri.localhost、file:// 与公网静态站访问它只会 404。
 */
export function shouldShowDevLocalProxy(env: { isDev: boolean; origin?: string }): boolean {
  const origin = (env.origin ?? '').trim().toLowerCase();
  if (/^(tauri:\/\/|https?:\/\/tauri\.localhost(?::\d+)?(?:[/]|$)|file:\/\/)/.test(origin)) {
    return false;
  }
  if (env.isDev === true) return true;
  if (!origin || origin === 'null') return false;
  let host = '';
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

/** 把拉取模型的异常翻译成可读标题 + 排查提示 */
export function formatModelFetchError(
  err: unknown,
  ctx: ModelFetchErrorContext
): ModelFetchErrorResult {
  const raw = rawText(err);
  const baseUrl = (ctx.baseUrl || '').trim().replace(/\/+$/, '');
  const status = STATUS_RE.exec(raw)?.[1];
  const local = isLocalTarget(baseUrl);
  const proxy = (ctx.proxyUrl || '').trim();

  // 1) 网络层失败：CORS 拦截 / 断网 / DNS 失败，浏览器只会说 Failed to fetch
  if (NETWORK_RE.test(raw)) {
    if (local) {
      return result('连不上本地推理服务', appendDetail(
        '服务没有响应：确认 LM Studio / Ollama / vLLM 已启动并监听这个地址；若已启动，还要允许跨域（LM Studio → Developer → Enable CORS；Ollama 设 OLLAMA_ORIGINS=* 后重启）。',
        raw
      ));
    }
    if (proxy) {
      const hint = BUILTIN_PROXY_RE.test(proxy)
        ? '/__llm_proxy 只有 Vite 开发服务器才有，桌面端与公网静态站访问它只会 404：请换成自己的 Worker 或 sync-relay/llm-proxy 地址。'
        : `已配置的代理 ${proxy} 无法完成转发：确认代理服务正在运行且能访问上游。`;
      return result('代理转发失败', appendDetail(hint, raw));
    }
    const hint = ctx.isTauri
      ? '桌面端直连被浏览器跨域策略拦下或网络不可达：请在「CORS 跨域代理」填自己的 Worker 或 sync-relay/llm-proxy 地址。'
      : '浏览器被跨域策略拦截或网络不可达。若在本地开发 / 预览，可在「CORS 跨域代理」填 /__llm_proxy；其他环境请填自己的 Worker / sync-relay 地址。';
    return result('连不上接口（可能被跨域拦截）', appendDetail(hint, raw));
  }

  // 2) 接口返回的是 HTML 兜底页 / SPA 首页，而不是 JSON 模型列表
  if (HTML_RE.test(raw)) {
    const suggest = suggestV1Url(baseUrl);
    const hint = suggest
      ? `${baseUrl || '当前地址'} 返回了 HTML 页面。中转站地址通常需要以 /v1 结尾，可一键修正后重试。`
      : `${baseUrl || '当前地址'} 返回了 HTML 页面：检查是不是把首页 / 控制台域名填了进来。`;
    return result('接口返回的是网页，不是模型列表', appendDetail(hint, raw), suggest);
  }

  // 3) 部分厂商没有 /models（智谱、火山等），属正常情况，别吓唬用户
  if (/没有\s*\/models/.test(raw)) {
    return result('该接口没有 /models 列表', appendDetail(
      '属于正常情况，已改用内置模型清单；想要真实清单可换支持 /models 的中转站。',
      raw
    ));
  }

  // 4) 状态码诊断
  if (status === '401' || status === '403') {
    const hint = status === '401'
      ? 'API Key 无效、过期或没填：回到上面重新填写；同时确认「接口协议」选对（OpenAI / Claude / Gemini 的鉴权头不通用）。'
      : 'Key 有效但没有权限：检查账户分组 / 额度是否覆盖该模型，以及「接口协议」是否选对（OpenAI / Claude / Gemini）。';
    return result(`鉴权失败（${status}）`, appendDetail(hint, raw));
  }
  if (status === '404' || /not found/i.test(raw)) {
    const suggest = suggestV1Url(baseUrl);
    const hint = suggest
      ? '请求的 /models 路径不存在，中转站地址通常需要以 /v1 结尾，可一键修正后重试。'
      : '请求的 /models 路径不存在：确认 Base URL 拼写与协议类型。';
    return result('找不到模型接口（404）', appendDetail(hint, raw), suggest);
  }
  if (status === '429') {
    return result('触发限流（429）', appendDetail('请求太频繁或额度用尽，稍等再试或换个 Key。', raw));
  }
  if (status && Number(status) >= 500) {
    return result(`服务端错误（${status}）`, appendDetail('接口侧的问题：稍后重试；走中转站的话去控制台看服务状态。', raw));
  }
  if (/timeout|timed out|超时|aborted/i.test(raw)) {
    return result('拉取模型超时', appendDetail('限定时间内没拿到响应：网络慢或中转站拥堵，稍后重试；持续超时就检查代理链路。', raw));
  }
  return result('拉取模型失败', raw || '未知错误，请检查接口地址与网络后重试。');
}

/** 汇总模型拉取成功后的地址落库、自动选模与状态提示，供 ApiPanel 复用 */
export function buildModelFetchSuccess(params: {
  models: string[];
  baseUrl: string;
  resolvedBaseUrl: string;
  usedV1Fallback: boolean;
  currentModel: string;
}): {
  effectiveBaseUrl: string;
  patch: { baseUrl?: string; model?: string };
  statusText: string;
} {
  const { models, baseUrl, resolvedBaseUrl, usedV1Fallback, currentModel } = params;
  const effectiveBaseUrl = usedV1Fallback ? resolvedBaseUrl : baseUrl;
  const prefix = usedV1Fallback ? '已自动补全 /v1 地址，' : '';
  const patch: { baseUrl?: string; model?: string } = usedV1Fallback
    ? { baseUrl: resolvedBaseUrl }
    : {};
  if (!currentModel.trim() && models.length > 0) {
    const picked = models.find((id) => /qwen/i.test(id)) ?? models[0];
    patch.model = picked;
    return { effectiveBaseUrl, patch, statusText: `${prefix}已连接，自动选用「${picked}」` };
  }
  const statusText =
    models.length > 0
      ? `${prefix}成功获取 ${models.length} 个可用模型`
      : '接口连接成功，但未返回模型列表';
  return { effectiveBaseUrl, patch, statusText };
}
