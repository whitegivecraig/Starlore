import type { ChatMessage, ChatSession, MessageImage } from '../../types';
import type { StoryDraft } from '../../utils/importAssets';
import { uid } from '../../utils/id';
import { normalizePlotPlan } from '../../utils/plotPlan';
import { buildInitialSession, numOrNow } from '../stateNormalizer';
import type { PendingDelete, PersistedState } from '../useAppStore';

export function createSessionInState(
  prev: PersistedState,
  params: { characterId: string; personaId?: string; worldbookId?: string; title?: string }
): { state: PersistedState; result: ChatSession } {
  const active = prev.sessions.find((s) => s.id === prev.activeSessionId) || prev.sessions[0];
  const char = prev.characters.find((c) => c.id === params.characterId) || prev.characters[0];
  const persona =
    prev.personas.find((p) => p.id === (params.personaId || active?.personaId)) ||
    prev.personas[0];
  const newSess = buildInitialSession(char, persona, params.worldbookId, params.title);
  return {
    state: {
      ...prev,
      sessions: [newSess, ...prev.sessions],
      activeSessionId: newSess.id,
    },
    result: newSess,
  };
}

export function branchSessionInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string
): { state: PersistedState; result: ChatSession | null } {
  const target = prev.sessions.find((s) => s.id === sessionId);
  if (!target) return { state: prev, result: null };
  const idx = target.messages.findIndex((m) => m.id === messageId);
  if (idx === -1) return { state: prev, result: null };

  const clonedMessages = target.messages.slice(0, idx + 1).map((m) => ({
    ...m,
    id: uid('msg'),
    swipes: m.swipes ? [...m.swipes] : undefined,
  }));
  const lastVars = [...clonedMessages].reverse().find((m) => m.variables)?.variables;
  const newSess: ChatSession = {
    ...target,
    id: uid('sess'),
    title: `${target.title} (分支)`,
    messages: clonedMessages,
    ...(lastVars ? { variables: { ...lastVars } } : { variables: undefined }),
    updatedAt: Date.now(),
  };
  // 分支继承断点之前的长期记忆，新分支不必从零开始积累
  const branchSummaries = prev.summaries
    .filter((s) => s.sessionId === sessionId && s.toIndex <= idx + 1)
    .map((s) => ({ ...s, id: uid('sum'), sessionId: newSess.id }));

  return {
    state: {
      ...prev,
      sessions: [newSess, ...prev.sessions],
      summaries: [...branchSummaries, ...prev.summaries],
      activeSessionId: newSess.id,
    },
    result: newSess,
  };
}

export function markPlotGoalsDoneInState(
  prev: PersistedState,
  sessionId: string,
  indices: number[]
): { state: PersistedState; result: string[] } {
  const session = prev.sessions.find((s) => s.id === sessionId);
  if (!session?.plot?.enabled || indices.length === 0) {
    return { state: prev, result: [] };
  }
  const targets = new Set(indices.map((i) => i - 1));
  const completed: string[] = [];
  const goals = session.plot.goals.map((goal, i) => {
    if (targets.has(i) && !goal.done) {
      completed.push(goal.text);
      return { ...goal, done: true };
    }
    return goal;
  });
  if (completed.length === 0) return { state: prev, result: [] };

  return {
    state: {
      ...prev,
      sessions: prev.sessions.map((s) =>
        s.id === sessionId
          ? { ...s, plot: { ...normalizePlotPlan(s.plot), goals }, updatedAt: Date.now() }
          : s
      ),
    },
    result: completed,
  };
}

export function deleteSessionInState(
  prev: PersistedState,
  sessionId: string
): { state: PersistedState; pending: PendingDelete | null } {
  const target = prev.sessions.find((s) => s.id === sessionId);
  const pending: PendingDelete | null = target
    ? {
        kind: 'session',
        session: target,
        summaries: prev.summaries.filter((s) => s.sessionId === sessionId),
        label: `存档「${target.title}」`,
      }
    : null;

  const remaining = prev.sessions.filter((s) => s.id !== sessionId);
  const summaries = prev.summaries.filter((s) => s.sessionId !== sessionId);
  if (remaining.length === 0) {
    const fallback = buildInitialSession(prev.characters[0], prev.personas[0]);
    return {
      state: {
        ...prev,
        summaries,
        sessions: [fallback],
        activeSessionId: fallback.id,
      },
      pending,
    };
  }
  return {
    state: {
      ...prev,
      summaries,
      sessions: remaining,
      activeSessionId:
        prev.activeSessionId === sessionId ? remaining[0].id : prev.activeSessionId,
    },
    pending,
  };
}

export function appendMessageInState(
  prev: PersistedState,
  sessionId: string,
  msg: Omit<ChatMessage, 'id' | 'timestamp'>
): { state: PersistedState; result: ChatMessage } {
  const newMsg: ChatMessage = {
    ...msg,
    id: uid('msg'),
    timestamp: Date.now(),
    swipes: msg.role === 'assistant' ? [msg.content] : undefined,
    swipeIndex: msg.role === 'assistant' ? 0 : undefined,
  };
  return {
    state: {
      ...prev,
      sessions: prev.sessions.map((s) =>
        s.id === sessionId
          ? { ...s, messages: [...s.messages, newMsg], updatedAt: Date.now() }
          : s
      ),
    },
    result: newMsg,
  };
}

export function updateMessageContentInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string,
  newContent: string,
  addAsSwipe = false,
  extra?: Partial<ChatMessage>
): PersistedState {
  return {
    ...prev,
    sessions: prev.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      const nextMessages = s.messages.map((m) => {
        if (m.id !== messageId) return m;
        if (addAsSwipe) {
          const swipes = [...(m.swipes || [m.content]), newContent];
          return {
            ...m,
            ...extra,
            content: newContent,
            swipes,
            swipeIndex: swipes.length - 1,
          };
        }
        const swipes = m.swipes ? [...m.swipes] : undefined;
        if (swipes && typeof m.swipeIndex === 'number') {
          swipes[m.swipeIndex] = newContent;
        }
        return { ...m, ...extra, content: newContent, swipes };
      });
      return {
        ...s,
        updatedAt: Date.now(),
        ...(extra?.variables ? { variables: { ...extra.variables } } : {}),
        messages: nextMessages,
      };
    }),
  };
}

export function switchMessageSwipeInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string,
  delta: number
): PersistedState {
  return {
    ...prev,
    sessions: prev.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      return {
        ...s,
        messages: s.messages.map((m) => {
          if (m.id !== messageId || !m.swipes || m.swipes.length <= 1) return m;
          const cur = m.swipeIndex ?? 0;
          const next = (cur + delta + m.swipes.length) % m.swipes.length;
          return {
            ...m,
            swipeIndex: next,
            content: m.swipes[next],
          };
        }),
      };
    }),
  };
}

export function dropMessageSwipeInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string
): PersistedState {
  return {
    ...prev,
    sessions: prev.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      return {
        ...s,
        messages: s.messages.map((m) => {
          if (m.id !== messageId || !m.swipes || m.swipes.length <= 1) return m;
          const cur = m.swipeIndex ?? 0;
          if (cur !== m.swipes.length - 1) return m;
          const swipes = m.swipes.slice(0, -1);
          const idx = swipes.length - 1;
          return { ...m, swipes, swipeIndex: idx, content: swipes[idx] };
        }),
      };
    }),
  };
}

export function deleteMessageInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string,
  opts?: { silent?: boolean }
): { state: PersistedState; pending: PendingDelete | null } {
  const session = prev.sessions.find((s) => s.id === sessionId);
  const index = session?.messages.findIndex((m) => m.id === messageId) ?? -1;
  const pending: PendingDelete | null =
    session && index >= 0 && !opts?.silent
      ? {
          kind: 'message',
          sessionId,
          index,
          message: session.messages[index],
          label: session.messages[index].role === 'user' ? '这条发言' : '这条回复',
        }
      : null;

  return {
    state: {
      ...prev,
      sessions: prev.sessions.map((s) => {
        if (s.id !== sessionId) return s;
        const remaining = s.messages.filter((m) => m.id !== messageId);
        const rollbackVars = [...remaining].reverse().find((m) => m.variables)?.variables;
        return {
          ...s,
          messages: remaining,
          variables: rollbackVars ? { ...rollbackVars } : undefined,
          updatedAt: Date.now(),
        };
      }),
    },
    pending,
  };
}

export function setMessageImageInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string,
  image?: MessageImage
): PersistedState {
  return {
    ...prev,
    sessions: prev.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      return {
        ...s,
        updatedAt: Date.now(),
        messages: s.messages.map((m) => {
          if (m.id !== messageId) return m;
          const next = { ...m };
          if (image) next.image = image;
          else delete next.image;
          return next;
        }),
      };
    }),
  };
}

export function clearAllImagesInState(prev: PersistedState): PersistedState {
  return {
    ...prev,
    sessions: prev.sessions.map((s) => ({
      ...s,
      messages: s.messages.map((m) => {
        if (!m.image) return m;
        const next = { ...m };
        delete next.image;
        return next;
      }),
    })),
  };
}

/** 安全更新当前存档的轻量变量表（供沙盒卡片桥接调用，限制类型与键长） */
export function updateSessionVariablesInState(
  prev: PersistedState,
  sessionId: string,
  patch: Record<string, string | number>
): PersistedState {
  const entries = Object.entries(patch).slice(0, 50);
  if (entries.length === 0) return prev;
  const cleanPatch: Record<string, string | number> = {};
  for (const [k, v] of entries) {
    const key = k.trim().slice(0, 64);
    if (!key) continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      cleanPatch[key] = v;
    } else if (typeof v === 'string') {
      cleanPatch[key] = v.slice(0, 500);
    }
  }
  if (Object.keys(cleanPatch).length === 0) return prev;
  return {
    ...prev,
    sessions: prev.sessions.map((s) =>
      s.id === sessionId
        ? {
            ...s,
            variables: { ...(s.variables ?? {}), ...cleanPatch },
            updatedAt: Date.now(),
          }
        : s
    ),
  };
}

export function restorePendingDeleteInState(
  prev: PersistedState,
  pending: PendingDelete
): PersistedState {
  if (pending.kind === 'message') {
    return {
      ...prev,
      sessions: prev.sessions.map((s) => {
        if (s.id !== pending.sessionId) return s;
        const messages = [...s.messages];
        messages.splice(Math.min(pending.index, messages.length), 0, pending.message);
        return { ...s, messages, updatedAt: Date.now() };
      }),
    };
  }
  return {
    ...prev,
    sessions: prev.sessions.some((s) => s.id === pending.session.id)
      ? prev.sessions
      : [pending.session, ...prev.sessions],
    summaries: [
      ...pending.summaries.filter((s) => !prev.summaries.some((p) => p.id === s.id)),
      ...prev.summaries,
    ],
    activeSessionId: pending.session.id,
  };
}

export function importStoryInState(
  prev: PersistedState,
  draft: StoryDraft,
  links: { characterId: string; personaId: string; worldbookId?: string }
): { state: PersistedState; result: ChatSession } {
  const character =
    prev.characters.find((c) => c.id === links.characterId) || prev.characters[0];
  const persona = prev.personas.find((p) => p.id === links.personaId) || prev.personas[0];
  const now = Date.now();
  const messages: ChatMessage[] = draft.messages.map((m, index) => {
    const isUser = m.role === 'user';
    const msg: ChatMessage = {
      id: uid('msg'),
      role: m.role,
      content: m.content,
      timestamp: numOrNow(m.timestamp, now + index),
    };
    if (m.kind === 'directive') msg.kind = 'directive';
    if (isUser) {
      msg.personaId = persona?.id;
      msg.personaName = m.personaName || persona?.name || '我';
    } else if (m.role === 'assistant') {
      msg.speakerId = character?.id;
      msg.speakerName = m.speakerName || character?.name;
      msg.swipes = [m.content];
      msg.swipeIndex = 0;
    }
    return msg;
  });
  const session: ChatSession = {
    id: uid('sess'),
    title: draft.title.trim() || '导入剧情',
    characterId: character?.id || links.characterId,
    personaId: persona?.id || links.personaId,
    worldbookId: links.worldbookId,
    castIds: [],
    plot: draft.plot ? normalizePlotPlan(draft.plot) : undefined,
    messages,
    updatedAt: now,
  };
  const importedSummaries = (draft.summaries ?? []).map((s) => ({
    ...s,
    id: uid('sum'),
    sessionId: session.id,
    createdAt: numOrNow(s.createdAt, now),
  }));
  return {
    state: {
      ...prev,
      sessions: [session, ...prev.sessions],
      summaries: [...importedSummaries, ...prev.summaries],
      activeSessionId: session.id,
    },
    result: session,
  };
}
