import { useMemo } from 'react';
import type {
  ApiConfig,
  Character,
  ChatSession,
  SessionSummary,
  UserPersona,
  Worldbook,
} from '../../types/index.ts';
import { useAppConfig, useAppEntities, useAppSessions } from '../../store/useAppStore.ts';
import { buildPromptMessages, resolveSceneMode, type BuiltPromptResult } from '../../utils/promptBuilder.ts';
import { buildEverMemorySection } from '../../utils/memory/memoryPrompt.ts';
import { worldMemoryText } from '../../utils/sessionMemory.ts';

/**
 * 本轮上下文透视的数据源。
 *
 * 用的入参与 `useChatGeneration` 生成时完全一致，差别只有两点：
 * 1. 不传 `precomputedRagHits`，RAG 走同步 BM25（桌面端真实生成时可能走 SQLite FTS5，结果会略有出入）；
 * 2. 不含「继续生成」那类只进提示词的额外轮次。
 *
 * 因此它是「按当前对话历史估算」，不是「上一次请求的快照」。
 */

/** 组装上下文透视所需的全部输入（纯数据，不含 React） */
export interface ContextPreviewInput {
  activeSession: ChatSession | null | undefined;
  activeCharacter: Character | null | undefined;
  activePersona: UserPersona | null | undefined;
  activeWorldbook?: Worldbook;
  activeSessionCast: Character[];
  personas: UserPersona[];
  characters: Character[];
  sessions: ChatSession[];
  summaries: SessionSummary[];
  apiConfig: ApiConfig;
}

/**
 * 纯函数组装：`enabled === false`（透视弹窗没打开）时立刻返回 null，
 * 连入参都不读，省掉世界书匹配、BM25 检索与提示词拼接这一整串计算。
 */
export function buildContextPreview(
  input: ContextPreviewInput | null,
  enabled = true
): BuiltPromptResult | null {
  if (!enabled || !input) return null;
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
  } = input;
  if (!activeCharacter || !activePersona || !activeSession) return null;

  const { text: localMemory, stats: memoryStats } = buildEverMemorySection({
    summaries, sessionId: activeSession.id, facts: activeSession.memoryFacts,
    recentMessages: activeSession.messages.slice(-4), targetCharacterId: activeCharacter.id,
  });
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
    memoryStats,
    worldMemory,
    variables: activeSession.variables,
    trackAffection: activeSession.trackAffection,
    worldState: activeSession.worldState,
  });
}

export interface UseContextPreviewOptions {
  /** 透视弹窗是否打开：false 时不做任何上下文组装（默认 true，兼容既有调用方） */
  enabled?: boolean;
}

/**
 * 细粒度订阅版：配置 / 实体 / 存档三层各取所需，不再订阅整包 `useAppStore()`。
 * 真正需要重算的只有「打开弹窗 + 当前存档变化」，关闭时直接返回 null。
 */
export function useContextPreview({
  enabled = true,
}: UseContextPreviewOptions = {}): BuiltPromptResult | null {
  const { apiConfig } = useAppConfig();
  const {
    activeCharacter,
    activePersona,
    activeWorldbook,
    activeSessionCast,
    personas,
    characters,
    summaries,
  } = useAppEntities();
  const { activeSession, sessions } = useAppSessions();

  return useMemo(
    () =>
      buildContextPreview(
        {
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
        },
        enabled
      ),
    [
      enabled,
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
    ]
  );
}