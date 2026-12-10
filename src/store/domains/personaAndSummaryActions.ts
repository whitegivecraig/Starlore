import type { SessionSummary, UserPersona } from '../../types/index.ts';
import { uid } from '../../utils/id.ts';
import type { PersistedState } from '../useAppStore.ts';

export function upsertPersonaInState(prev: PersistedState, persona: UserPersona): PersistedState {
  const exists = prev.personas.some((p) => p.id === persona.id);
  return {
    ...prev,
    personas: exists
      ? prev.personas.map((p) => (p.id === persona.id ? persona : p))
      : [persona, ...prev.personas],
  };
}

export function deletePersonaInState(prev: PersistedState, personaId: string): PersistedState {
  if (prev.personas.length <= 1) return prev;
  return {
    ...prev,
    personas: prev.personas.filter((p) => p.id !== personaId),
  };
}

export function addSummaryInState(
  prev: PersistedState,
  input: Omit<SessionSummary, 'id' | 'createdAt'> &
    Partial<Pick<SessionSummary, 'id' | 'createdAt'>>
): { state: PersistedState; result: SessionSummary } {
  const summary: SessionSummary = {
    ...input,
    id: input.id || uid('sum'),
    createdAt: input.createdAt || Date.now(),
    shareable: input.shareable !== false,
  };
  return {
    state: { ...prev, summaries: [...prev.summaries, summary] },
    result: summary,
  };
}

export function updateSummaryInState(
  prev: PersistedState,
  id: string,
  patch: Partial<SessionSummary>
): PersistedState {
  return {
    ...prev,
    summaries: prev.summaries.map((s) => (s.id === id ? { ...s, ...patch } : s)),
  };
}

export function deleteSummaryInState(prev: PersistedState, id: string): PersistedState {
  return {
    ...prev,
    summaries: prev.summaries.filter((s) => s.id !== id),
  };
}
