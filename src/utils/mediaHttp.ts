import type { ApiConfig } from '../types/index.ts';

export function trimUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function resolveEndpoint(
  own: { baseUrl: string; apiKey: string },
  apiConfig: ApiConfig
): { baseUrl: string; apiKey: string } {
  return {
    baseUrl: trimUrl(own.baseUrl || apiConfig.baseUrl || 'https://api.openai.com/v1'),
    apiKey: (own.apiKey || apiConfig.apiKey || '').trim(),
  };
}

export function authHeaders(apiKey: string, json = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (json) headers['Content-Type'] = 'application/json';
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
  return headers;
}

export async function readErrorDetail(res: Response): Promise<string> {
  try {
    const data = await res.json();
    return data?.error?.message || data?.message || JSON.stringify(data).slice(0, 300);
  } catch {
    return (await res.text().catch(() => '')) || res.statusText;
  }
}

/** 生图 / 语音错误的「发生了什么 + 怎么办」 */
export function formatMediaError(
  err: unknown,
  kind: 'image' | 'tts' | 'stt'
): { title: string; hint: string } {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const status = /\((\d{3})\)/.exec(raw)?.[1];
  const label = kind === 'image' ? '生图' : kind === 'tts' ? '语音合成' : '语音识别';

  if (/Failed to fetch|NetworkError|ERR_NETWORK|Load failed/i.test(raw)) {
    return {
      title: '连不上' + label + '接口',
      hint: '检查 Base URL 能否在浏览器直接打开、服务是否允许跨域（CORS）；本地服务记得勾选 Enable CORS。',
    };
  }
  if (status === '401' || status === '403') {
    return {
      title: `${label}鉴权失败（${status}）`,
      hint: '这个接口的 API Key 无效或没权限。独立配置留空时会复用文本模型的 Key，去设置里确认一下。',
    };
  }
  if (status === '404') {
    return {
      title: `${label}接口不存在（404）`,
      hint:
        '确认 Base URL 带对厂商前缀（OpenAI 是 /v1，智谱是 /api/paas/v4），且服务支持 OpenAI 兼容的 ' +
        (kind === 'image' ? '/images/generations' : kind === 'tts' ? '/audio/speech' : '/audio/transcriptions') +
        ' 路径。',
    };
  }
  if (status === '429') {
    return { title: '触发限流（429）', hint: '额度或频率到顶了，等一会儿再试，或换一个 Key。' };
  }
  if (/play\(\)|NotAllowedError|not allowed/i.test(raw)) {
    return { title: '浏览器拦截了播放', hint: '点一下消息上的朗读按钮重新播放（自动朗读需要页面已有过交互）。' };
  }
  return { title: `${label}失败`, hint: raw || '未知错误' };
}
