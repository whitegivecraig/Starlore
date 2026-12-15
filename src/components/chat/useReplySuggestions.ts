import { useCallback, useEffect, useRef, useState } from 'react';
import type { Character, ChatMessage, UserPersona } from '../../types/index.ts';
import { useAppConfig } from '../../store/useAppStore.ts';
import { formatApiError } from '../../utils/llmClient.ts';
import { requestTaskChatCompletion } from '../../utils/sidecarClient.ts';
import {
  buildReplySuggestPrompt,
  fallbackReplySuggestions,
  parseReplySuggestions,
} from '../../utils/replySuggest.ts';

interface UseReplySuggestionsOptions {
  character: Character;
  persona: UserPersona;
  messages: ChatMessage[];
  /** 离线演示模式：不请求模型，直接给三条示例候选 */
  demoMode: boolean;
}

/**
 * 「接话选项」：点一下让模型给几条玩家这一侧可以接的话 / 动作。
 * 只产出候选，点选后由界面填进输入框，不自动发送。
 * 模型路由跟随主接口；配了 Sidecar 旁路则优先走小模型（复用现有开关）。
 */
export function useReplySuggestions({
  character,
  persona,
  messages,
  demoMode,
}: UseReplySuggestionsOptions) {
  // 只订阅接口配置：流式吐字刷帧不会带着「接话选项」这层状态一起重渲
  const { apiConfig } = useAppConfig();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** 候选来自离线兜底（演示模式 / 没配模型），界面要说明来源 */
  const [demoFallback, setDemoFallback] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // 点击时读「此刻」的剧情，避免长对话里拿到旧的闭包上下文
  const ctxRef = useRef({ character, persona, messages, demoMode, apiConfig });
  useEffect(() => {
    ctxRef.current = { character, persona, messages, demoMode, apiConfig };
  });

  useEffect(() => () => abortRef.current?.abort(), []);

  const request = useCallback(async () => {
    const ctx = ctxRef.current;
    abortRef.current?.abort();
    setOpen(true);
    setError(null);
    setDemoFallback(false);

    if (ctx.demoMode || !ctx.apiConfig.model.trim()) {
      setLoading(false);
      setDemoFallback(true);
      setItems(fallbackReplySuggestions(ctx.character.name));
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setItems([]);
    try {
      const raw = await requestTaskChatCompletion({
        apiConfig: ctx.apiConfig,
        task: 'replySuggest',
        messages: [
          {
            role: 'user',
            content: buildReplySuggestPrompt({
              personaName: ctx.persona.name,
              characterName: ctx.character.name,
              messages: ctx.messages,
            }),
          },
        ],
        temperature: 0.9,
        maxTokens: 260,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const parsed = parseReplySuggestions(raw);
      if (parsed.length === 0) {
        setError('模型这次没给出可用的接话，点「换一批」再试一次');
        return;
      }
      setItems(parsed);
    } catch (err) {
      if (controller.signal.aborted) return;
      const { title, hint } = formatApiError(err, ctx.apiConfig);
      setError(`${title}。${hint}`);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  const close = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setOpen(false);
    setLoading(false);
    setError(null);
    setItems([]);
    setDemoFallback(false);
  }, []);

  return { open, loading, items, error, demoFallback, request, close };
}
