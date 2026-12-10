import type { ApiConfig, LlmProtocol, OpenAIMessage } from '../types/index.ts';

export function resolveProtocol(apiConfig: Pick<ApiConfig, 'protocol' | 'baseUrl'>): LlmProtocol {
  if (apiConfig.protocol === 'anthropic' || apiConfig.protocol === 'gemini') {
    return apiConfig.protocol;
  }
  if (apiConfig.protocol === 'openai') return 'openai';
  const base = (apiConfig.baseUrl || '').toLowerCase();
  if (base.includes('api.anthropic.com')) return 'anthropic';
  if (base.includes('generativelanguage.googleapis.com')) return 'gemini';
  return 'openai';
}

/**
 * 构造 Anthropic Claude 原生 /v1/messages 请求体与请求头
 * - 合并 system 消息并在较长时自动加 cache_control 启用 Prompt Caching；
 * - 合并连续同角色消息（Claude 严格要求 user/assistant 交替），同时保留末尾 assistant prefill。
 */
export function buildAnthropicPayload(
  apiConfig: ApiConfig,
  messages: OpenAIMessage[],
  stream: boolean,
  overrides?: { maxTokens?: number; temperature?: number }
): {
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
} {
  const systemParts: string[] = [];
  const turns: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  for (const m of messages) {
    const text = (m.content || '').trim();
    if (!text) continue;
    if (m.role === 'system') {
      systemParts.push(text);
      continue;
    }
    const role: 'user' | 'assistant' = m.role === 'assistant' ? 'assistant' : 'user';
    const prev = turns[turns.length - 1];
    if (prev && prev.role === role) {
      prev.content = `${prev.content}\n\n${text}`;
    } else {
      turns.push({ role, content: text });
    }
  }

  if (turns.length === 0 || turns[0].role !== 'user') {
    turns.unshift({ role: 'user', content: '请开始。' });
  }

  const systemText = systemParts.join('\n\n');
  const systemBlock =
    systemText.length >= 1024
      ? [{ type: 'text', text: systemText, cache_control: { type: 'ephemeral' } }]
      : systemText || undefined;

  const body: Record<string, unknown> = {
    model: apiConfig.model || 'claude-sonnet-4-20250514',
    max_tokens: overrides?.maxTokens ?? apiConfig.maxTokens ?? 1024,
    temperature: overrides?.temperature ?? apiConfig.temperature ?? 0.75,
    messages: turns,
    stream,
  };
  if (systemBlock) body.system = systemBlock;
  if (apiConfig.topP !== undefined && apiConfig.topP > 0 && apiConfig.topP <= 1) {
    body.top_p = apiConfig.topP;
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  if (apiConfig.apiKey.trim()) {
    headers['x-api-key'] = apiConfig.apiKey.trim();
  }

  return { path: '/messages', headers, body };
}

/**
 * 构造 Google Gemini 原生 generateContent / streamGenerateContent 请求
 */
export function buildGeminiPayload(
  apiConfig: ApiConfig,
  messages: OpenAIMessage[],
  stream: boolean,
  overrides?: { maxTokens?: number; temperature?: number }
): {
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
} {
  const systemParts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  for (const m of messages) {
    const text = (m.content || '').trim();
    if (!text) continue;
    if (m.role === 'system') {
      systemParts.push(text);
      continue;
    }
    const role: 'user' | 'model' = m.role === 'assistant' ? 'model' : 'user';
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts[0].text = `${prev.parts[0].text}\n\n${text}`;
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }

  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: '请开始。' }] });
  }

  const generationConfig: Record<string, unknown> = {
    temperature: overrides?.temperature ?? apiConfig.temperature ?? 0.75,
    maxOutputTokens: overrides?.maxTokens ?? apiConfig.maxTokens ?? 1024,
  };
  if (apiConfig.topP !== undefined && apiConfig.topP > 0 && apiConfig.topP <= 1) {
    generationConfig.topP = apiConfig.topP;
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig,
  };
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };
  }

  const model = (apiConfig.model || 'gemini-2.5-flash').replace(/^models\//, '');
  const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiConfig.apiKey.trim()) {
    headers['x-goog-api-key'] = apiConfig.apiKey.trim();
  }

  return {
    path: `/models/${encodeURIComponent(model)}:${action}`,
    headers,
    body,
  };
}

/** 从单条 SSE JSON 对象中统一提取正文增量、思考增量与结束原因 */
export function parseStreamChunkByProtocol(
  protocol: LlmProtocol,
  parsed: Record<string, unknown>
): { text: string; reasoning: string; finishReason: string } {
  if (protocol === 'anthropic') {
    const type = parsed.type;
    if (type === 'content_block_delta') {
      const delta = parsed.delta as Record<string, unknown> | undefined;
      if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        return { text: '', reasoning: delta.thinking, finishReason: '' };
      }
      if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
        return { text: delta.text, reasoning: '', finishReason: '' };
      }
    }
    if (type === 'message_delta') {
      const delta = parsed.delta as Record<string, unknown> | undefined;
      const reason = typeof delta?.stop_reason === 'string' ? delta.stop_reason : '';
      return {
        text: '',
        reasoning: '',
        finishReason: reason === 'max_tokens' ? 'length' : reason,
      };
    }
    return { text: '', reasoning: '', finishReason: '' };
  }

  if (protocol === 'gemini') {
    const candidates = parsed.candidates as Array<Record<string, unknown>> | undefined;
    const cand = candidates?.[0];
    if (!cand) return { text: '', reasoning: '', finishReason: '' };
    const content = cand.content as { parts?: Array<Record<string, unknown>> } | undefined;
    let text = '';
    let reasoning = '';
    for (const part of content?.parts ?? []) {
      const val = typeof part.text === 'string' ? part.text : '';
      if (!val) continue;
      if (part.thought === true) reasoning += val;
      else text += val;
    }
    const rawReason = typeof cand.finishReason === 'string' ? cand.finishReason : '';
    const finishReason = rawReason === 'MAX_TOKENS' ? 'length' : rawReason;
    return { text, reasoning, finishReason };
  }

  // OpenAI 兼容
  const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
  const choice = choices?.[0];
  if (!choice) return { text: '', reasoning: '', finishReason: '' };
  const delta = choice.delta as Record<string, unknown> | undefined;
  const message = choice.message as Record<string, unknown> | undefined;
  const reasoning =
    (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) ||
    (typeof delta?.reasoning === 'string' && delta.reasoning) ||
    '';
  const text =
    (typeof delta?.content === 'string' && delta.content) ||
    (typeof message?.content === 'string' && message.content) ||
    '';
  const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : '';
  return { text, reasoning, finishReason };
}

/** 从非流式响应 JSON 中提取完整正文 */
export function extractNonStreamText(
  protocol: LlmProtocol,
  data: Record<string, unknown>
): { text: string; finishReason: string } {
  if (protocol === 'anthropic') {
    const content = data.content as Array<Record<string, unknown>> | undefined;
    const text = (content ?? [])
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('');
    const reason = typeof data.stop_reason === 'string' ? data.stop_reason : '';
    return { text, finishReason: reason === 'max_tokens' ? 'length' : reason };
  }

  if (protocol === 'gemini') {
    const candidates = data.candidates as Array<Record<string, unknown>> | undefined;
    const cand = candidates?.[0];
    const content = cand?.content as { parts?: Array<Record<string, unknown>> } | undefined;
    const text = (content?.parts ?? [])
      .filter((p) => p.thought !== true && typeof p.text === 'string')
      .map((p) => p.text as string)
      .join('');
    const rawReason = typeof cand?.finishReason === 'string' ? cand.finishReason : '';
    return { text, finishReason: rawReason === 'MAX_TOKENS' ? 'length' : rawReason };
  }

  const choices = data.choices as Array<Record<string, unknown>> | undefined;
  const msg = choices?.[0]?.message as Record<string, unknown> | undefined;
  const text = typeof msg?.content === 'string' ? msg.content : '';
  const finishReason =
    typeof choices?.[0]?.finish_reason === 'string' ? (choices[0].finish_reason as string) : '';
  return { text, finishReason };
}
