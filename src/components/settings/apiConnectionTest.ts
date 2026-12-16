import type { ApiConfig } from '../../types/index.ts';
import { isLocalBaseUrl, requestChatCompletion } from '../../utils/llmClient.ts';
import { formatModelFetchError, suggestV1Url } from './modelFetchError.ts';

export interface ApiConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  title: string;
  detail: string;
  replyPreview?: string;
  suggestV1Url?: string;
}

const CHAT_TIMEOUT_MS = 15_000;

/**
 * 真实对话连通性检测（纯逻辑，可单测）：
 * 相比只拉取 /models，直接向对话端点发一条 16 token 的极简请求，
 * 能暴露「/models 通但 /chat/completions 不通」「模型名错误」「协议错配」「CORS 拦截」等中转站常见故障。
 */
export async function testApiConnection(
  apiConfig: ApiConfig,
  opts?: {
    isTauri?: boolean;
    requester?: typeof requestChatCompletion;
  }
): Promise<ApiConnectionTestResult> {
  const baseUrl = (apiConfig.baseUrl || '').trim();
  const model = (apiConfig.model || '').trim();
  const proxyUrl = (apiConfig.proxyUrl || '').trim();
  const isTauri = opts?.isTauri ?? false;
  const requester = opts?.requester ?? requestChatCompletion;

  if (!/^https?:\/\//i.test(baseUrl)) {
    return {
      ok: false,
      latencyMs: 0,
      title: '接口地址格式有误',
      detail: 'Base URL 必须以 http:// 或 https:// 开头（例如 https://api.openai.com/v1）。',
    };
  }

  const local = isLocalBaseUrl(baseUrl);
  if (!local && !apiConfig.apiKey.trim()) {
    return {
      ok: false,
      latencyMs: 0,
      title: '缺少 API Key',
      detail: '公网 / 中转站接口需要先在下方填写 API Key 才能测试连接。',
    };
  }

  if (!model) {
    return {
      ok: false,
      latencyMs: 0,
      title: '未填写模型名称',
      detail: '请先输入或通过「拉取模型列表」选择一个模型名称，再测试对话连接。',
    };
  }

  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), CHAT_TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const reply = await requester({
      apiConfig: { ...apiConfig, baseUrl, model },
      messages: [{ role: 'user', content: 'ping, reply ok' }],
      maxTokens: 16,
      temperature: 0,
      signal: controller.signal,
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const preview = reply.replace(/\s+/g, ' ').trim().slice(0, 60);
    return {
      ok: true,
      latencyMs,
      replyPreview: preview || '（已正常响应）',
      title: `对话连接成功（${latencyMs} ms）`,
      detail: preview
        ? `模型「${model}」已正常返回：${preview}`
        : `模型「${model}」已正常连通，可以直接开始聊天。`,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/aborted|timeout/i.test(msg)) {
      return {
        ok: false,
        latencyMs,
        title: '对话连接超时（15 秒）',
        detail: '15 秒内未收到中转站首字响应，请检查网络、代理链路或中转站负载。',
      };
    }
    const diagnosed = formatModelFetchError(err, { baseUrl, proxyUrl, isTauri });
    const v1 = diagnosed.suggestV1Url ?? suggestV1Url(baseUrl);
    if (/\(404\)|not found/i.test(msg)) {
      return {
        ok: false,
        latencyMs,
        title: '对话接口或模型不存在（404）',
        detail: v1
          ? `模型「${model}」未找到，或中转站地址缺少 /v1（可点右侧按钮改用 ${v1} 重试）。`
          : `确认模型名「${model}」与中转站后台一致，且「接口协议」（OpenAI / Claude / Gemini）选对。`,
        suggestV1Url: v1,
      };
    }
    return {
      ok: false,
      latencyMs,
      title: diagnosed.title.replace('拉取模型', '对话连接'),
      detail: diagnosed.hint,
      suggestV1Url: diagnosed.suggestV1Url,
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}
