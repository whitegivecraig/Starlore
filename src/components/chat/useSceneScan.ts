import { useCallback, useDeferredValue, useMemo } from 'react';
import type { ChatMessage, ChatSession, Character, UserPersona } from '../../types/index.ts';
import { resolveSceneMode } from '../../utils/promptBuilder.ts';

interface UseSceneScanOptions {
  session: ChatSession;
  activeCharacter: Character;
  activePersona: UserPersona;
  cast: Character[];
}

/**
 * 场景扫描：说话人列表、单线隔离计数、开场白称呼、知情角色候选。
 *
 * 这些都要扫全量历史；流式输出时每帧扫一遍会掉帧，所以用 `useDeferredValue`
 * 让它在空闲时更新。返回值里的 `deferredMessages` 同时供地点卡复用，避免重复延迟。
 */
export function useSceneScan({
  session,
  activeCharacter,
  activePersona,
  cast,
}: UseSceneScanOptions) {
  const sceneMode = resolveSceneMode(session);
  const openingId = session.messages[0]?.role === 'assistant' ? session.messages[0].id : null;
  const deferredMessages = useDeferredValue(session.messages);

  const sceneScan = useMemo(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    let firstPersonaName: string | undefined;
    for (const m of deferredMessages) {
      if (!firstPersonaName && m.role === 'user' && m.personaName) {
        firstPersonaName = m.personaName;
      }
      if (m.kind === 'directive' || m.role !== 'user' || !m.personaId) continue;
      if (seen.has(m.personaId)) continue;
      seen.add(m.personaId);
      names.push(m.personaName || activePersona.name);
    }
    if (!seen.has(activePersona.id)) names.push(activePersona.name);

    let isolatedCount = 0;
    const isolatedNameSet = new Set<string>();
    if (sceneMode === 'solo') {
      for (const m of deferredMessages) {
        if (
          m.kind === 'directive' ||
          m.id === openingId ||
          !m.personaId ||
          m.personaId === activePersona.id
        ) {
          continue;
        }
        isolatedCount += 1;
        if (m.personaName) isolatedNameSet.add(m.personaName);
      }
    }

    return {
      speakerNames: names,
      multiSpeaker: sceneMode === 'multi' && names.length > 1,
      isolatedCount,
      isolatedNames: Array.from(isolatedNameSet),
      openingName:
        sceneMode === 'multi' ? firstPersonaName || activePersona.name : activePersona.name,
    };
  }, [deferredMessages, sceneMode, openingId, activePersona.id, activePersona.name]);

  // 只有「单线隔离」模式才会把其他面具的发言挡在上下文外
  const isIsolated = useCallback(
    (m: ChatMessage) =>
      sceneMode === 'solo' &&
      m.kind !== 'directive' &&
      m.id !== openingId &&
      !!m.personaId &&
      m.personaId !== activePersona.id,
    [sceneMode, openingId, activePersona.id]
  );

  /** 战争迷雾：可逐条勾选知情范围的角色（主角 + 本存档配角） */
  const visibilityCandidates = useMemo(() => {
    const out: Array<{ id: string; name: string }> = [
      { id: activeCharacter.id, name: activeCharacter.name },
    ];
    for (const c of cast) {
      if (!out.some((x) => x.id === c.id)) out.push({ id: c.id, name: c.name });
    }
    return out;
  }, [activeCharacter, cast]);

  return {
    sceneMode,
    openingId,
    deferredMessages,
    isIsolated,
    visibilityCandidates,
    ...sceneScan,
  };
}
