import { useMemo } from 'react';
import { useAppStore } from '../../store/useAppStore.ts';
import { buildPromptMessages, resolveSceneMode, type BuiltPromptResult } from '../../utils/promptBuilder.ts';
import { latestSummaryOf, localMemoryText, worldMemoryText } from '../../utils/sessionMemory.ts';

/**
 * 本轮上下文透视的数据源。
 *
 * 用的入参与 `useChatGeneration` 生成时完全一致，差别只有两点：
 * 1. 不传 `precomputedRagHits`，RAG 走同步 BM25（桌面端真实生成时可能走 SQLite FTS5，结果会略有出入）；
 * 2. 不含「继续生成」那类只进提示词的额外轮次。
 *
 * 因此它是「按当前对话历史估算」，不是「上一次请求的快照」。
 */
export function useContextPreview(): BuiltPromptResult | null {
  const {
    activeSession,
    activeCharacter,
    activePersona,
    activeWorldbook,
    activeSessionCast,
    personas,
    characters,
    sessions,
    summaries,
    apiConfig,
  } = useAppStore();

  return useMemo(() => {
    if (!activeCharacter || !activePersona || !activeSession) return null;

    const localMemory = localMemoryText(latestSummaryOf(summaries, activeSession.id), summaries);
    const worldMemory = worldMemoryText({
      worldbook: activeWorldbook,
      sessions,
      summaries,
      currentSessionId: activeSession.id,
      characters,
    });

    return buildPromptMessages({
      character: activeCharacter,
      persona: activePersona,
      worldbook: activeWorldbook,
      history: activeSession.messages,
      apiConfig,
      sceneMode: resolveSceneMode(activeSession),
      cast: activeSessionCast,
      allowNewCast: apiConfig.autoCast !== false,
      allPersonaNames: personas.map((p) => p.name),
      plot: activeSession.plot,
      localMemory,
      worldMemory,
      variables: activeSession.variables,
      trackAffection: activeSession.trackAffection,
      worldState: activeSession.worldState,
    });
  }, [
    activeSession,
    activeCharacter,
    activePersona,
    activeWorldbook,
    activeSessionCast,
    personas,
    characters,
    sessions,
    summaries,
    apiConfig,
  ]);
}
